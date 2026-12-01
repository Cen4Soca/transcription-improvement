import { describe, it } from 'vitest';
import fc from 'fast-check';
import { buildGlossaryCsv, parseGlossaryCsv } from './glossary-csv.js';
import { computeTermKey } from './glossary-term.js';

const limits = { maxBytes: 5_000_000, maxRows: 100_000 };

/**
 * Strings made of characters that stress CSV quoting and formula detection.
 *
 * The apostrophe is deliberately excluded: export protects a formula-like cell
 * ("+") by prefixing an apostrophe ("'+"), and import stores values as-is
 * (Requirement 10.10), so the two spellings "+" and "'+" are indistinguishable
 * after a round trip. That ambiguity is inherent to the protection scheme.
 */
const TRICKY = [',', '"', '\n', '\r', '=', '+', '-', '@', ' ', '\t', 'a', 'B', '1', 'あ', '漢', 'ー', '😀'];
const trickyStringArb = fc
  .array(fc.constantFrom(...TRICKY), { minLength: 0, maxLength: 12 })
  .map((chars) => chars.join('').trim());

const termArb = trickyStringArb.filter((s) => s.length > 0);
const optionalArb = trickyStringArb.map((s) => (s === '' ? undefined : s));

const itemArb = fc.record({
  term: termArb,
  reading: optionalArb,
  category: optionalArb,
  note: optionalArb,
});

/** Items with pairwise-distinct term keys (duplicates are rejected by the importer). */
const itemsArb = fc.array(itemArb, { maxLength: 15 }).map((items) => {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = computeTermKey(item.term);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
});

const FORMULA = /^[=+\-@\t\r]/;
const expected = (value: string | undefined): string | undefined =>
  value !== undefined && FORMULA.test(value) ? `'${value}` : value;

describe('Feature: slide-ocr-glossary, Property 6: glossary CSV round trip', () => {
  /**
   * **Validates: Requirements 10.4, 10.10, 10.11**
   * Exporting and re-importing a glossary reproduces every term, reading, category and
   * note. Formula-like cells come back with the protective leading apostrophe only.
   */
  it('re-importing an export reproduces the items (formula cells gain a leading apostrophe)', () => {
    fc.assert(
      fc.property(itemsArb, (items) => {
        const csv = buildGlossaryCsv(items);
        const { rows, errors } = parseGlossaryCsv(csv, limits);
        if (errors.length > 0 || rows.length !== items.length) return false;
        return items.every((item, i) => {
          const row = rows[i];
          return (
            row.term === expected(item.term) &&
            row.reading === expected(item.reading) &&
            row.category === expected(item.category) &&
            row.note === expected(item.note)
          );
        });
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Validates: Requirements 10.10**
   * No exported cell starts with a formula trigger character unless it is protected
   * (that is, every unquoted or quoted cell body never begins with = + - @ TAB CR).
   */
  it('never lets an exported cell begin with a formula trigger', () => {
    fc.assert(
      fc.property(itemsArb, (items) => {
        const csv = buildGlossaryCsv(items);
        // Parse back without interpretation: the raw cell values must be safe.
        const { rows } = parseGlossaryCsv(csv, limits);
        const cells = rows.flatMap((r) => [r.term, r.reading, r.category, r.note]);
        return cells.every((c) => c === undefined || !FORMULA.test(c));
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Validates: Requirements 10.9**
   * Importing the same term twice in one file keeps only the first occurrence.
   */
  it('keeps one row per term key and reports later duplicates', () => {
    fc.assert(
      fc.property(itemsArb, (items) => {
        if (items.length === 0) return true;
        const doubled = [...items, items[0]];
        const csv = buildGlossaryCsv(doubled);
        const { rows, errors } = parseGlossaryCsv(csv, limits);
        return rows.length === items.length && errors.length === 1 && errors[0].reason === 'DUPLICATE_IN_FILE';
      }),
      { numRuns: 100 }
    );
  });
});
