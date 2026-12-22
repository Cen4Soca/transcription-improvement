import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  excludeDeletedSegments,
  generateTranscriptionSrt,
  type DownloadSegment,
} from './download-service.js';

const segmentArb: fc.Arbitrary<DownloadSegment> = fc.record({
  segmentId: fc.uuid(),
  startTime: fc.float({ min: 0, max: 7200, noNaN: true, noDefaultInfinity: true }),
  endTime: fc.float({ min: 0, max: 7200, noNaN: true, noDefaultInfinity: true }),
  text: fc.string({ minLength: 1, maxLength: 50 }),
  consensusStatus: fc.constantFrom<'UNDECIDED' | 'CONFIRMED' | 'CONFLICT'>(
    'UNDECIDED',
    'CONFIRMED',
    'CONFLICT'
  ),
  deleted: fc.option(fc.constant(true), { nil: undefined }),
});

describe('Feature: segment-deletion, Property 2: deleted segments are excluded from downloads', () => {
  /**
   * **Validates: Requirements (確定削除はダウンロードから除外)**
   * No deleted segment survives, every non-deleted segment is kept, order is preserved.
   */
  it('keeps exactly the non-deleted segments in their original order', () => {
    fc.assert(
      fc.property(fc.array(segmentArb, { maxLength: 30 }), (segments) => {
        const result = excludeDeletedSegments(segments);
        expect(result.every((s) => s.deleted !== true)).toBe(true);
        expect(result).toEqual(segments.filter((s) => s.deleted !== true));
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Validates: Requirements (SRT の連番は除外後に振る)**
   * SRT cue indices are contiguous (1..N) after excluding deleted segments.
   */
  it('numbers SRT cues contiguously after exclusion', () => {
    fc.assert(
      fc.property(fc.array(segmentArb, { maxLength: 30 }), (segments) => {
        const kept = excludeDeletedSegments(segments);
        const srt = generateTranscriptionSrt(kept);
        const indices = srt
          .split(/\r?\n\r?\n/)
          .map((block) => block.split(/\r?\n/)[0] ?? '')
          .filter((line) => /^\d+$/.test(line))
          .map(Number);
        expect(indices).toEqual(kept.map((_, i) => i + 1));
      }),
      { numRuns: 100 }
    );
  });
});
