import { describe, it } from 'vitest';
import fc from 'fast-check';
import {
  aggregateScreenLines,
  isTimestampLine,
  normalizeLineText,
  type AggregateOptions,
  type OcrFrame,
  type OcrLine,
} from './screen-line-aggregation.js';

const POOL = [
  '売上目標は前年比 118%',
  'Amazon Transcribe 導入効果',
  'ホーム 挿入 デザイン',
  'WER (単語誤り率) を改善',
  'ab', // too short -> always filtered
  '2026-11-25 10:34:42', // timestamp -> always filtered
  '第3四半期にβ版を公開',
  '担当: 山田 太郎',
  'ご質問は #proj-review まで',
  '監査ログは 90 日間保持',
];

/** Wide, left-aligned content line: never matches the name-tile rule. */
function contentLine(text: string, confidence: number): OcrLine {
  return { text, confidence, bbox: { left: 0.1, top: 0.3, width: 0.5, height: 0.05 } };
}

const contentLineArb = fc
  .tuple(fc.constantFrom(...POOL), fc.integer({ min: 50, max: 100 }))
  .map(([text, conf]) => contentLine(text, conf));

const optionsArb: fc.Arbitrary<AggregateOptions> = fc.record({
  minConfidence: fc.constantFrom(60, 80, 90),
  minChars: fc.constantFrom(2, 3, 5),
  nameTileMaxAreaRatio: fc.constant(0.015),
  mergeGapSeconds: fc.integer({ min: 10, max: 200 }),
  chromeWindowSeconds: fc.constantFrom(60, 120),
  chromeCoverage: fc.constantFrom(0.5, 0.7, 0.9),
  chromeMinWindows: fc.integer({ min: 1, max: 12 }),
  chromeMinActiveWindows: fc.integer({ min: 1, max: 12 }),
  maxLines: fc.integer({ min: 1, max: 20 }),
});

/** Strictly increasing frame times with random content lines. */
const framesArb = fc
  .array(
    fc.record({
      delta: fc.integer({ min: 1, max: 150 }),
      lines: fc.array(contentLineArb, { minLength: 0, maxLength: 6 }),
    }),
    { minLength: 0, maxLength: 40 }
  )
  .map((items) => {
    let t = 0;
    return items.map((item): OcrFrame => {
      t += item.delta;
      return { timeSec: t, lines: item.lines };
    });
  });

describe('Feature: slide-ocr-glossary, Property 2: ScreenLine aggregation invariants', () => {
  /**
   * **Validates: Requirements 3.2, 3.3, 3.4, 3.5, 3.7, 3.8**
   * Intervals are well-formed, never overlap for the same text, respect the cap,
   * and only contain lines that pass the filter.
   */
  it('produces valid, non-overlapping, capped intervals made of filtered lines only', () => {
    fc.assert(
      fc.property(framesArb, optionsArb, (frames, options) => {
        const lastTime = frames.length > 0 ? frames[frames.length - 1].timeSec : 0;
        const duration = lastTime + 30;
        const result = aggregateScreenLines(frames, duration, options);

        // Keys that pass the filter somewhere in the input.
        const passing = new Set<string>();
        for (const f of frames) {
          for (const l of f.lines) {
            if (
              l.confidence >= options.minConfidence &&
              normalizeLineText(l.text).length >= options.minChars &&
              !isTimestampLine(l.text)
            ) {
              passing.add(normalizeLineText(l.text));
            }
          }
        }
        const frameTimes = new Set(frames.map((f) => f.timeSec));

        const wellFormed = result.every(
          (r) =>
            r.startSec < r.endSec &&
            frameTimes.has(r.startSec) &&
            passing.has(r.textKey) &&
            r.confidence >= options.minConfidence
        );
        const capOk = result.length <= options.maxLines;

        // Same text never overlaps itself.
        const byKey = new Map<string, { s: number; e: number }[]>();
        for (const r of result) {
          const list = byKey.get(r.textKey) ?? [];
          list.push({ s: r.startSec, e: r.endSec });
          byKey.set(r.textKey, list);
        }
        const noOverlap = [...byKey.values()].every((list) => {
          const sorted = [...list].sort((a, b) => a.s - b.s);
          return sorted.every((cur, i) => i === 0 || sorted[i - 1].e <= cur.s);
        });

        return wellFormed && capOk && noOverlap;
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Validates: Requirements 3.5, 3.8**
   * The result is time-ordered, and lowering the cap never adds lines.
   */
  it('is ordered by start time and a smaller cap never yields more lines', () => {
    fc.assert(
      fc.property(framesArb, optionsArb, (frames, options) => {
        const lastTime = frames.length > 0 ? frames[frames.length - 1].timeSec : 0;
        const duration = lastTime + 30;
        const full = aggregateScreenLines(frames, duration, { ...options, maxLines: 5000 });
        const capped = aggregateScreenLines(frames, duration, options);
        const ordered = capped.every((r, i) => i === 0 || capped[i - 1].startSec <= r.startSec);
        return ordered && capped.length <= full.length;
      }),
      { numRuns: 100 }
    );
  });
});

describe('Feature: slide-ocr-glossary, Property 3: name tile frames are excluded', () => {
  /**
   * **Validates: Requirements 3.6, 3.7**
   * Text that only ever appears in participant name tile frames (a small centered
   * line) never shows up in the result, wherever those frames are placed.
   */
  it('never emits lines that only appear in name tile frames', () => {
    const itemArb = fc.oneof(
      fc.record({
        kind: fc.constant<'content'>('content'),
        delta: fc.integer({ min: 1, max: 150 }),
        lines: fc.array(contentLineArb, { minLength: 0, maxLength: 5 }),
      }),
      fc.record({
        kind: fc.constant<'tile'>('tile'),
        delta: fc.integer({ min: 1, max: 150 }),
        lines: fc.constant<OcrLine[]>([]),
      })
    );

    fc.assert(
      fc.property(fc.array(itemArb, { minLength: 1, maxLength: 40 }), optionsArb, (items, options) => {
        let t = 0;
        let tileCount = 0;
        const frames = items.map((item): OcrFrame => {
          t += item.delta;
          if (item.kind === 'tile') {
            tileCount += 1;
            return {
              timeSec: t,
              lines: [
                {
                  text: `TILE_${tileCount} 参加者`,
                  confidence: 99,
                  bbox: { left: 0.45, top: 0.48, width: 0.1, height: 0.04 },
                },
              ],
            };
          }
          return { timeSec: t, lines: item.lines };
        });
        const result = aggregateScreenLines(frames, t + 30, options);
        return result.every((r) => !r.textKey.startsWith('TILE_'));
      }),
      { numRuns: 100 }
    );
  });
});
