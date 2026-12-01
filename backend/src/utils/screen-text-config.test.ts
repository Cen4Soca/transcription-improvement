import { describe, it, expect } from 'vitest';
import { getScreenTextConfig, DEFAULT_SCREEN_TEXT_CONFIG } from './screen-text-config.js';

describe('getScreenTextConfig', () => {
  it('returns the PoC-validated defaults when nothing is set', () => {
    expect(getScreenTextConfig({})).toEqual(DEFAULT_SCREEN_TEXT_CONFIG);
    expect(DEFAULT_SCREEN_TEXT_CONFIG.sceneThreshold).toBe(0.004);
    expect(DEFAULT_SCREEN_TEXT_CONFIG.minGapSeconds).toBe(3);
    expect(DEFAULT_SCREEN_TEXT_CONFIG.maxFrames).toBe(500);
    expect(DEFAULT_SCREEN_TEXT_CONFIG.chromeCoverage).toBe(0.85);
    expect(DEFAULT_SCREEN_TEXT_CONFIG.ocrConcurrency).toBe(2);
  });

  it('applies valid overrides', () => {
    const cfg = getScreenTextConfig({
      SCREEN_TEXT_SCENE_THRESHOLD: '0.01',
      SCREEN_TEXT_MAX_FRAMES: '300',
      SCREEN_TEXT_OCR_CONCURRENCY: '4',
    });
    expect(cfg.sceneThreshold).toBe(0.01);
    expect(cfg.maxFrames).toBe(300);
    expect(cfg.ocrConcurrency).toBe(4);
  });

  it('falls back to the default for unparsable values', () => {
    const cfg = getScreenTextConfig({ SCREEN_TEXT_MAX_FRAMES: 'abc', SCREEN_TEXT_MIN_GAP_SECONDS: '' });
    expect(cfg.maxFrames).toBe(DEFAULT_SCREEN_TEXT_CONFIG.maxFrames);
    expect(cfg.minGapSeconds).toBe(DEFAULT_SCREEN_TEXT_CONFIG.minGapSeconds);
  });

  it('falls back to the default for out-of-range values', () => {
    const cfg = getScreenTextConfig({
      SCREEN_TEXT_MAX_FRAMES: '999999',
      SCREEN_TEXT_CHROME_COVERAGE: '5',
      SCREEN_TEXT_OCR_CONCURRENCY: '0',
    });
    expect(cfg.maxFrames).toBe(DEFAULT_SCREEN_TEXT_CONFIG.maxFrames);
    expect(cfg.chromeCoverage).toBe(DEFAULT_SCREEN_TEXT_CONFIG.chromeCoverage);
    expect(cfg.ocrConcurrency).toBe(DEFAULT_SCREEN_TEXT_CONFIG.ocrConcurrency);
  });

  it('rejects non-integers where an integer is required', () => {
    const cfg = getScreenTextConfig({ SCREEN_TEXT_MAX_FRAMES: '250.5' });
    expect(cfg.maxFrames).toBe(DEFAULT_SCREEN_TEXT_CONFIG.maxFrames);
  });

  it('accepts fractional values where allowed (seconds)', () => {
    const cfg = getScreenTextConfig({ SCREEN_TEXT_MIN_GAP_SECONDS: '2.5' });
    expect(cfg.minGapSeconds).toBe(2.5);
  });
});
