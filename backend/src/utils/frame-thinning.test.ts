import { describe, it, expect } from 'vitest';
import { thinFrames, bucketLengthSeconds, type FrameCandidate } from './frame-thinning.js';

function cand(index: number, timeSec: number, score = 0.01, isSafety = false): FrameCandidate {
  return { index, timeSec, score, isSafety };
}

describe('thinFrames', () => {
  it('returns the input (time-ordered) when candidates fit the budget', () => {
    const input = [cand(2, 30), cand(1, 10), cand(3, 50)];
    const result = thinFrames(input, 100, 5);
    expect(result.thinned).toBe(false);
    expect(result.selected.map((c) => c.index)).toEqual([1, 2, 3]);
  });

  it('handles an empty candidate list', () => {
    expect(thinFrames([], 100, 5)).toEqual({ selected: [], thinned: false });
  });

  it('does not mutate the input array', () => {
    const input = [cand(2, 30), cand(1, 10), cand(3, 50)];
    const copy = [...input];
    thinFrames(input, 100, 2);
    expect(input).toEqual(copy);
  });

  it('keeps frames from the whole video instead of cutting off the tail', () => {
    // 600 candidates, one per second over 10 minutes; budget 20.
    const input = Array.from({ length: 600 }, (_, i) => cand(i, i, 0.01));
    const result = thinFrames(input, 600, 20);
    expect(result.thinned).toBe(true);
    expect(result.selected.length).toBe(20);
    const times = result.selected.map((c) => c.timeSec);
    expect(Math.min(...times)).toBeLessThan(60);
    expect(Math.max(...times)).toBeGreaterThanOrEqual(540);
  });

  it('always keeps safety frames and spends the remaining budget on others', () => {
    const safety = [cand(1000, 0, 0, true), cand(1001, 60, 0, true), cand(1002, 120, 0, true)];
    const regular = Array.from({ length: 50 }, (_, i) => cand(i, i * 4, 0.02));
    const result = thinFrames([...safety, ...regular], 200, 10);
    expect(result.selected.length).toBe(10);
    for (const s of safety) {
      expect(result.selected.some((c) => c.index === s.index)).toBe(true);
    }
  });

  it('prefers candidates with a larger scene-change score inside a bucket', () => {
    // All inside the first 60s bucket; budget leaves room for exactly two.
    const input = [
      cand(1, 5, 0.9),
      cand(2, 10, 0.1),
      cand(3, 15, 0.8),
      cand(4, 20, 0.2),
      cand(5, 25, 0.3),
    ];
    const result = thinFrames(input, 60, 2);
    expect(result.selected.map((c) => c.index)).toEqual([1, 3]);
  });

  it('redistributes unused share from sparse buckets to busy ones', () => {
    // Bucket 0 (0-60s) has 1 candidate; bucket 1 (60-120s) has 30. Budget 11.
    const input = [cand(0, 10), ...Array.from({ length: 30 }, (_, i) => cand(i + 1, 61 + i, 0.01 + i / 1000))];
    const result = thinFrames(input, 120, 11);
    expect(result.selected.length).toBe(11);
    expect(result.selected.filter((c) => c.timeSec < 60).length).toBe(1);
    expect(result.selected.filter((c) => c.timeSec >= 60).length).toBe(10);
  });

  it('keeps an evenly spread subset when safety frames alone exceed the budget', () => {
    const safety = Array.from({ length: 10 }, (_, i) => cand(i, i * 60, 0, true));
    const result = thinFrames(safety, 600, 4);
    expect(result.selected.length).toBe(4);
    expect(result.thinned).toBe(true);
    expect(result.selected.every((c) => c.isSafety)).toBe(true);
  });

  it('tolerates candidates beyond the reported duration', () => {
    const input = Array.from({ length: 40 }, (_, i) => cand(i, i * 10, 0.01));
    const result = thinFrames(input, 100, 8);
    expect(result.selected.length).toBe(8);
  });
});

describe('bucketLengthSeconds', () => {
  it('never goes below 60 seconds', () => {
    expect(bucketLengthSeconds(300, 500)).toBe(60);
  });

  it('grows with the duration so the bucket count never exceeds the budget', () => {
    const duration = 36000;
    const budget = 100;
    const len = bucketLengthSeconds(duration, budget);
    expect(Math.ceil(duration / len)).toBeLessThanOrEqual(budget);
  });

  it('falls back to the minimum for degenerate input', () => {
    expect(bucketLengthSeconds(0, 10)).toBe(60);
    expect(bucketLengthSeconds(100, 0)).toBe(60);
  });
});
