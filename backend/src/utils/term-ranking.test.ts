import { describe, it, expect } from 'vitest';
import { minSubstringEditDistance, normalizeForMatch, rankTerm, rankTerms } from './term-ranking.js';

describe('normalizeForMatch', () => {
  it('applies NFKC, lower-case and whitespace removal', () => {
    expect(normalizeForMatch('Ａｍａｚｏｎ　Transcribe')).toBe('amazontranscribe');
  });
});

describe('minSubstringEditDistance', () => {
  it('is 0 for an exact substring', () => {
    expect(minSubstringEditDistance('abc', 'xxabcxx')).toBe(0);
  });

  it('counts a single substitution, insertion or deletion', () => {
    expect(minSubstringEditDistance('transcribe', 'amazontranscrib')).toBe(1); // deletion
    expect(minSubstringEditDistance('transcribe', 'xtranscripe')).toBe(1); // substitution
    expect(minSubstringEditDistance('transcribe', 'transcribbe')).toBe(1); // insertion
  });

  it('handles empty inputs', () => {
    expect(minSubstringEditDistance('', 'abc')).toBe(0);
    expect(minSubstringEditDistance('abc', '')).toBe(3);
  });

  it('works for Japanese text', () => {
    expect(minSubstringEditDistance('データレジデンシー', '今日はデータレジデンスの話')).toBe(2);
  });
});

describe('rankTerm', () => {
  const transcript = '今日はデータレジデンスの方針と Amazon Transcribe の導入効果について話します';

  it('is MEDIUM when the term already appears verbatim', () => {
    expect(rankTerm('Amazon Transcribe', 1, transcript)).toBe('MEDIUM');
  });

  it('is MEDIUM regardless of case, width and spacing', () => {
    expect(rankTerm('ａｍａｚｏｎtranscribe', 1, transcript)).toBe('MEDIUM');
  });

  it('is HIGH when only a similar spelling appears (likely misrecognition)', () => {
    expect(rankTerm('データレジデンシー', 1, transcript)).toBe('HIGH');
  });

  it('is LOW when neither the term nor a similar spelling appears', () => {
    expect(rankTerm('イベントブリッジ', 1, transcript)).toBe('LOW');
  });

  it('is HIGH when the term appears in two or more display intervals', () => {
    expect(rankTerm('イベントブリッジ', 2, transcript)).toBe('HIGH');
    expect(rankTerm('Amazon Transcribe', 3, transcript)).toBe('HIGH');
  });

  it('does not fuzzy-match very short terms', () => {
    expect(rankTerm('AB', 1, 'AC AD AE')).toBe('LOW');
    expect(rankTerm('AB', 1, 'xxABxx')).toBe('MEDIUM');
  });

  it('handles an empty transcript', () => {
    expect(rankTerm('Snowflake', 1, '')).toBe('LOW');
  });
});

describe('rankTerms', () => {
  it('orders HIGH, MEDIUM, LOW, then by interval count, then by term', () => {
    const transcript = 'Transcribe を使う。データレジデンス。';
    const ranked = rankTerms(
      [
        { term: 'イベントブリッジ', intervalCount: 1 }, // LOW
        { term: 'Transcribe', intervalCount: 1 }, // MEDIUM
        { term: 'データレジデンシー', intervalCount: 1 }, // HIGH (similar)
        { term: 'バケット', intervalCount: 4 }, // HIGH (multi interval)
      ],
      transcript
    );
    expect(ranked.map((r) => r.item.term)).toEqual([
      'バケット',
      'データレジデンシー',
      'Transcribe',
      'イベントブリッジ',
    ]);
    expect(ranked.map((r) => r.priority)).toEqual(['HIGH', 'HIGH', 'MEDIUM', 'LOW']);
  });
});
