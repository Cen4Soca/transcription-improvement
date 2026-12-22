import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { filterActiveSegments, getDeletedState } from './deleted-segments';
import type { Segment } from '../types/segment';

const seg = (segmentId: string, deleted?: boolean): Segment => ({
  segmentId,
  sessionId: 's1',
  startTime: 0,
  endTime: 1,
  originalText: 'text',
  consensusStatus: 'UNDECIDED',
  ...(deleted ? { deleted: true } : {}),
});

describe('getDeletedState', () => {
  it('returns confirmed when the consensus deleted the segment', () => {
    expect(getDeletedState(seg('a', true))).toBe('confirmed');
  });

  it('returns pending when only the reviewer voted to delete it', () => {
    expect(getDeletedState(seg('a'), new Set(['a']))).toBe('pending');
  });

  it('prefers confirmed over pending', () => {
    expect(getDeletedState(seg('a', true), new Set(['a']))).toBe('confirmed');
  });

  it('returns null for a segment that is not deleted', () => {
    expect(getDeletedState(seg('a'), new Set(['b']))).toBeNull();
    expect(getDeletedState(seg('a'))).toBeNull();
  });
});

describe('Feature: segment-deletion, Property 3: filterActiveSegments', () => {
  /**
   * **Validates: Requirements (削除済みは校閲操作の対象から外す)**
   * The result is exactly the segments that are neither confirmed-deleted nor
   * pending-deleted, in the original order.
   */
  it('keeps exactly the non-deleted segments in order', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.uuid(), fc.boolean()), { maxLength: 30 }),
        fc.array(fc.nat({ max: 29 }), { maxLength: 10 }),
        (specs, pendingIdx) => {
          // unique ids
          const unique = new Map(specs);
          const segments = Array.from(unique.entries()).map(([id, del]) => seg(id, del));
          const pending = new Set(
            pendingIdx.map((i) => segments[i]?.segmentId).filter((id): id is string => !!id)
          );

          const result = filterActiveSegments(segments, pending);

          expect(result).toEqual(
            segments.filter((s) => s.deleted !== true && !pending.has(s.segmentId))
          );
        }
      ),
      { numRuns: 100 }
    );
  });
});
