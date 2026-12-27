import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { isGeneralTerm } from './term-familiarity.js';

const thresholdsArb = fc
  .record({ a: fc.integer({ min: 1, max: 5 }), b: fc.integer({ min: 1, max: 5 }), shortMaxChars: fc.integer({ min: 0, max: 10 }) })
  .map(({ a, b, shortMaxChars }) => ({ minFamiliarity: Math.min(a, b), shortMinFamiliarity: Math.max(a, b), shortMaxChars }));
const similarArb = fc.boolean();

describe('Feature: slide-ocr-glossary, Property 11: folding general terms is monotonic and never hides a likely misrecognition', () => {
  /**
   * **Validates: Requirements 8.14, 8.16**
   * A higher score never un-folds a term, and a term with a similar spelling in the transcript is never folded.
   */
  it('a higher score never turns a folded term back into an unfolded one', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 20 }),
        fc.integer({ min: 1, max: 4 }),
        thresholdsArb,
        similarArb,
        (text, score, thresholds, similarSpelling) => {
          const low = isGeneralTerm({ text, familiarity: score, similarSpelling }, thresholds);
          const high = isGeneralTerm({ text, familiarity: score + 1, similarSpelling }, thresholds);
          return !low || high;
        }
      ),
      { numRuns: 100 }
    );
  });
  it('a term with a similar spelling in the transcript, an edited term, and a term without a score are never folded', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 20 }),
        fc.integer({ min: 1, max: 5 }),
        thresholdsArb,
        (text, score, thresholds) => {
          return (
            !isGeneralTerm({ text, familiarity: score, similarSpelling: true }, thresholds) &&
            !isGeneralTerm({ text, familiarity: score, edited: true }, thresholds) &&
            !isGeneralTerm({ text }, thresholds)
          );
        }
      ),
      { numRuns: 100 }
    );
  });
  it('a short term is folded only when a normal-length one with the same score is too', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 5 }), thresholdsArb, similarArb, (score, thresholds, similarSpelling) => {
        const short = isGeneralTerm({ text: 'a', familiarity: score, similarSpelling }, { ...thresholds, shortMaxChars: 5 });
        const long = isGeneralTerm({ text: 'a'.repeat(6), familiarity: score, similarSpelling }, { ...thresholds, shortMaxChars: 5 });
        return !short || long;
      }),
      { numRuns: 100 }
    );
  });
});
