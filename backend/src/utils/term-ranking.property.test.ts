import { describe, it } from 'vitest';
import fc from 'fast-check';
import { minSubstringEditDistance, normalizeForMatch, rankTerm } from './term-ranking.js';

const wordArb = fc.stringMatching(/^[a-z0-9ぁ-んァ-ン一-龥]{3,12}$/);
const textArb = fc.stringMatching(/^[a-z0-9ぁ-んァ-ン一-龥 ]{0,120}$/);

describe('Feature: slide-ocr-glossary, Property 4: term priority', () => {
  /**
   * **Validates: Requirements 8.12**
   * A term shown in two or more display intervals is always HIGH priority.
   */
  it('multi-interval terms are always HIGH', () => {
    fc.assert(
      fc.property(wordArb, textArb, fc.integer({ min: 2, max: 20 }), (term, text, count) => {
        return rankTerm(term, count, text) === 'HIGH';
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Validates: Requirements 8.12**
   * A term that appears verbatim in the transcript and in a single interval is MEDIUM.
   */
  it('a verbatim single-interval term is MEDIUM', () => {
    fc.assert(
      fc.property(wordArb, textArb, textArb, (term, before, after) => {
        return rankTerm(term, 1, `${before}${term}${after}`) === 'MEDIUM';
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Validates: Requirements 8.12**
   * The approximate-substring distance is 0 exactly when the term is a substring,
   * and never exceeds the term length.
   */
  it('edit distance is zero iff the term is a substring, and bounded by the term length', () => {
    fc.assert(
      fc.property(wordArb, textArb, (term, text) => {
        const nt = normalizeForMatch(term);
        const ntext = normalizeForMatch(text);
        const d = minSubstringEditDistance(nt, ntext);
        const contains = ntext.includes(nt);
        return (d === 0) === contains && d <= Array.from(nt).length;
      }),
      { numRuns: 100 }
    );
  });
});
