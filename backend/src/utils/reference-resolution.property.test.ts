import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  applyAnnotations,
  normalizeForReference,
  parseReferenceResponse,
  validateResolutions,
  type RawReferenceResolution,
  type ReferenceMaterial,
} from './reference-resolution.js';
import { findDemonstratives } from './demonstrative-detection.js';

const fragment = fc.constantFrom('これ', 'それ', 'あれ', 'ここ', 'この資料', 'です', 'を', '見て', '、', '売上', 'データ');
const textArb = fc.array(fragment, { minLength: 1, maxLength: 10 }).map((parts) => parts.join(''));
const termArb = fc
  .array(fc.constantFrom('売', '上', '予', '測', 'モ', 'デ', 'ル', 'A', 'B', '案'), { minLength: 2, maxLength: 8 })
  .map((chars) => chars.join(''));

describe('Feature: demonstrative-resolution, Property 2: 画面・用語集に実在しない語は候補に出ない', () => {
  /**
   * **Validates: Requirements R2.1**
   * Every validated term appears (normalised) in the material the model was given.
   */
  it('validated terms are always found in the material', () => {
    fc.assert(
      fc.property(
        textArb,
        fc.array(termArb, { maxLength: 4 }),
        fc.array(termArb, { maxLength: 4 }),
        fc.array(fc.record({ id: fc.integer({ min: 1, max: 6 }), term: termArb, confidence: fc.double({ min: 0, max: 1, noNaN: true }) }), { maxLength: 6 }),
        (text, screenTexts, glossaryTerms, raw) => {
          const material: ReferenceMaterial = { screenTexts, glossaryTerms };
          const haystacks = [...screenTexts, ...glossaryTerms].map(normalizeForReference);
          const result = validateResolutions(raw, findDemonstratives(text), material, 0.5);
          for (const resolution of result) {
            const key = normalizeForReference(resolution.term);
            expect(haystacks.some((h) => h.includes(key))).toBe(true);
            expect(resolution.confidence).toBeGreaterThanOrEqual(0.5);
            expect(text.startsWith(resolution.surface, resolution.index)).toBe(true);
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});

describe('Feature: demonstrative-resolution, Property 3: 補完の組み立ては決定的で重複しない', () => {
  /**
   * **Validates: Requirements R2.5**
   * The same resolutions give the same text, and an annotated demonstrative is not annotated again.
   */
  it('is deterministic and does not annotate the same demonstrative twice', () => {
    fc.assert(
      fc.property(textArb, termArb, (text, term) => {
        const matches = findDemonstratives(text);
        fc.pre(matches.length > 0);
        const resolutions = matches.map((m) => ({ surface: m.surface, index: m.index, term }));
        expect(applyAnnotations(text, resolutions)).toBe(applyAnnotations(text, resolutions));

        const first = resolutions[0];
        const once = applyAnnotations(text, [first]);
        expect(applyAnnotations(once, [first])).toBe(once);
      }),
      { numRuns: 100 }
    );
  });

  it('keeps the original text as a subsequence: removing the inserted brackets gives the text back', () => {
    fc.assert(
      fc.property(textArb, termArb, (text, term) => {
        const matches = findDemonstratives(text);
        const resolutions = matches.map((m) => ({ surface: m.surface, index: m.index, term }));
        const annotated = applyAnnotations(text, resolutions);
        expect(annotated.split(`（${term}）`).join('')).toBe(text);
      }),
      { numRuns: 100 }
    );
  });
});

describe('Feature: demonstrative-resolution, Property 4: 壊れた応答でも例外を投げない', () => {
  /**
   * **Validates: Requirements R4.1**
   * Parsing never throws, and every returned entry is well formed.
   */
  it('parseReferenceResponse tolerates arbitrary text', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary' }), (raw) => {
        const result: RawReferenceResolution[] = parseReferenceResponse(raw);
        for (const entry of result) {
          expect(Number.isInteger(entry.id) && entry.id >= 1).toBe(true);
          expect(typeof entry.term).toBe('string');
          expect(entry.confidence).toBeGreaterThanOrEqual(0);
          expect(entry.confidence).toBeLessThanOrEqual(1);
        }
      }),
      { numRuns: 100 }
    );
  });

  it('parseReferenceResponse tolerates arbitrary JSON values', () => {
    fc.assert(
      fc.property(fc.json(), (json) => {
        expect(() => parseReferenceResponse(`[${json}]`)).not.toThrow();
      }),
      { numRuns: 100 }
    );
  });
});
