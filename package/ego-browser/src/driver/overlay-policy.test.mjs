/**
 * Tests for overlay-policy.ts public API using node --test
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import { computeOverlayPolicy, applyEnvOverrides } from './overlay-policy.ts';

function makePage(values) {
  let idx = 0;
  return {
    evaluate: async () => {
      const val = values[idx];
      idx = (idx + 1) % values.length;
      return val;
    },
  };
}

describe('overlay-policy public API', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.EGO_OVERLAY_MODE;
    delete process.env.EGO_OVERLAY_MAX_FPS;
    delete process.env.EGO_OVERLAY_BORDER_GLOW;
    delete process.env.EGO_OVERLAY_SCRIM;
    delete process.env.EGO_OVERLAY_STATUS_RING;
    delete process.env.EGO_OVERLAY_BUFFER_POOL;
    delete process.env.EGO_OVERLAY_PARENT_HOLD_MS;
    delete process.env.EGO_OVERLAY_SKIP_REDUNDANT;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  describe('computeOverlayPolicy', () => {
    it('should compute minimal policy for Intel GPU', async () => {
      const page = makePage([
        'Intel UHD Graphics',
        false,
        false,
        60,
        { cpuCores: 32, memoryGB: 32 },
        true,
      ]);

      const result = await computeOverlayPolicy(page);
      
      assert.strictEqual(result.policy.mode, 'minimal');
      assert.strictEqual(result.policy.maxFrameRate, 30);
      assert.strictEqual(result.policy.animateBorderGlow, false);
      assert.strictEqual(result.policy.renderScrim, false);
      assert.strictEqual(result.policy.bufferPoolSize, 8);
      assert.strictEqual(result.policy.parentBufferHoldMs, 16);
      assert.strictEqual(result.autoTuned, true);
      assert.strictEqual(result.source, 'auto');
    });

    it('should compute full policy for NVIDIA GPU', async () => {
      const page = makePage([
        'NVIDIA GeForce RTX 5070', false, false, 60,
        { cpuCores: 32, memoryGB: 32 }, true,
      ]);

      const result = await computeOverlayPolicy(page);
      
      assert.strictEqual(result.policy.mode, 'full');
      assert.strictEqual(result.policy.maxFrameRate, 60);
      assert.strictEqual(result.policy.animateBorderGlow, true);
    });

    it('should apply explicit overrides', async () => {
      const page = makePage([
        'NVIDIA GeForce RTX 5070', false, false, 60,
        { cpuCores: 32, memoryGB: 32 }, true,
      ]);

      const result = await computeOverlayPolicy(page, { mode: 'off', maxFrameRate: 10 });
      
      assert.strictEqual(result.policy.mode, 'off');
      assert.strictEqual(result.policy.maxFrameRate, 10);
      assert.strictEqual(result.source, 'user');
      assert.strictEqual(result.autoTuned, false);
    });

    it('should handle Intel GPU with prefers-reduced-motion', async () => {
      const page = makePage([
        'Intel UHD Graphics', true, false, 60,
        { cpuCores: 32, memoryGB: 32 }, true,
      ]);

      const result = await computeOverlayPolicy(page);
      
      assert.strictEqual(result.policy.animateBorderGlow, false);
      assert.strictEqual(result.policy.renderStatusRing, false);
      assert.strictEqual(result.policy.maxFrameRate, 30);
    });

    it('should handle battery power reduction', async () => {
      const page = makePage([
        'NVIDIA GeForce RTX 5070', false, true, 60,
        { cpuCores: 32, memoryGB: 32 }, true,
      ]);

      const result = await computeOverlayPolicy(page);
      
      assert.strictEqual(result.policy.mode, 'minimal');
      assert.strictEqual(result.policy.maxFrameRate, 20);
      assert.strictEqual(result.policy.animateBorderGlow, false);
    });

    it('should cap frame rate at display refresh rate', async () => {
      const page = makePage([
        'NVIDIA GeForce RTX 5070', false, false, 48,
        { cpuCores: 32, memoryGB: 32 }, true,
      ]);

      const result = await computeOverlayPolicy(page);
      
      assert.strictEqual(result.policy.maxFrameRate, 48);
    });
  });

  describe('applyEnvOverrides', () => {
    it('should apply EGO_OVERLAY_MODE', () => {
      process.env.EGO_OVERLAY_MODE = 'minimal';
      const policy = applyEnvOverrides({ mode: 'full', maxFrameRate: 60 });
      assert.strictEqual(policy.mode, 'minimal');
    });

    it('should apply EGO_OVERLAY_MAX_FPS', () => {
      process.env.EGO_OVERLAY_MAX_FPS = '45';
      const policy = applyEnvOverrides({ maxFrameRate: 60 });
      assert.strictEqual(policy.maxFrameRate, 45);
    });

    it('should apply boolean overrides', () => {
      process.env.EGO_OVERLAY_BORDER_GLOW = 'false';
      process.env.EGO_OVERLAY_SCRIM = 'true';
      const policy = applyEnvOverrides({
        animateBorderGlow: true,
        renderScrim: false,
      });
      assert.strictEqual(policy.animateBorderGlow, false);
      assert.strictEqual(policy.renderScrim, true);
    });

    it('should apply numeric overrides', () => {
      process.env.EGO_OVERLAY_BUFFER_POOL = '16';
      process.env.EGO_OVERLAY_PARENT_HOLD_MS = '8';
      const policy = applyEnvOverrides({
        bufferPoolSize: 8,
        parentBufferHoldMs: 16,
      });
      assert.strictEqual(policy.bufferPoolSize, 16);
      assert.strictEqual(policy.parentBufferHoldMs, 8);
    });

    it('should ignore invalid numeric values', () => {
      process.env.EGO_OVERLAY_MAX_FPS = 'invalid';
      const policy = applyEnvOverrides({ maxFrameRate: 60 });
      assert.strictEqual(policy.maxFrameRate, 60);
    });
  });
});