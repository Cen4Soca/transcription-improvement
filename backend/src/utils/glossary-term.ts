/**
 * Shared rules for glossary terms: field limits, validation and the stable key.
 * Used by the manual CRUD API, the CSV import and screen-term approval so that
 * every path enforces the same constraints (Requirements 8.7, 10.8, 11.3).
 *
 * Pure functions — no I/O.
 */
import { createHash } from 'node:crypto';

/** Field length limits (characters). */
export const GLOSSARY_LIMITS = {
  term: 100,
  reading: 100,
  category: 50,
  note: 500,
} as const;

export type GlossaryFieldError =
  | 'TERM_REQUIRED'
  | 'TERM_TOO_LONG'
  | 'READING_TOO_LONG'
  | 'CATEGORY_TOO_LONG'
  | 'NOTE_TOO_LONG';

export interface GlossaryFields {
  term: string;
  reading?: string;
  category?: string;
  note?: string;
}

/** Trim a user-supplied field; undefined/empty becomes undefined for optional fields. */
export function cleanOptionalField(value: string | undefined): string | undefined {
  const trimmed = (value ?? '').trim();
  return trimmed === '' ? undefined : trimmed;
}

/** Number of user-perceived characters, counting a surrogate pair once. */
function charLength(value: string): number {
  return Array.from(value).length;
}

/**
 * Validate (already trimmed) glossary fields.
 * @returns the first violated rule, or null when the fields are valid.
 */
export function validateGlossaryFields(fields: GlossaryFields): GlossaryFieldError | null {
  if (fields.term.trim() === '') return 'TERM_REQUIRED';
  if (charLength(fields.term) > GLOSSARY_LIMITS.term) return 'TERM_TOO_LONG';
  if (fields.reading !== undefined && charLength(fields.reading) > GLOSSARY_LIMITS.reading) {
    return 'READING_TOO_LONG';
  }
  if (fields.category !== undefined && charLength(fields.category) > GLOSSARY_LIMITS.category) {
    return 'CATEGORY_TOO_LONG';
  }
  if (fields.note !== undefined && charLength(fields.note) > GLOSSARY_LIMITS.note) {
    return 'NOTE_TOO_LONG';
  }
  return null;
}

/**
 * Stable key for a term inside a team: NFKC-normalised, lower-cased, whitespace
 * removed, then the first 16 hex characters of its SHA-1. Two spellings that
 * differ only in width, case or spacing share one key (so they are duplicates).
 */
export function computeTermKey(term: string): string {
  const normalized = term.normalize('NFKC').toLowerCase().replace(/\s/g, '');
  return createHash('sha1').update(normalized, 'utf8').digest('hex').slice(0, 16);
}
