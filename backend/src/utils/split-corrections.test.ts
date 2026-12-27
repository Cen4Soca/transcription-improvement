import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { hasContentCorrections } from './split-corrections.js';

const text = (userId: string, afterText: string, createdAt: string) => ({
  userId,
  correctionType: 'TEXT' as const,
  afterText,
  createdAt,
});

describe('hasContentCorrections', () => {
  it('has no content corrections when there are no corrections', () => {
    expect(hasContentCorrections([], 'abc')).toBe(false);
  });

  it('ignores a confirmation that leaves the text unchanged', () => {
    expect(hasContentCorrections([text('u1', 'abc', '2025-01-01T00:00:00Z')], 'abc')).toBe(false);
  });

  it('ignores a reviewer who edited and then reverted to the original text', () => {
    expect(
      hasContentCorrections(
        [text('u1', 'abX', '2025-01-01T00:00:00Z'), text('u1', 'abc', '2025-01-01T00:01:00Z')],
        'abc'
      )
    ).toBe(false);
  });

  it('counts a changed text, even when another reviewer left it unchanged', () => {
    expect(
      hasContentCorrections(
        [text('u1', 'abc', '2025-01-01T00:00:00Z'), text('u2', 'abX', '2025-01-01T00:00:00Z')],
        'abc'
      )
    ).toBe(true);
  });

  it('counts a reviewer whose latest text differs from the original', () => {
    expect(
      hasContentCorrections(
        [text('u1', 'abc', '2025-01-01T00:00:00Z'), text('u1', 'abX', '2025-01-01T00:01:00Z')],
        'abc'
      )
    ).toBe(true);
  });

  it('counts a deletion vote', () => {
    expect(
      hasContentCorrections(
        [{ userId: 'u1', correctionType: 'DELETE', afterText: 'abc', createdAt: '2025-01-01T00:00:00Z' }],
        'abc'
      )
    ).toBe(true);
  });

  it('ignores a speaker change', () => {
    expect(
      hasContentCorrections(
        [{ userId: 'u1', correctionType: 'SPEAKER', afterText: 'abc', createdAt: '2025-01-01T00:00:00Z' }],
        'abc'
      )
    ).toBe(false);
  });

  it('still counts a changed text next to a speaker change', () => {
    expect(
      hasContentCorrections(
        [
          { userId: 'u1', correctionType: 'SPEAKER', afterText: 'abc', createdAt: '2025-01-01T00:00:00Z' },
          text('u1', 'abX', '2025-01-01T00:01:00Z'),
        ],
        'abc'
      )
    ).toBe(true);
  });

  /**
   * Property: when every correction carries the original text, nothing blocks,
   * whatever the order or the number of reviewers.
   */
  it('never blocks when all TEXT corrections carry the original text', () => {
    fc.assert(
      fc.property(
        fc.string(),
        fc.array(fc.tuple(fc.constantFrom('u1', 'u2', 'u3'), fc.nat(1000)), { maxLength: 10 }),
        (original, entries) => {
          const corrections = entries.map(([userId, t]) =>
            text(userId, original, new Date(t * 1000).toISOString())
          );
          return hasContentCorrections(corrections, original) === false;
        }
      ),
      { numRuns: 100 }
    );
  });
});
