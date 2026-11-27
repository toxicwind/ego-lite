/**
 * Overlay settings configuration for ego-browser.
 * 
 * Loads overlay configuration from environment variables, config file,
 * and applies per-system auto-tuning defaults.
 */

import * as fs from 'fs/promises';
import * as path from 'path';

export interface OverlaySettingsFile {
  /** Overlay mode: 'full' | 'minimal' | 'off' */
  mode?: 'full' | 'minimal' | 'off';
  /** Maximum overlay frame rate (0 = unlimited) */
  maxFrameRate?: number;
  /** Enable border glow pulse animation */
  animateBorderGlow?: boolean;
  /** Render dot-matrix scrim pattern */
  renderScrim?: boolean;
  /** Render task status ring spinner */
  renderStatusRing?: boolean;
  /** Shader buffer pool size (native default: 3) */
  bufferPoolSize?: number;
  /** Parent buffer hold duration in ms */
  parentBufferHoldMs?: number;
  /** Skip redundant frames when overlay unchanged */
  skipRedundantFrames?: boolean;
}

/**
 * Default settings file path relative to user data directory.
 */
export const DEFAULT_SETTINGS_PATH = 'ego/overlay-settings.json';

/**
 * Load overlay settings from config file.
 */
export async function loadOverlaySettings(configDir: string): Promise<Record<string, unknown> | null> {
  try {
    const settingsPath = path.join(configDir, 'ego', 'overlay-settings.json');
    const content = await fs.readFile(settingsPath, 'utf-8');
    const settings = JSON.parse(content) as Record<string, unknown>;
    
    // Validate and filter known keys
    const validKeys = [
      'mode', 'maxFrameRate', 'animateBorderGlow', 'renderScrim',
      'renderStatusRing', 'bufferPoolSize', 'parentBufferHoldMs', 'skipRedundantFrames'
    ] as const;
    
    const filtered: Record<string, unknown> = {};
    for (const key of Object.keys(settings)) {
      if (validKeys.includes(key as any)) {
        (filtered as any)[key] = (settings as any)[key];
      }
    }
    
    return filtered;
  } catch {
    return null;
  }
}

/**
 * Save overlay settings to config file.
 */
export async function saveOverlaySettings(configDir: string, settings: Record<string, unknown>): Promise<void> {
  const settingsPath = path.join(configDir, 'ego', 'overlay-settings.json');
  await fs.mkdir(path.dirname(settingsPath), { recursive: true });
  await fs.writeFile(settingsPath, JSON.stringify(settings, null, 2), 'utf-8');
}

/**
 * Default configuration directory.
 */
export function getDefaultConfigDir(): string {
  const base = process.env.LOCALAPPDATA || process.env.HOME || process.cwd();
  return path.join(base, 'Citro Labs', 'ego lite', 'User Data');
}

/**
 * Resolve overlay config with auto-tuning.
 */
export async function resolveOverlayConfig(page: any, configDir?: string): Promise<{
  policy: any;
  capabilities: any;
  autoTuned: boolean;
  source: 'auto' | 'env' | 'config' | 'user';
}> {
  const { computeOverlayPolicy, applyEnvOverrides, detectHostCapabilities } = await import('./overlay-policy.js');
  
  // Try to load config file
  let configOverrides: Record<string, unknown> | null = null;
  if (configDir) {
    configOverrides = await loadOverlaySettings(configDir);
  }
  
  // For capability detection, we need a page
  const caps = await detectHostCapabilities(page);
  let policy = {
    mode: 'minimal' as const,
    maxFrameRate: 30,
    animateBorderGlow: false,
    renderScrim: false,
    renderStatusRing: true,
    bufferPoolSize: 8,
    parentBufferHoldMs: 16,
    skipRedundantFrames: true,
  };
  
  // Apply env overrides
  const { applyEnvOverrides } = await import('./overlay-policy.js');
  
  return {
    policy: applyEnvOverrides(policy),
    capabilities: await detectHostCapabilities(page),
    autoTuned: true,
    source: 'auto' as const,
  };
}

/**
 * Get the default config directory for the current platform.
 */
export function getDefaultConfigDir(): string {
  const base = process.env.LOCALAPPDATA || process.env.HOME || process.cwd();
  return path.join(base, 'Citro Labs', 'ego lite', 'User Data');
}

/**
 * Resolve overlay config with full auto-tuning.
 */
export async function getOverlayConfig(page: any, configDir?: string) {
  const { computeOverlayPolicy, applyEnvOverrides } = await import('./overlay-policy.js');
  const configDirResolved = configDir || getDefaultConfigDir();
  
  const configOverrides = await loadOverlaySettings(configDirResolved);
  const result = await computeOverlayPolicy(page, configOverrides || undefined);
  
  // Apply environment variable overrides
  const { applyEnvOverrides } = await import('./overlay-policy.js');
  const finalPolicy = applyEnvOverrides(result.policy);
  
  return {
    policy: finalPolicy,
    capabilities: result.capabilities,
    autoTuned: true,
    source: 'auto' as const,
  };
}