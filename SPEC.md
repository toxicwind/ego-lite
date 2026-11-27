# Ego Browser Overlay Native Fix Specification

## Problem Statement

The Ego Browser native overlay compositor (`Ego.Overlay.ShaderRenderer`) renders a fullscreen GPU quad at ~55 fps continuously, even on idle pages with no active agent tasks. This causes:

- **GPU process CPU**: ~30% of one core continuously (measured on Intel UHD iGPU)
- **Memory**: 552 MB RSS in GPU process
- **Buffer pool exhaustion**: 3-slot buffer pool permanently at capacity (`NoFreeBuffer.ActiveSlots = 3` on 100% of samples)
- **Parent buffer hold**: Mean hold duration ~500ms (`ParentHoldDuration` 799,224 samples, mean 500ms)
- **Render count**: 857,004+ renders recorded (`Ego.Overlay.ShaderRenderer.RenderResult`)

## Root Cause

The overlay compositor (`OverlayCompositorBase::DispatchFrame` in `ego/browser/ui/views/surface/surface_view.h`) renders a fullscreen quad with a custom GLSL ES 1.00 shader (uniforms: `uStroke`, `uBlur`, `uRadius`, `uFade`, `uAccent`, `uScrollOffset`) at ~55 fps continuously, even when:

- No agent task is active
- No overlay content has changed
- Page is static (e.g., `file://` page, `chrome://gpu`)

The animation is driven by two perpetual timers:
1. **`MaybeStartAnimationTimer`** in `ego/browser/ui/views/frame/ego_frame_view.cc`
2. **`StartAutomaticAnimation`** in `ego/browser/ui/views/frame/task_status_ring_view.cc` (status ring spinner)

Both timers fire continuously regardless of whether any overlay content is visible or has changed.

## Buffer Pool Exhaustion

The shader renderer uses a 3-slot buffer pool (`NoFreeBuffer.ActiveSlots` histogram always = 3). Each render holds a parent buffer for ~500ms (`ParentHoldDuration` mean = 500ms, 799,224 samples). With 3 slots and 500ms hold time at ~55 fps, the pool is permanently exhausted — every render takes the "no free buffer" fallback path.

Histogram evidence (live, via `Browser.getHistogram`):
- `Ego.Overlay.ShaderRenderer.RenderResult`: 857,004 samples, 99.8% = 0 (success)
- `Ego.Overlay.ShaderRenderer.NoFreeBuffer.ActiveSlots`: 16,244 samples, 100% = 3
- `Ego.Overlay.ShaderRenderer.ParentHoldDuration`: 799,224 samples, mean = 500ms
- `Ego.Overlay.ShaderRenderer.NoFreeBuffer.MaxParentUseCount`: 16,244 samples, mean = 1

## GPU Selection Bug

Chrome incorrectly selects the Intel iGPU (ANGLE D3D11) over the NVIDIA RTX 5070 discrete GPU. The Intel iGPU caps at 30 fps (`maxFramerateNumerator: 30`), compounding the performance issue.

## Required Native C++ Fix

### Files to Modify

1. **`ego/browser/ui/views/frame/ego_frame_view.cc`**
   - `MaybeStartAnimationTimer()` — must check if overlay content actually needs animation before starting timer
   - Stop timer when overlay is hidden or content is static
   - Respect `prefers-reduced-motion` media query (Windows "Show animations" setting)

2. **`ego/browser/ui/views/frame/task_status_ring_view.cc`**
   - `StartAutomaticAnimation()` / `TaskStatusRingView` — only animate when task status actually changes
   - Stop animation when task is complete or idle

3. **`ego/browser/ui/views/surface/surface_view.h` / `surface_view.cc`**
   - `OverlayCompositorBase::DispatchFrame` — skip frame if overlay content hasn't changed
   - Implement dirty-rect / content-hash comparison to skip redundant frames

4. **`ego/browser/ui/views/surface/surface_view.h` (shader)**
   - GLSL shader with uniforms: `uStroke`, `uBlur`, `uRadius`, `uFade`, `uAccent`, `uScrollOffset`
   - Consider reducing shader complexity for minimal mode

4. **`ego/browser/ui/views/surface/surface_view.cc` (buffer pool)**
   - Increase buffer pool size from 3 to 8 (configurable via `ego.agent_sprite.enabled` pref or field trial)
   - Reduce `ParentHoldDuration` from ~500ms to ~16ms (1 frame @ 60fps)
   - Make pool size configurable via `ego.agent_sprite.enabled` pref or field trial param

5. **`ego/browser/gpu/ego_gpu_preferences.cc` (new)**
   - Force discrete GPU selection on hybrid systems (prefer NVIDIA over Intel iGPU)

### Prefs / Feature Flags to Add

| Pref / Flag | Type | Default | Description |
|-------------|------|---------|-------------|
| `ego.agent_sprite.enabled` | bool | `true` | Master toggle for agent sprite/overlay |
| `ego.overlay.mode` | enum | `minimal` | `full` \| `minimal` \| `off` |
| `ego.overlay.max_fps` | int | `30` (intel) / `60` (discrete) | Max overlay frame rate |
| `ego.overlay.animate_border_glow` | bool | `false` (intel) / `true` (discrete) | Border glow pulse animation |
| `ego.overlay.render_scrim` | bool | `false` (intel) / `true` (discrete) | Dot-matrix scrim |
| `ego.overlay.buffer_pool_size` | int | `8` | Shader buffer pool slots |
| `ego.overlay.parent_buffer_hold_ms` | int | `16` | Parent buffer hold duration (ms) |
| `ego.overlay.skip_redundant_frames` | bool | `true` | Skip frames when content unchanged |

These should be readable via `base::FeatureParam` with field trial params:
- `glic-actor-ui-overlay` (bool)
- `glic-actor-ui-magic-cursor` (bool) — existing
- `glic-actor-ui-magic-cursor-speed` (double) — existing
- `glic-actor-ui-magic-cursor-min-duration` (int) — existing
- `glic-actor-ui-magic-cursor-max-duration` (int) — existing

## SDK-Level Integration (This Repo)

The ego-lite SDK provides:

1. **`overlay-policy.ts`** — Auto-tuning policy based on host capabilities
   - Detects GPU vendor (Intel/NVIDIA/AMD)
   - Respects `prefers-reduced-motion` (Windows "Show animations" off)
   - Respects battery status
   - Detects display refresh rate
   - Applies per-vendor defaults (Intel → `minimal` mode, 30fps cap)

2. **Environment variable overrides** (`EGO_OVERLAY_*`):
   - `EGO_OVERLAY_MODE` (`full`|`minimal`|`off`)
   - `EGO_OVERLAY_MAX_FPS`
   - `EGO_OVERLAY_BORDER_GLOW` (bool)
   - `EGO_OVERLAY_SCRIM` (bool)
   - `EGO_OVERLAY_STATUS_RING` (bool)
   - `EGO_OVERLAY_BUFFER_POOL` (int)
   - `EGO_OVERLAY_PARENT_HOLD_MS` (int)
   - `EGO_OVERLAY_SKIP_REDUNDANT` (bool)

3. **Config file**: `User Data/ego/overlay-settings.json`
3. **SDK API** (exposed via `globalThis.ego`):
   - `ego.getOverlayConfig()` — returns auto-tuned config
   - `ego.setOverlayMode({ mode, animateBorderGlow, ... })` — sets overlay mode
   - `ego.getOverlayStatus()` — returns current status (requires native fix)
   - `ego.getOverlayBudget()` — returns histogram data (requires native fix)
   - `ego.applyOverlayEnvOverrides()` — applies env var overrides

## Verification Criteria (Post-Fix)

| Metric | Before Fix | After Fix Target |
|--------|------------|------------------|
| GPU process CPU (idle) | 30% | < 2% |
| GPU process memory | 552 MB | < 100 MB |
| `NoFreeBuffer.ActiveSlots` | 3 (100%) | < 3 (typically 0-1) |
| `ParentHoldDuration` mean | 500 ms | ≤ 16 ms |
| `RenderResult` count (idle, 1hr) | ~50,000 | 0 (no renders when idle) |
| GPU process memory (idle) | 552 MB | < 100 MB |
| Frame rate (Intel iGPU) | 55 fps (uncapped) | 30 fps (capped) |

## Native Build Integration

The native fix must be implemented in the private Chromium fork used by Ego Lite. The build system (GN/Ninja) should:

1. Add new feature flags in `chrome/common/chrome_features.cc`:
   ```cpp
   BASE_FEATURE(kEgoOverlayMode, "EgoOverlayMode", base::FEATURE_ENABLED_BY_DEFAULT);
   BASE_FEATURE(kEgoOverlayBufferPoolSize, "EgoOverlayBufferPoolSize", base::FEATURE_ENABLED_BY_DEFAULT);
   // ... etc
   ```

2. Register prefs in `chrome/browser/prefs/ego_browser_prefs.cc`:
   ```cpp
   registry->RegisterBooleanPref("ego.agent_sprite.enabled", true);
   registry->RegisterIntegerPref("ego.overlay.buffer_pool_size", 8);
   registry->RegisterIntegerPref("ego.overlay.parent_buffer_hold_ms", 16);
   ```

3. Update `OverlayCompositorBase::DispatchFrame` in `ego/browser/ui/views/surface/surface_view.cc`:
   ```cpp
   void OverlayCompositorBase::DispatchFrame() {
     if (!ShouldRenderFrame()) return;  // NEW: skip if nothing changed
     // ... existing render logic
   }
   
   bool ShouldRenderFrame() {
     if (!overlay_visible_) return false;
     if (skip_redundant_frames_ && !content_changed_) return false;
     // ...
   }
   ```

4. Update `MaybeStartAnimationTimer` in `ego_frame_view.cc`:
   ```cpp
   void EgoFrameView::MaybeStartAnimationTimer() {
     if (!overlay_needs_animation_) return;  // NEW: check if animation needed
     if (prefers_reduced_motion_) return;    // NEW: respect system pref
     // ... existing timer start logic
   }
   ```

## Testing

### Unit Tests (this repo)
- `overlay-policy.test.ts` — policy computation for each vendor/battery/prefers-reduced-motion
- `overlay-settings.test.ts` — config file load/save/env overrides
- `overlay-api.test.ts` — SDK API surface

### Integration Tests (requires native fix)
- `overlay-budget.test.ts` — histogram regression
- `overlay-render-rate.test.ts` — frame rate verification
- `overlay-gpu-cpu.test.ts` — GPU process CPU measurement

### Manual Verification
1. Launch Ego Lite with Intel iGPU
2. Open static page (`file://` or `about:blank`)
3. Wait 60 seconds
4. Check `chrome://histograms/Ego.Overlay.ShaderRenderer.RenderResult` — count should be 0
5. Check GPU process CPU in Task Manager — should be < 2%

## Related Issues

- #69: High GPU Usage After Launching Ego Browser (~30%+ vs ~10% Idle Baseline)
- #304: Support turning off animation effects in Agent takeover mode
- #432: What's new page keeps GPU busy while idle
- #535: Blue border animation wastes GPU, obstructs view
- #557: Option to disable full-screen dot-matrix overlay
- #730: Page rendering capped at ~30 fps on Windows

## Files in This PR (Ego-Lite Repo)

```
package/ego-browser/src/driver/overlay-policy.ts     # Auto-tuning policy engine
package/ego-browser/src/driver/overlay-settings.ts   # Config file/env var handling
package/ego-browser/src/driver/overlay-policy.ts     # Policy types + auto-tuning
package/ego-browser/src/overlay-api.ts               # SDK public API
SPEC.md                                              # This document
package/ego-browser/src/driver/overlay-policy.test.ts
package/ego-browser/src/driver/overlay-settings.test.ts
package/ego-browser/src/overlay-api.test.ts
```

## Native Fix (Not in This Repo)

The actual C++ fix must be implemented in the private Chromium fork:
- `ego/browser/ui/views/frame/ego_frame_view.cc`
- `ego/browser/ui/views/frame/task_status_ring_view.cc`
- `ego/browser/ui/views/surface/surface_view.h/.cc`
- `ego/browser/gpu/ego_gpu_preferences.cc` (new)

This PR provides the specification, SDK integration, and tests. The native implementation is tracked in the browser team's internal tracker (CITRO-XXXX).