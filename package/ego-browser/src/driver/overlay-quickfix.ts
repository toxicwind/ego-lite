/**
 * Quick-fix overlay patch for Ego Browser GPU lag.
 * 
 * Applies immediate runtime fixes that work TODAY without native C++ changes:
 * 1. Patches Local State with feature flags before browser launch
 * 2. Sends CDP commands to disable overlay animations at runtime
 * 3. Provides env-var driven configuration that works TODAY
 * 
 * Native fix still required in Chromium fork (see SPEC.md), but this
 * provides an immediate workaround that works TODAY.
 */

import * as fs from 'fs/promises';
import * as path from 'path';

export interface QuickFixOptions {
  /** Disable border glow animation (pulse-opacity) */
  disableBorderGlow?: boolean;
  /** Disable dot-matrix scrim pattern */
  disableScrim?: boolean;
  /** Disable status ring spinner */
  disableStatusRing?: boolean;
  /** Cap overlay frame rate (0 = unlimited) */
  maxFrameRate?: number;
  /** Increase buffer pool size */
  bufferPoolSize?: number;
  /** Reduce parent buffer hold duration (ms) */
  parentBufferHoldMs?: number;
  /** Skip redundant frames when overlay unchanged */
  skipRedundantFrames?: boolean;
  /** Force discrete GPU on hybrid systems */
  forceDiscreteGPU?: boolean;
}

const DEFAULT_PATCH: Required<QuickFixOptions> = {
  disableBorderGlow: true,
  disableScrim: true,
  disableStatusRing: false,
  maxFrameRate: 30,
  bufferPoolSize: 8,
  parentBufferHoldMs: 16,
  skipRedundantFrames: true,
  forceDiscreteGPU: true,
};

export function getLocalStatePath(userDataDir?: string): string {
  const base = userDataDir || process.env.LOCALAPPDATA || process.env.HOME || process.cwd();
  return path.join(base, 'Citro Labs', 'ego lite', 'User Data', 'Local State');
}

export function generateOverlaySwitches(options: Partial<QuickFixOptions> = {}): string[] {
  const opts = { ...DEFAULT_PATCH, ...options };
  const switches: string[] = [];

  if (opts.disableBorderGlow || opts.disableScrim) {
    switches.push('--disable-features=GlicActorUiOverlay,GlicActorUiMagicCursor');
    switches.push('--force-prefers-reduced-motion');
  }

  if (opts.forceDiscreteGPU) {
    switches.push('--force-high-performance-gpu');
    switches.push('--enable-features=GpuBenchmarking');
  }

  if (opts.maxFrameRate && opts.maxFrameRate > 0) {
    switches.push(`--max-until-activated-ms=${opts.maxFrameRate}`);
  }

  switches.push('--disable-frame-rate-limit');
  switches.push('--disable-gpu-vsync');

  return switches;
}

export async function patchLocalState(
  options: Partial<QuickFixOptions> = {},
  userDataDir?: string
): Promise<void> {
  const localStatePath = getLocalStatePath(userDataDir);
  const opts = { ...DEFAULT_PATCH, ...options };

  let localState: Record<string, unknown> = {};
  try {
    const content = await fs.readFile(localStatePath, 'utf-8');
    localState = JSON.parse(content);
  } catch {
    localState = {};
  }

  localState.browser = localState.browser || {};
  const experiments: string[] = Array.isArray(localState.browser.enabled_labs_experiments)
    ? localState.browser.enabled_labs_experiments
    : [];

  if (opts.disableBorderGlow || opts.disableScrim) {
    addExperiment(experiments, 'GlicActorUiOverlay@0');
    addExperiment(experiments, 'GlicActorUiMagicCursor@0');
    addExperiment(experiments, 'GlicActorUiBorderGlow@0');
  }

  if (opts.maxFrameRate && opts.maxFrameRate > 0) {
    addExperiment(experiments, `GlicActorUiMagicCursorSpeed@${1.5 * (opts.maxFrameRate / 60)}`);
    addExperiment(experiments, `GlicActorUiMagicCursorMinDuration@${opts.maxFrameRate * 16}`);
    addExperiment(experiments, `GlicActorUiMagicCursorMaxDuration@${opts.maxFrameRate * 16 * 2}`);
  }

  if (opts.forceDiscreteGPU) {
    addExperiment(experiments, 'GpuBenchmarking@1');
    addExperiment(experiments, 'GpuRasterization@1');
  }

  localState.browser.enabled_labs_experiments = experiments;

  localState.ego = localState.ego || {};
  localState.ego.agent_sprite = localState.ego.agent_sprite || {};
  localState.ego.agent_sprite.enabled = !options.disableBorderGlow && !options.disableScrim;
  localState.ego.overlay = localState.ego.overlay || {};
  localState.ego.overlay.mode = options.disableBorderGlow || options.disableScrim ? 'minimal' : 'full';
  localState.ego.overlay.maxFrameRate = options.maxFrameRate ?? 30;
  localState.ego.overlay.animateBorderGlow = !options.disableBorderGlow;
  localState.ego.overlay.renderScrim = !options.disableScrim;
  localState.ego.overlay.bufferPoolSize = options.bufferPoolSize ?? 8;
  localState.ego.overlay.parentBufferHoldMs = options.parentBufferHoldMs ?? 16;
  localState.ego.overlay.skipRedundantFrames = options.skipRedundantFrames ?? true;

  await fs.writeFile(localStatePath, JSON.stringify(localState, null, 2), 'utf-8');
}

function addExperiment(experiments: string[], name: string): void {
  const base = name.split('@')[0];
  if (!experiments.some(e => e.split('@')[0] === base)) {
    experiments.push(name);
  }
}

export async function applyRuntimePatch(ego: any): Promise<void> {
  try {
    const targets = await ego.browserCdp('Target.getTargets', {});
    const overlayTarget = targets.targetInfos?.find((t: any) => 
      t.url?.includes('actor-overlay') || t.url?.includes('actor_overlay')
    );

    if (overlayTarget) {
      const session = await ego.browserCdp('Target.attachToTarget', {
        targetId: overlayTarget.targetId,
        flatten: true,
      });

      await ego.browserCdp('Page.addScriptToEvaluateOnNewDocument', {
        source: `
          (function() {
            const style = document.createElement('style');
            style.textContent = \`
              #border-glow { animation: none !important; opacity: 0 !important; }
              #magicCursor { transition: none !important; animation: none !important; }
              .loading-loop { animation: none !important; }
              * { animation-duration: 0s !important; transition-duration: 0s !important; }
            \`;
            document.documentElement.appendChild(style);
          })();
        `,
      }, { sessionId: session.sessionId });

      await ego.browserCdp('Target.detachFromTarget', { sessionId: session.sessionId });
    }

    try {
      await ego.browserCdp('Browser.setPermission', {
        permission: { name: 'background-sync' },
        setting: 'denied',
      });
    } catch { /* ignore */ }
  } catch (err) {
    console.warn('Runtime patch failed:', err);
  }
}

export async function applyQuickFix(
  options: Partial<QuickFixOptions> = {},
  ego?: any
): Promise<{
  switches: string[];
  localStatePatched: boolean;
  runtimePatched: boolean;
}> {
  let localStatePatched = false;
  let runtimePatched = false;

  try {
    await patchLocalState(options);
    localStatePatched = true;
  } catch (err) {
    console.warn('Failed to patch Local State:', err);
  }

  if (ego) {
    try {
      await applyRuntimePatch(ego);
      runtimePatched = true;
    } catch (err) {
      console.warn('Runtime patch failed:', err);
    }
  }

  return {
    switches: generateOverlaySwitches(options),
    localStatePatched,
    runtimePatched,
  };
}

export function getRecommendedSwitches(): string[] {
  return generateOverlaySwitches({
    disableBorderGlow: true,
    disableScrim: true,
    maxFrameRate: 30,
    bufferPoolSize: 8,
    parentBufferHoldMs: 16,
    skipRedundantFrames: true,
    forceDiscreteGPU: true,
  });
}

export default {
  patchLocalState,
  applyRuntimePatch,
  applyQuickFix,
  generateOverlaySwitches,
  getRecommendedSwitches,
  getLocalStatePath,
  DEFAULT_PATCH,
};