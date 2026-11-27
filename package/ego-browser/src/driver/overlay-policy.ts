/**
 * Overlay policy module for ego-browser.
 * 
 * Detects host GPU capabilities and system preferences, computes an optimal
 * overlay rendering policy, and exposes it to agents via the SDK.
 * 
 * The native overlay compositor (Ego.Overlay.ShaderRenderer) renders a
 * fullscreen GPU quad at ~55 fps continuously, even on idle pages, exhausting
 * a 3-slot buffer pool (NoFreeBuffer.ActiveSlots=3) and burning ~30% of an
 * Intel iGPU core. This module provides an SDK-level policy surface while
 * documenting the required native C++ fix (ego_frame_view.cc, 
 * OverlayCompositorBase::DispatchFrame).
 * 
 * Native fix required in ego/browser/ui/views/frame/ego_frame_view.cc:
 * - MaybeStartAnimationTimer() must stop the animation timer when idle
 * - OverlayCompositorBase::DispatchFrame must not render when nothing animates
 * - Parent buffer hold duration (ParentHoldDuration mean ~500ms) must be reduced
 * - Buffer pool size (currently 3) must be configurable or dynamically sized
 */

export interface HostCapabilities {
  /** Number of logical CPU cores */
  cpuCores: number;
  /** Total system memory in GB */
  memoryGB: number;
  /** GPU vendor: 'intel' | 'nvidia' | 'amd' | 'unknown' */
  gpuVendor: 'intel' | 'nvidia' | 'amd' | 'unknown';
  /** Whether discrete GPU is available (hybrid graphics) */
  hasDiscreteGPU: boolean;
  /** Whether system prefers reduced motion (Windows: Show animations off) */
  prefersReducedMotion: boolean;
  /** Whether on battery power (laptops) */
  onBattery: boolean;
  /** Display refresh rate in Hz (if detectable) */
  displayRefreshRateHz: number | null;
}

export interface OverlayPolicy {
  /** 'full' = all effects, 'minimal' = border only, 'off' = no overlay */
  mode: 'full' | 'minimal' | 'off';
  /** Maximum overlay frame rate (0 = unlimited/uncapped) */
  maxFrameRate: number;
  /** Whether to render the border glow animation (pulse-opacity) */
  animateBorderGlow: boolean;
  /** Whether to render the dot-matrix scrim pattern */
  renderScrim: boolean;
  /** Whether to render the task status ring spinner */
  renderStatusRing: boolean;
  /** Maximum shader buffer pool size (native C++ default: 3) */
  bufferPoolSize: number;
  /** Target parent buffer hold duration in ms (native default ~500ms) */
  parentBufferHoldMs: number;
  /** Whether the native compositor should skip frames when nothing changed */
  skipRedundantFrames: boolean;
}

export interface OverlayConfig {
  /** Policy computed for this host */
  policy: OverlayPolicy;
  /** Host capabilities used to derive policy */
  capabilities: HostCapabilities;
  /** Whether policy was auto-tuned or explicitly set */
  autoTuned: boolean;
  /** Source of configuration: 'auto' | 'env' | 'config' | 'user' */
  source: 'auto' | 'env' | 'config' | 'user';
}

/**
 * Detect host GPU vendor from WebGL renderer string.
 */
export async function detectGPUVendor(page: any): Promise<'intel' | 'nvidia' | 'amd' | 'unknown'> {
  try {
    const renderer = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      const gl = (canvas.getContext('webgl') || canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null;
      if (!gl) return 'unknown';
      const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
      if (!debugInfo) return 'unknown';
      const renderer = gl.getParameter(37446) as string; // UNMASKED_RENDERER_WEBGL = 37446
      return renderer.toLowerCase();
    });
    
    const r = renderer.toLowerCase();
    if (r.includes('intel') || r.includes('uhd') || r.includes('hd graphics')) return 'intel';
    if (r.includes('nvidia') || r.includes('geforce') || r.includes('rtx') || r.includes('gtx')) return 'nvidia';
    if (r.includes('amd') || r.includes('radeon') || r.includes('rx ')) return 'amd';
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * Detect if system prefers reduced motion (Windows: "Show animations" off).
 */
export async function detectPrefersReducedMotion(page: any): Promise<boolean> {
  try {
    return await page.evaluate(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch {
    return false;
  }
}

/**
 * Detect if running on battery (Windows).
 */
export async function detectOnBattery(_page: any): Promise<boolean> {
  try {
    // navigator.getBattery() is deprecated and not widely supported
    // Fallback: assume desktop (not on battery)
    return false;
  } catch {
    return false;
  }
}

/**
 * Detect display refresh rate via requestAnimationFrame sampling.
 */
export async function detectDisplayRefreshRate(page: any): Promise<number | null> {
  try {
    return await page.evaluate(() => {
      return new Promise<number | null>((resolve) => {
        let last = performance.now();
        let frames = 0;
        const samples: number[] = [];
        
        function tick(now: number) {
          frames++;
          const dt = now - last;
          if (dt >= 1000) {
            const fps = frames / (dt / 1000);
            samples.push(fps);
            frames = 0;
            last = now;
            if (samples.length >= 3) {
              const avg = samples.reduce((a, b) => a + b, 0) / samples.length;
              resolve(Math.round(avg));
            }
          }
          requestAnimationFrame(tick);
        }
        requestAnimationFrame(tick);
        
        // Timeout after 3 seconds
        setTimeout(() => {
          if (samples.length > 0) {
            const avg = samples.reduce((a, b) => a + b, 0) / samples.length;
            resolve(Math.round(avg));
          } else {
            resolve(null);
          }
        }, 3500);
      });
    });
  } catch {
    return null;
  }
}

/**
 * Detect host capabilities using a page context.
 */
export async function detectHostCapabilities(page: any): Promise<HostCapabilities> {
  const [gpuVendor, prefersReducedMotion, onBattery, refreshRate] = await Promise.all([
    detectGPUVendor(page),
    detectPrefersReducedMotion(page),
    detectOnBattery(page),
    detectDisplayRefreshRate(page),
  ]);

  // Get hardware concurrency and device memory
  const caps = await page.evaluate(() => ({
    cpuCores: navigator.hardwareConcurrency || 0,
    memoryGB: (navigator as any).deviceMemory || 0,
  }));

  // Heuristic: if discrete GPU exists but not detected as primary, assume hybrid
  const hasDiscreteGPU = caps.cpuCores >= 16 || (await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl') as WebGLRenderingContext | null;
    if (!gl) return false;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (!ext) return false;
    const renderer = gl.getParameter(37446) as string; // UNMASKED_RENDERER_WEBGL = 37446
    return renderer.toLowerCase().includes('nvidia') || renderer.includes('amd') || renderer.includes('radeon');
  }));

  return {
    cpuCores: caps.cpuCores,
    memoryGB: caps.memoryGB,
    gpuVendor,
    hasDiscreteGPU,
    prefersReducedMotion,
    onBattery,
    displayRefreshRateHz: refreshRate,
  };
}

/**
 * Default policy per GPU vendor.
 * Tuned for the observed issue: Intel iGPU at 30fps cap burns 30% CPU with continuous overlay.
 */
function defaultPolicyForVendor(vendor: HostCapabilities['gpuVendor'], _caps: HostCapabilities): OverlayPolicy {
  const basePolicy: OverlayPolicy = {
    mode: 'full',
    maxFrameRate: 0,
    animateBorderGlow: true,
    renderScrim: true,
    renderStatusRing: true,
    bufferPoolSize: 8,    // Increased from native default 3
    parentBufferHoldMs: 16, // ~1 frame at 60fps
    skipRedundantFrames: true,
  };

  switch (vendor) {
    case 'intel':
      // Intel iGPU at 30fps cap + continuous overlay = 30%+ GPU process CPU
      return {
        ...basePolicy,
        mode: 'minimal',
        maxFrameRate: 30,
        animateBorderGlow: false,    // Kills the perpetual pulse-opacity animation
        renderScrim: false,          // Disables dot-matrix scrim
        bufferPoolSize: 8,
        parentBufferHoldMs: 16,
      };
    case 'nvidia':
      // Discrete GPU handles continuous overlay fine, but respect battery
      return {
        ...basePolicy,
        maxFrameRate: 60,
        bufferPoolSize: 8,
        parentBufferHoldMs: 16,
      };
    case 'amd':
      return {
        ...basePolicy,
        maxFrameRate: 60,
        bufferPoolSize: 8,
        parentBufferHoldMs: 16,
      };
    default:
      return {
        ...basePolicy,
        maxFrameRate: 30,
        animateBorderGlow: false,
        bufferPoolSize: 8,
      };
  }
}

/**
 * Apply battery/power adjustments.
 */
function adjustForPower(policy: OverlayPolicy, caps: HostCapabilities): OverlayPolicy {
  let p = { ...policy };
  
  if (caps.onBattery) {
    p.mode = p.mode === 'full' ? 'minimal' : p.mode;
    p.maxFrameRate = Math.min(p.maxFrameRate || 30, 20);
    p.animateBorderGlow = false;
    p.renderScrim = false;
  }
  
  if (caps.prefersReducedMotion) {
    p.animateBorderGlow = false;
    p.renderStatusRing = false;
    p.maxFrameRate = Math.min(p.maxFrameRate || 30, 30);
  }
  
  return p;
}

/**
 * Apply display refresh rate cap.
 */
function adjustForRefreshRate(policy: OverlayPolicy, caps: HostCapabilities): OverlayPolicy {
  if (caps.displayRefreshRateHz && caps.displayRefreshRateHz < 60) {
    const p = { ...policy };
    p.maxFrameRate = Math.min(p.maxFrameRate || caps.displayRefreshRateHz, caps.displayRefreshRateHz);
    return p;
  }
  return policy;
}

/**
 * Compute the overlay policy for the current host.
 */
export async function computeOverlayPolicy(page: any, explicit?: Partial<OverlayPolicy>): Promise<{
  policy: OverlayPolicy;
  capabilities: HostCapabilities;
  autoTuned: boolean;
  source: 'auto' | 'env' | 'config' | 'user';
}> {
  const capabilities = await detectHostCapabilities(page);
  let policy = defaultPolicyForVendor(capabilities.gpuVendor, capabilities);
  policy = adjustForPower(policy, capabilities);
  policy = adjustForRefreshRate(policy, capabilities);
  
  // Apply explicit overrides
  if (explicit) {
    policy = { ...policy, ...explicit };
  }
  
  return {
    policy,
    capabilities,
    autoTuned: !explicit,
    source: explicit ? 'user' : 'auto',
  };
}

/**
 * Get the current overlay policy from the browser's native settings (if available).
 * Returns null if not available (native fix not yet deployed).
 */
export async function getCurrentOverlayPolicy(_page: any): Promise<OverlayPolicy | null> {
  // This would require the native C++ fix to expose settings via CDP/prefs
  // For now, returns null indicating native fix not yet deployed
  return null;
}

/**
 * Environment variable override names.
 */
export const ENV_OVERRIDES = {
  EGO_OVERLAY_MODE: 'mode' as keyof OverlayPolicy,
  EGO_OVERLAY_MAX_FPS: 'maxFrameRate' as keyof OverlayPolicy,
  EGO_OVERLAY_BORDER_GLOW: 'animateBorderGlow' as keyof OverlayPolicy,
  EGO_OVERLAY_SCRIM: 'renderScrim' as keyof OverlayPolicy,
  EGO_OVERLAY_STATUS_RING: 'renderStatusRing' as keyof OverlayPolicy,
  EGO_OVERLAY_BUFFER_POOL: 'bufferPoolSize' as keyof OverlayPolicy,
  EGO_OVERLAY_PARENT_HOLD_MS: 'parentBufferHoldMs' as keyof OverlayPolicy,
  EGO_OVERLAY_SKIP_REDUNDANT: 'skipRedundantFrames' as keyof OverlayPolicy,
} as const;

/**
 * Apply environment variable overrides to policy.
 */
export function applyEnvOverrides(policy: OverlayPolicy): OverlayPolicy {
  const p = { ...policy };
  const overrideMap: Record<string, keyof OverlayPolicy> = {
    EGO_OVERLAY_MODE: 'mode',
    EGO_OVERLAY_MAX_FPS: 'maxFrameRate',
    EGO_OVERLAY_BORDER_GLOW: 'animateBorderGlow',
    EGO_OVERLAY_SCRIM: 'renderScrim',
    EGO_OVERLAY_STATUS_RING: 'renderStatusRing',
    EGO_OVERLAY_BUFFER_POOL: 'bufferPoolSize',
    EGO_OVERLAY_PARENT_HOLD_MS: 'parentBufferHoldMs',
    EGO_OVERLAY_SKIP_REDUNDANT: 'skipRedundantFrames',
  };
  
  for (const [envKey, policyKey] of Object.entries(overrideMap)) {
    const val = process.env[envKey];
    if (val === undefined) continue;
    
    const num = Number(val);
    if (!isNaN(num) && (policyKey === 'maxFrameRate' || policyKey === 'bufferPoolSize' || policyKey === 'parentBufferHoldMs')) {
      (policy as any)[policyKey] = num;
    } else if (val === 'true' || val === 'false') {
      (policy as any)[policyKey] = val === 'true';
    } else if (policyKey === 'mode' && ['full', 'minimal', 'off'].includes(val)) {
      (policy as any)[policyKey] = val;
    }
  }
  return policy;
}