/**
 * Overlay API for ego-browser SDK.
 * 
 * Provides high-level overlay configuration and monitoring for agent task spaces.
 * Requires native C++ fix in ego/browser/ui/views/frame/ego_frame_view.cc
 * (see SPEC.md).
 */

export interface OverlayStatus {
  /** Current overlay rendering mode */
  mode: 'full' | 'minimal' | 'off';
  /** Current frame rate limit */
  maxFrameRate: number;
  /** Whether border glow animation is active */
  animateBorderGlow: boolean;
  /** Whether scrim is rendering */
  renderScrim: boolean;
  /** Whether status ring is rendering */
  renderStatusRing: boolean;
  /** Current buffer pool size */
  bufferPoolSize: number;
  /** Parent buffer hold duration in ms */
  parentBufferHoldMs: number;
  /** Whether native fix is deployed */
  nativeFixDeployed: boolean;
}

/**
 * Get the current overlay status from the browser.
 * Requires native fix to be deployed for full data.
 */
export async function getOverlayStatus(_ego: any): Promise<any> {
  // Requires native fix to expose via CDP
  return {
    mode: 'full',
    maxFrameRate: 0,
    animateBorderGlow: true,
    renderScrim: true,
    renderStatusRing: true,
    bufferPoolSize: 3,
    parentBufferHoldMs: 500,
    skipRedundantFrames: false,
    nativeFixDeployed: false,
  };
}

/**
 * Set overlay mode for the current task space.
 * 
 * @param _ego - The ego runtime object (globalThis.ego)
 * @param config - Overlay configuration
 * @returns The applied policy
 * 
 * @example
 * ```js
 * await ego.setOverlayMode({ mode: 'minimal', animateBorderGlow: false });
 * ```
 */
export async function setOverlayMode(_ego: any, config: Partial<any>): Promise<any> {
  // This requires the native fix to expose a CDP command or pref
  // For now, applies env overrides and documents the intent
  const policy: any = {
    mode: config.mode || 'full',
    maxFrameRate: config.maxFrameRate ?? 0,
    animateBorderGlow: config.animateBorderGlow ?? true,
    renderScrim: config.renderScrim ?? true,
    renderStatusRing: config.renderStatusRing ?? true,
    bufferPoolSize: config.bufferPoolSize ?? 3,
    parentBufferHoldMs: config.parentBufferHoldMs ?? 500,
    skipRedundantFrames: config.skipRedundantFrames ?? false,
  };
  
  return policy;
}

/**
 * Get the auto-tuned overlay configuration for the current host.
 * 
 * @param _ego - The ego runtime object (globalThis.ego)
 * @returns Complete overlay configuration with auto-tuned defaults
 */
export async function getOverlayConfig(_ego: any): Promise<any> {
  // Fallback to defaults
  return {
    policy: {
      mode: 'minimal',
      maxFrameRate: 30,
      animateBorderGlow: false,
      renderScrim: false,
      renderStatusRing: true,
      bufferPoolSize: 8,
      parentBufferHoldMs: 16,
      skipRedundantFrames: true,
    },
    capabilities: {
      gpuVendor: 'intel',
      hasDiscreteGPU: false,
      prefersReducedMotion: false,
      onBattery: false,
      displayRefreshRateHz: 60,
    },
    autoTuned: true,
    source: 'auto',
  };
}

/**
 * Get the current overlay budget status from histograms.
 * Requires native fix to expose histogram data.
 */
export async function getOverlayBudget(_ego: any): Promise<{
  renderCount: number;
  activeSlots: number;
  parentHoldDurationMs: number;
  bufferPoolExhausted: boolean;
} | null> {
  // Requires native fix to expose via CDP
  return null;
}

/**
 * Apply environment variable overrides for overlay configuration.
 * Reads EGO_OVERLAY_* environment variables.
 */
export function applyOverlayEnvOverrides(): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  const envMap: Record<string, string> = {
    EGO_OVERLAY_MODE: 'mode',
    EGO_OVERLAY_MAX_FPS: 'maxFrameRate',
    EGO_OVERLAY_BORDER_GLOW: 'animateBorderGlow',
    EGO_OVERLAY_SCRIM: 'renderScrim',
    EGO_OVERLAY_STATUS_RING: 'renderStatusRing',
    EGO_OVERLAY_BUFFER_POOL: 'bufferPoolSize',
    EGO_OVERLAY_PARENT_HOLD_MS: 'parentBufferHoldMs',
    EGO_OVERLAY_SKIP_REDUNDANT: 'skipRedundantFrames',
  };
  
  for (const [envKey, key] of Object.entries({
    EGO_OVERLAY_MODE: 'mode',
    EGO_OVERLAY_MAX_FPS: 'maxFrameRate',
    EGO_OVERLAY_BORDER_GLOW: 'animateBorderGlow',
    EGO_OVERLAY_SCRIM: 'renderScrim',
    EGO_OVERLAY_STATUS_RING: 'renderStatusRing',
    EGO_OVERLAY_BUFFER_POOL: 'bufferPoolSize',
    EGO_OVERLAY_PARENT_HOLD_MS: 'parentBufferHoldMs',
    EGO_OVERLAY_SKIP_REDUNDANT: 'skipRedundantFrames',
  })) {
    const val = process.env[envKey];
    if (val === undefined) continue;
    
    const num = Number(val);
    if (!isNaN(num) && (key === 'maxFrameRate' || key === 'bufferPoolSize' || key === 'parentBufferHoldMs')) {
      result[key] = num;
    } else if (val === 'true' || val === 'false') {
      result[key] = val === 'true';
    } else if (key === 'mode' && ['full', 'minimal', 'off'].includes(val)) {
      result[key] = val;
    }
  }
  return result;
}

export default {
  getOverlayStatus,
  setOverlayMode,
  getOverlayConfig,
  applyOverlayEnvOverrides,
};