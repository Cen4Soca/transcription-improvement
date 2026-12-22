import { describe, it, expect, vi, beforeEach } from 'vitest';
import fc from 'fast-check';

vi.mock('../repositories/session-repository.js', () => ({ getSessionById: vi.fn() }));
vi.mock('../repositories/segment-repository.js', () => ({ getSessionSegments: vi.fn() }));
vi.mock('../repositories/filler-repository.js', () => ({
  getFillerChunkResults: vi.fn(),
  saveFillerChunkResult: vi.fn(),
}));

import {
  buildChunks,
  detectFillers,
  parseFillerResponse,
  type FillerDetectionProvider,
} from './filler-detection-service.js';
import { getSessionById } from '../repositories/session-repository.js';
import {
  getSessionSegments,
  type SegmentSummary,
} from '../repositories/segment-repository.js';
import {
  getFillerChunkResults,
  saveFillerChunkResult,
} from '../repositories/filler-repository.js';

const segmentsArb = (maxLength: number) =>
  fc
    .array(fc.string({ minLength: 1, maxLength: 12 }), { maxLength })
    .map((texts): SegmentSummary[] =>
      texts.map((text, i) => ({
        segmentId: `seg-${i}`,
        startTime: i,
        originalText: `${i}:${text}`,
      }))
    );

describe('Feature: segment-deletion, Property 5: chunking covers every segment exactly once', () => {
  /**
   * **Validates: Requirements (約50セグメントごとに分割)**
   * Concatenating the targets of all chunks gives back the input, in order, and no
   * chunk exceeds the chunk size; context never exceeds its size.
   */
  it('partitions the segments in order', () => {
    fc.assert(
      fc.property(
        segmentsArb(120),
        fc.integer({ min: 1, max: 60 }),
        fc.integer({ min: 0, max: 5 }),
        (segments, chunkSize, contextSize) => {
          const chunks = buildChunks(segments, chunkSize, contextSize);

          expect(chunks.flatMap((c) => c.targets)).toEqual(segments);
          for (const chunk of chunks) {
            expect(chunk.targets.length).toBeGreaterThan(0);
            expect(chunk.targets.length).toBeLessThanOrEqual(chunkSize);
            expect(chunk.before.length).toBeLessThanOrEqual(contextSize);
            expect(chunk.after.length).toBeLessThanOrEqual(contextSize);
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});

describe('Feature: segment-deletion, Property 6: parsed positions are always valid', () => {
  /**
   * **Validates: Requirements (応答パースの堅牢性)**
   * Whatever array the model returns, the positions are unique, sorted integers
   * within 1..targetCount.
   */
  it('keeps only unique integers within range, sorted', () => {
    fc.assert(
      fc.property(
        fc.array(fc.oneof(fc.integer({ min: -5, max: 70 }), fc.double({ noNaN: true, noDefaultInfinity: true }))),
        fc.integer({ min: 0, max: 60 }),
        (values, targetCount) => {
          const reply = `Answer: ${JSON.stringify(values)}`;
          const result = parseFillerResponse(reply, targetCount);

          expect(new Set(result).size).toBe(result.length);
          expect([...result].sort((a, b) => a - b)).toEqual(result);
          for (const position of result) {
            expect(Number.isInteger(position)).toBe(true);
            expect(position).toBeGreaterThanOrEqual(1);
            expect(position).toBeLessThanOrEqual(targetCount);
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});

describe('Feature: segment-deletion, Property 7: candidates are a subset of the input segments', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getSessionById).mockResolvedValue({
      sessionId: 's1',
      name: 'S',
      status: 'IN_PROGRESS',
    } as never);
    vi.mocked(getFillerChunkResults).mockResolvedValue(new Map());
    vi.mocked(saveFillerChunkResult).mockResolvedValue(undefined);
  });

  /**
   * **Validates: Requirements (検出結果は入力セグメントの部分集合)**
   * Whatever positions the model returns, candidates are unique ids of the session's
   * segments, in display order, and never include a deleted segment.
   */
  it('only proposes existing, non-deleted segments, in order, without duplicates', async () => {
    await fc.assert(
      fc.asyncProperty(
        segmentsArb(130),
        fc.array(fc.integer({ min: -3, max: 80 }), { maxLength: 20 }),
        fc.array(fc.nat({ max: 129 }), { maxLength: 10 }),
        async (segments, positions, deletedIdx) => {
          const deleted = new Set(deletedIdx);
          const input = segments.map((s, i) => (deleted.has(i) ? { ...s, deleted: true } : s));
          vi.mocked(getSessionSegments).mockResolvedValue(input);
          // the model answers with arbitrary (possibly invalid) positions; the parser filters them
          const provider: FillerDetectionProvider = {
            async detect(chunk) {
              return parseFillerResponse(JSON.stringify(positions), chunk.targets.length);
            },
          };

          const result = await detectFillers('s1', { provider });

          const order = new Map(input.map((s, i) => [s.segmentId, i]));
          const ids = result.candidates;
          expect(new Set(ids).size).toBe(ids.length);
          for (const id of ids) {
            expect(order.has(id)).toBe(true);
            expect(input[order.get(id) as number].deleted).not.toBe(true);
          }
          const indices = ids.map((id) => order.get(id) as number);
          expect([...indices].sort((a, b) => a - b)).toEqual(indices);
        }
      ),
      { numRuns: 100 }
    );
  });
});
