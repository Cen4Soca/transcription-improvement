/**
 * Glossary CSV import / export (Requirement 10).
 *
 * Columns: `term` (required), `reading`, `category`, `note` (header row required,
 * column order free, unknown columns ignored). UTF-8 with or without a BOM,
 * RFC 4180 style quoting (quoted cells may contain commas, quotes and newlines).
 *
 * CSV-injection (R10.10): values are imported as-is. On export, a cell whose
 * first character could start a spreadsheet formula (`=`, `+`, `-`, `@`, TAB, CR)
 * gets a leading apostrophe so it is not evaluated when opened in a spreadsheet.
 *
 * Pure functions — no I/O. The service maps {@link GlossaryCsvFormatError} to AppError.
 */
import {
  cleanOptionalField,
  computeTermKey,
  validateGlossaryFields,
  type GlossaryFieldError,
} from './glossary-term.js';

export type GlossaryCsvFormatErrorKind = 'TOO_LARGE' | 'TOO_MANY_ROWS' | 'INVALID';

/** The CSV as a whole cannot be processed (as opposed to a single bad row). */
export class GlossaryCsvFormatError extends Error {
  constructor(
    public readonly kind: GlossaryCsvFormatErrorKind,
    message: string
  ) {
    super(message);
    this.name = 'GlossaryCsvFormatError';
  }
}

export interface GlossaryCsvLimits {
  maxBytes: number;
  maxRows: number;
}

export interface GlossaryCsvRow {
  /** 1-based record number in the file; the header is record 1. */
  rowNumber: number;
  term: string;
  reading?: string;
  category?: string;
  note?: string;
  termKey: string;
}

export type GlossaryCsvRowErrorReason = GlossaryFieldError | 'DUPLICATE_IN_FILE';

export interface GlossaryCsvRowError {
  /** The row's term as written (trimmed; may be empty or too long), so the result can show it. */
  term: string;
  rowNumber: number;
  reason: GlossaryCsvRowErrorReason;
}

/** Which optional columns the file's header has (a missing column is not the same as an empty cell). */
export interface GlossaryCsvColumns {
  reading: boolean;
  category: boolean;
  note: boolean;
}

export interface GlossaryCsvParseResult {
  rows: GlossaryCsvRow[];
  errors: GlossaryCsvRowError[];
  columns: GlossaryCsvColumns;
}

const BOM = '\uFEFF';

/** Split CSV text into records of raw (untrimmed) cells. */
function parseRecords(text: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let inQuotes = false;
  let fieldHasContent = false; // distinguishes an empty quoted cell from "no cell yet"

  const endField = () => {
    record.push(field);
    field = '';
    fieldHasContent = false;
  };
  const endRecord = () => {
    endField();
    records.push(record);
    record = [];
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && !fieldHasContent && field === '') {
      inQuotes = true;
      fieldHasContent = true;
    } else if (ch === ',') {
      endField();
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      endRecord();
    } else if (ch === '\n') {
      endRecord();
    } else {
      field += ch;
      fieldHasContent = true;
    }
  }

  if (inQuotes) {
    throw new GlossaryCsvFormatError('INVALID', 'Unterminated quoted cell');
  }
  if (field !== '' || fieldHasContent || record.length > 0) {
    endRecord();
  }
  return records;
}

function isBlankRecord(record: string[]): boolean {
  return record.every((cell) => cell.trim() === '');
}

/**
 * Parse and validate a glossary CSV.
 *
 * @throws GlossaryCsvFormatError when the file is too large, has too many rows,
 *   has no header / no `term` column, or has an unterminated quote.
 */
export function parseGlossaryCsv(text: string, limits: GlossaryCsvLimits): GlossaryCsvParseResult {
  if (Buffer.byteLength(text, 'utf8') > limits.maxBytes) {
    throw new GlossaryCsvFormatError('TOO_LARGE', `CSV exceeds ${limits.maxBytes} bytes`);
  }

  const body = text.startsWith(BOM) ? text.slice(BOM.length) : text;
  const records = parseRecords(body);
  if (records.length === 0) {
    throw new GlossaryCsvFormatError('INVALID', 'CSV has no header row');
  }

  const header = records[0].map((cell) => cell.trim().toLowerCase());
  const termCol = header.indexOf('term');
  if (termCol === -1) {
    throw new GlossaryCsvFormatError('INVALID', 'CSV header must contain a "term" column');
  }
  const readingCol = header.indexOf('reading');
  const categoryCol = header.indexOf('category');
  const noteCol = header.indexOf('note');

  const dataRecords = records
    .map((record, i) => ({ record, rowNumber: i + 1 }))
    .slice(1)
    .filter(({ record }) => !isBlankRecord(record));

  if (dataRecords.length > limits.maxRows) {
    throw new GlossaryCsvFormatError('TOO_MANY_ROWS', `CSV has more than ${limits.maxRows} data rows`);
  }

  const cell = (record: string[], col: number): string | undefined =>
    col >= 0 ? cleanOptionalField(record[col]) : undefined;

  const rows: GlossaryCsvRow[] = [];
  const errors: GlossaryCsvRowError[] = [];
  const seen = new Set<string>();

  for (const { record, rowNumber } of dataRecords) {
    const term = (record[termCol] ?? '').trim();
    const fields = {
      term,
      reading: cell(record, readingCol),
      category: cell(record, categoryCol),
      note: cell(record, noteCol),
    };
    const invalid = validateGlossaryFields(fields);
    if (invalid) {
      errors.push({ rowNumber, reason: invalid, term });
      continue;
    }
    const termKey = computeTermKey(term);
    if (seen.has(termKey)) {
      errors.push({ rowNumber, reason: 'DUPLICATE_IN_FILE', term });
      continue;
    }
    seen.add(termKey);
    rows.push({ rowNumber, ...fields, termKey });
  }

  return {
    rows,
    errors,
    columns: { reading: readingCol >= 0, category: categoryCol >= 0, note: noteCol >= 0 },
  };
}

export interface GlossaryCsvExportItem {
  term: string;
  reading?: string;
  category?: string;
  note?: string;
}

/** Characters that may start a formula in common spreadsheet applications. */
const FORMULA_PREFIX = /^[=+\-@\t\r]/;

/** Escape one cell: neutralise formulas, then quote when required. */
export function escapeCsvCell(value: string | undefined): string {
  let cellValue = value ?? '';
  if (FORMULA_PREFIX.test(cellValue)) {
    cellValue = `'${cellValue}`;
  }
  if (/[",\r\n]/.test(cellValue) || cellValue !== cellValue.trim()) {
    return `"${cellValue.replace(/"/g, '""')}"`;
  }
  return cellValue;
}

/** Build the export CSV (UTF-8 with BOM, CRLF line endings). */
export function buildGlossaryCsv(items: GlossaryCsvExportItem[]): string {
  const lines = ['term,reading,category,note'];
  for (const item of items) {
    lines.push(
      [item.term, item.reading, item.category, item.note].map((v) => escapeCsvCell(v)).join(',')
    );
  }
  return `${BOM}${lines.join('\r\n')}\r\n`;
}
