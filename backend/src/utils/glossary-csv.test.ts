import { describe, it, expect } from 'vitest';
import {
  GlossaryCsvFormatError,
  buildGlossaryCsv,
  escapeCsvCell,
  parseGlossaryCsv,
} from './glossary-csv.js';
import { computeTermKey, GLOSSARY_LIMITS } from './glossary-term.js';

const limits = { maxBytes: 1_048_576, maxRows: 5000 };

function expectFormatError(fn: () => unknown, kind: string): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(GlossaryCsvFormatError);
    expect((error as GlossaryCsvFormatError).kind).toBe(kind);
    return;
  }
  throw new Error(`expected GlossaryCsvFormatError(${kind})`);
}

describe('parseGlossaryCsv', () => {
  it('parses a basic CSV with all columns', () => {
    const csv = 'term,reading,category,note\nSnowflake,スノーフレーク,製品,DWH\nQuickSight,,製品,\n';
    const { rows, errors } = parseGlossaryCsv(csv, limits);
    expect(errors).toEqual([]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ rowNumber: 2, term: 'Snowflake', reading: 'スノーフレーク', category: '製品', note: 'DWH' });
    expect(rows[1]).toMatchObject({ rowNumber: 3, term: 'QuickSight' });
    expect(rows[1].reading).toBeUndefined();
    expect(rows[0].termKey).toBe(computeTermKey('Snowflake'));
  });

  it('accepts a UTF-8 BOM, CRLF line endings and any column order', () => {
    const csv = '\uFEFFnote,TERM\r\nメモ,Amazon Transcribe\r\n';
    const { rows } = parseGlossaryCsv(csv, limits);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ term: 'Amazon Transcribe', note: 'メモ' });
  });

  it('parses quoted cells with commas, quotes and newlines', () => {
    const csv = 'term,note\n"A,B","line1\nline2 ""quoted"""\n';
    const { rows } = parseGlossaryCsv(csv, limits);
    expect(rows[0].term).toBe('A,B');
    expect(rows[0].note).toBe('line1\nline2 "quoted"');
  });

  it('ignores unknown columns and blank lines', () => {
    const csv = 'term,extra\nFoo,x\n\n  ,\nBar,y\n';
    const { rows, errors } = parseGlossaryCsv(csv, limits);
    expect(errors).toEqual([]);
    expect(rows.map((r) => r.term)).toEqual(['Foo', 'Bar']);
  });

  it('reports an empty term with its row number', () => {
    const csv = 'term,reading\nFoo,a\n,reading-only\nBar,b\n';
    const { rows, errors } = parseGlossaryCsv(csv, limits);
    expect(rows.map((r) => r.term)).toEqual(['Foo', 'Bar']);
    expect(errors).toEqual([{ rowNumber: 3, reason: 'TERM_REQUIRED', term: '' }]);
  });

  it('reports over-long fields', () => {
    const csv = `term,note\n${'a'.repeat(GLOSSARY_LIMITS.term + 1)},x\nok,${'n'.repeat(GLOSSARY_LIMITS.note + 1)}\n`;
    const { rows, errors } = parseGlossaryCsv(csv, limits);
    expect(rows).toEqual([]);
    expect(errors).toEqual([
      { rowNumber: 2, reason: 'TERM_TOO_LONG', term: 'a'.repeat(GLOSSARY_LIMITS.term + 1) },
      { rowNumber: 3, reason: 'NOTE_TOO_LONG', term: 'ok' },
    ]);
  });

  it('keeps the first of in-file duplicates (same width/case/spacing) and reports the rest', () => {
    const csv = 'term\nAmazon Transcribe\nＡｍａｚｏｎ　Transcribe\nOther\namazon transcribe\n';
    const { rows, errors } = parseGlossaryCsv(csv, limits);
    expect(rows.map((r) => r.term)).toEqual(['Amazon Transcribe', 'Other']);
    expect(errors).toEqual([
      { rowNumber: 3, reason: 'DUPLICATE_IN_FILE', term: 'Ａｍａｚｏｎ　Transcribe' },
      { rowNumber: 5, reason: 'DUPLICATE_IN_FILE', term: 'amazon transcribe' },
    ]);
  });

  it('stores formula-like values as-is on import', () => {
    const { rows } = parseGlossaryCsv('term\n=SUM(A1)\n+81\n', limits);
    expect(rows.map((r) => r.term)).toEqual(['=SUM(A1)', '+81']);
  });

  it('rejects a file larger than the byte limit', () => {
    expectFormatError(() => parseGlossaryCsv('term\nabcdef', { maxBytes: 5, maxRows: 10 }), 'TOO_LARGE');
  });

  it('counts bytes, not characters', () => {
    expectFormatError(() => parseGlossaryCsv('term\nあいう', { maxBytes: 12, maxRows: 10 }), 'TOO_LARGE');
  });

  it('rejects more data rows than the limit (blank rows do not count)', () => {
    expectFormatError(() => parseGlossaryCsv('term\na\nb\nc\n', { maxBytes: 1000, maxRows: 2 }), 'TOO_MANY_ROWS');
    expect(parseGlossaryCsv('term\na\n\n\nb\n', { maxBytes: 1000, maxRows: 2 }).rows).toHaveLength(2);
  });

  it('rejects an empty file, a missing term column and an unterminated quote', () => {
    expectFormatError(() => parseGlossaryCsv('', limits), 'INVALID');
    expectFormatError(() => parseGlossaryCsv('reading,note\nx,y\n', limits), 'INVALID');
    expectFormatError(() => parseGlossaryCsv('term\n"unterminated\n', limits), 'INVALID');
  });

  it('handles a final row without a trailing newline', () => {
    const { rows } = parseGlossaryCsv('term,note\nFoo,bar', limits);
    expect(rows[0]).toMatchObject({ term: 'Foo', note: 'bar' });
  });
});

describe('escapeCsvCell', () => {
  it('prefixes an apostrophe to formula-like cells', () => {
    expect(escapeCsvCell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(escapeCsvCell('+81')).toBe("'+81");
    expect(escapeCsvCell('-1')).toBe("'-1");
    expect(escapeCsvCell('@user')).toBe("'@user");
  });

  it('leaves ordinary cells untouched and handles undefined', () => {
    expect(escapeCsvCell('Snowflake')).toBe('Snowflake');
    expect(escapeCsvCell('スノーフレーク')).toBe('スノーフレーク');
    expect(escapeCsvCell(undefined)).toBe('');
  });

  it('quotes cells with commas, quotes and newlines', () => {
    expect(escapeCsvCell('a,b')).toBe('"a,b"');
    expect(escapeCsvCell('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvCell('a\nb')).toBe('"a\nb"');
  });

  it('quotes a formula cell that also needs quoting, with the apostrophe inside', () => {
    expect(escapeCsvCell('=A1,B1')).toBe('"\'=A1,B1"');
  });
});

describe('buildGlossaryCsv', () => {
  it('writes a BOM, the header and CRLF line endings', () => {
    const csv = buildGlossaryCsv([{ term: 'Snowflake', reading: 'スノーフレーク', category: '製品', note: 'DWH' }]);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toBe('\uFEFFterm,reading,category,note\r\nSnowflake,スノーフレーク,製品,DWH\r\n');
  });

  it('writes only the header for an empty glossary', () => {
    expect(buildGlossaryCsv([])).toBe('\uFEFFterm,reading,category,note\r\n');
  });
});

describe('parseGlossaryCsv - columns', () => {
  const limits = { maxBytes: 1024 * 1024, maxRows: 100 };

  it('reports which optional columns the header has', () => {
    expect(parseGlossaryCsv('term,reading,category,note\r\na,,,\r\n', limits).columns).toEqual({
      reading: true,
      category: true,
      note: true,
    });
    expect(parseGlossaryCsv('term\r\na\r\n', limits).columns).toEqual({
      reading: false,
      category: false,
      note: false,
    });
    expect(parseGlossaryCsv('NOTE, Term\r\nn,a\r\n', limits).columns).toEqual({
      reading: false,
      category: false,
      note: true,
    });
  });

  it('a present column with an empty cell is not the same as a missing column', () => {
    const present = parseGlossaryCsv('term,note\r\na,\r\n', limits);
    expect(present.columns.note).toBe(true);
    expect(present.rows[0].note).toBeUndefined();
  });
});
