import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { latestVotesByUser } from './consensus-votes.js';
import { DELETED_SENTINEL } from './deleted-sentinel.js';

const userIdArb = fc.constantFrom('u1', 'u2', 'u3', 'u4');
const typeArb = fc.constantFrom('TEXT', 'DELETE', 'SPEAKER', 'SPEAKER_RENAME');

const correctionArb = fc.record({
  userId: userIdArb,
  correctionType: typeArb,
  afterText: fc.oneof(fc.string(), fc.constant(DELETED_SENTINEL), fc.constant('')),
});

describe('Feature: segment-deletion, Property 1: only TEXT/DELETE corrections vote', () => {
  /**
   * **Validates: Requirements (consensus vote integrity)**
   * Speaker corrections never change the vote result: removing them from the
   * input yields exactly the same votes.
   */
  it('ignores SPEAKER and SPEAKER_RENAME corrections', () => {
    fc.assert(
      fc.property(fc.array(correctionArb, { maxLength: 30 }), (items) => {
        const withAll = latestVotesByUser(items);
        const votingOnly = latestVotesByUser(
          items.filter((i) => i.correctionType === 'TEXT' || i.correctionType === 'DELETE')
        );
        expect(withAll).toEqual(votingOnly);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Validates: Requirements (one vote per reviewer)**
   * Each reviewer contributes at most one vote and it is their latest voting correction.
   */
  it('returns at most one vote per reviewer, taken from their latest voting correction', () => {
    fc.assert(
      fc.property(fc.array(correctionArb, { maxLength: 30 }), (items) => {
        const votes = latestVotesByUser(items);
        const userIds = votes.map((v) => v.userId);
        expect(new Set(userIds).size).toBe(userIds.length);

        for (const vote of votes) {
          const latest = [...items]
            .reverse()
            .find(
              (i) =>
                i.userId === vote.userId &&
                (i.correctionType === 'TEXT' || i.correctionType === 'DELETE')
            );
          expect(vote.afterText).toBe(latest?.afterText);
        }
      }),
      { numRuns: 100 }
    );
  });
});
