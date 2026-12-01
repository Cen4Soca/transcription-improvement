import { describe, it } from 'vitest';
import fc from 'fast-check';
import { thinFrames, bucketLengthSeconds, type FrameCandidate } from './frame-thinning.js';

/** Arbitrary candidate lists with unique indices and a matching video duration. */
const scenarioArb = fc
  .record({
    durationSec: fc.integer({ min: 60, max: 20000 }),
    maxFrames: fc.integer({ min: 5, max: 120 }),
    raw: fc.array(
      fc.record({
        t: fc.double({ min: 0, max: 1, noNaN: true }),
        score: fc.double({ min: 0, max: 1, noNaN: true }),
        isSafety: fc.boolean(),
      }),
      { minLength: 0, maxLength: 400 }
    ),
  })
  .map(({ durationSec, maxFrames, raw }) => ({
    durationSec,
    maxFrames,
    candidates: raw.map(
      (r, i): FrameCandidate => ({
        index: i,
        timeSec: r.t * durationSec,
        score: r.score,
        isSafety: r.isSafety,
      })
    ),
  }));

describe('Feature: slide-ocr-glossary, Property 1: frame thinning', () => {
  /**
   * **Validates: Requirements 2.3**
   * The result never exceeds the budget, is a subset of the input, and is time-ordered.
   */
  it('respects the budget, returns a time-ordered subset of the input', () => {
    fc.assert(
      fc.property(scenarioArb, ({ durationSec, maxFrames, candidates }) => {
        const { selected } = thinFrames(candidates, durationSec, maxFrames);
        const inputIndices = new Set(candidates.map((c) => c.index));
        const sizeOk = selected.length <= maxFrames;
        const subsetOk = selected.every((c) => inputIndices.has(c.index));
        const uniqueOk = new Set(selected.map((c) => c.index)).size === selected.length;
        const orderOk = selected.every((c, i) => i === 0 || selected[i - 1].timeSec <= c.timeSec);
        return sizeOk && subsetOk && uniqueOk && orderOk;
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Validates: Requirements 2.3**
   * When the candidates already fit the budget, nothing is dropped.
   */
  it('keeps every candidate when they fit the budget', () => {
    fc.assert(
      fc.property(scenarioArb, ({ durationSec, maxFrames, candidates }) => {
        const fitting = candidates.slice(0, maxFrames);
        const { selected, thinned } = thinFrames(fitting, durationSec, maxFrames);
        return !thinned && selected.length === fitting.length;
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Validates: Requirements 2.3**
   * Safety frames are never dropped (as long as they fit the budget themselves).
   */
  it('keeps all safety frames when they fit the budget', () => {
    fc.assert(
      fc.property(scenarioArb, ({ durationSec, maxFrames, candidates }) => {
        const safety = candidates.filter((c) => c.isSafety);
        if (safety.length > maxFrames) return true;
        const { selected } = thinFrames(candidates, durationSec, maxFrames);
        const kept = new Set(selected.map((c) => c.index));
        return safety.every((c) => kept.has(c.index));
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Validates: Requirements 2.3**
   * Every time bucket that has candidates keeps at least one frame, so the
   * second half of a video can never disappear entirely.
   */
  it('keeps at least one frame in every non-empty time bucket', () => {
    fc.assert(
      fc.property(scenarioArb, ({ durationSec, maxFrames, candidates }) => {
        const safetyCount = candidates.filter((c) => c.isSafety).length;
        if (safetyCount >= maxFrames) return true;
        const budget = maxFrames - safetyCount;
        const regular = candidates.filter((c) => !c.isSafety);
        const lastTime = regular.reduce((m, c) => Math.max(m, c.timeSec), 0);
        const effective = Math.max(durationSec, lastTime + 1);
        const bucketSec = bucketLengthSeconds(effective, budget);
        const bucketCount = Math.max(1, Math.ceil(effective / bucketSec));
        const bucketOf = (t: number) =>
          Math.min(Math.max(Math.floor(t / bucketSec), 0), bucketCount - 1);

        const { selected } = thinFrames(candidates, durationSec, maxFrames);
        const keptBuckets = new Set(selected.filter((c) => !c.isSafety).map((c) => bucketOf(c.timeSec)));
        const needed = new Set(regular.map((c) => bucketOf(c.timeSec)));
        // Only meaningful when thinning actually happened.
        if (candidates.length <= maxFrames) return true;
        return [...needed].every((b) => keptBuckets.has(b));
      }),
      { numRuns: 100 }
    );
  });
});
