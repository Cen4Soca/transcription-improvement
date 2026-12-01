import { describe, it, expect } from 'vitest';
import {
  GLOSSARY_LIMITS,
  cleanOptionalField,
  computeTermKey,
  validateGlossaryFields,
} from './glossary-term.js';

describe('computeTermKey', () => {
  it('is 16 hex characters and deterministic', () => {
    const key = computeTermKey('Amazon Transcribe');
    expect(key).toMatch(/^[0-9a-f]{16}$/);
    expect(computeTermKey('Amazon Transcribe')).toBe(key);
  });

  it('treats width, case and spacing differences as the same term', () => {
    expect(computeTermKey('Ａｍａｚｏｎ　Transcribe')).toBe(computeTermKey('amazon transcribe'));
    expect(computeTermKey('データ レジデンシー')).toBe(computeTermKey('データレジデンシー'));
  });

  it('distinguishes different terms', () => {
    expect(computeTermKey('Transcribe')).not.toBe(computeTermKey('Translate'));
  });
});

describe('cleanOptionalField', () => {
  it('trims, and turns blank into undefined', () => {
    expect(cleanOptionalField('  メモ ')).toBe('メモ');
    expect(cleanOptionalField('   ')).toBeUndefined();
    expect(cleanOptionalField(undefined)).toBeUndefined();
  });
});

describe('validateGlossaryFields', () => {
  it('accepts valid fields', () => {
    expect(validateGlossaryFields({ term: 'Snowflake', reading: 'スノーフレーク', category: '製品', note: 'メモ' })).toBeNull();
  });

  it('requires a term', () => {
    expect(validateGlossaryFields({ term: '' })).toBe('TERM_REQUIRED');
    expect(validateGlossaryFields({ term: '   ' })).toBe('TERM_REQUIRED');
  });

  it('enforces each length limit', () => {
    expect(validateGlossaryFields({ term: 'a'.repeat(GLOSSARY_LIMITS.term + 1) })).toBe('TERM_TOO_LONG');
    expect(validateGlossaryFields({ term: 'a', reading: 'a'.repeat(GLOSSARY_LIMITS.reading + 1) })).toBe('READING_TOO_LONG');
    expect(validateGlossaryFields({ term: 'a', category: 'a'.repeat(GLOSSARY_LIMITS.category + 1) })).toBe('CATEGORY_TOO_LONG');
    expect(validateGlossaryFields({ term: 'a', note: 'a'.repeat(GLOSSARY_LIMITS.note + 1) })).toBe('NOTE_TOO_LONG');
  });

  it('accepts values exactly at the limit and counts surrogate pairs once', () => {
    expect(validateGlossaryFields({ term: 'a'.repeat(GLOSSARY_LIMITS.term) })).toBeNull();
    expect(validateGlossaryFields({ term: '😀'.repeat(GLOSSARY_LIMITS.term) })).toBeNull();
  });
});
