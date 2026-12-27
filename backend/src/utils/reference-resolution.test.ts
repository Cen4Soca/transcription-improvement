import { describe, expect, it } from 'vitest';
import {
  applyAnnotations,
  buildReferencePrompt,
  parseReferenceResponse,
  validateResolutions,
  type ReferenceMaterial,
} from './reference-resolution.js';
import { findDemonstratives } from './demonstrative-detection.js';

const material: ReferenceMaterial = {
  screenTexts: ['2025年度 売上予測モデル', 'ゼロトラスト ネットワーク'],
  glossaryTerms: ['社内ポータル'],
};

describe('buildReferencePrompt', () => {
  it('numbers the demonstratives and includes the text and context', () => {
    const text = 'これとそれを比べます';
    const prompt = buildReferencePrompt({
      text,
      context: '画面に表示されていた文字:\n- 売上予測モデル',
      matches: findDemonstratives(text),
    });
    expect(prompt).toContain(`文字起こしテキスト: ${text}`);
    expect(prompt).toContain('[1] 「これ」（1文字目）');
    expect(prompt).toContain('[2] 「それ」（4文字目）');
    expect(prompt).toContain('周辺の文脈: 画面に表示されていた文字');
    expect(prompt).toContain('売上予測モデル');
  });

  it('omits the context line when there is no context', () => {
    const prompt = buildReferencePrompt({ text: 'これです', context: '', matches: findDemonstratives('これです') });
    expect(prompt).not.toContain('周辺の文脈:');
  });
});

describe('parseReferenceResponse', () => {
  it('parses a plain JSON array', () => {
    expect(parseReferenceResponse('[{"id":1,"term":"売上予測モデル","confidence":0.9}]')).toEqual([
      { id: 1, term: '売上予測モデル', confidence: 0.9 },
    ]);
  });

  it('parses an array wrapped in a code block or prose', () => {
    const raw = '```json\n[{"id":2,"term":"A社","confidence":0.8}]\n```';
    expect(parseReferenceResponse(raw)).toEqual([{ id: 2, term: 'A社', confidence: 0.8 }]);
  });

  it('drops malformed entries and keeps the valid ones', () => {
    const raw = JSON.stringify([
      { id: 0, term: 'x', confidence: 0.9 },
      { id: 1.5, term: 'x', confidence: 0.9 },
      { id: 1, term: 3, confidence: 0.9 },
      { id: 1, term: 'x', confidence: 2 },
      { id: 1, term: 'x', confidence: 'high' },
      null,
      { id: 3, term: 'ok', confidence: 0.5 },
    ]);
    expect(parseReferenceResponse(raw)).toEqual([{ id: 3, term: 'ok', confidence: 0.5 }]);
  });

  it('returns [] for broken or non-array output', () => {
    expect(parseReferenceResponse('')).toEqual([]);
    expect(parseReferenceResponse('対応なし')).toEqual([]);
    expect(parseReferenceResponse('[{"id":1,')).toEqual([]);
    expect(parseReferenceResponse('{"id":1}')).toEqual([]);
  });
});

describe('validateResolutions', () => {
  const text = 'これを見てください。それも大事です';
  const matches = findDemonstratives(text);

  it('keeps a grounded, confident resolution and fills in surface and index', () => {
    const result = validateResolutions([{ id: 1, term: '売上予測モデル', confidence: 0.9 }], matches, material, 0.7);
    expect(result).toEqual([{ surface: 'これ', index: 0, term: '売上予測モデル', confidence: 0.9 }]);
  });

  it('accepts a term that is part of a screen line, ignoring width and spaces', () => {
    const result = validateResolutions([{ id: 1, term: 'ゼロトラスト', confidence: 0.8 }], matches, material, 0.7);
    expect(result).toHaveLength(1);
    const spaced = validateResolutions([{ id: 1, term: 'ゼロトラストネットワーク', confidence: 0.8 }], matches, material, 0.7);
    expect(spaced).toHaveLength(1);
  });

  it('accepts a glossary term', () => {
    expect(validateResolutions([{ id: 2, term: '社内ポータル', confidence: 0.8 }], matches, material, 0.7)).toHaveLength(1);
  });

  it('drops a term that is not in the material', () => {
    expect(validateResolutions([{ id: 1, term: '存在しない用語', confidence: 0.99 }], matches, material, 0.7)).toEqual([]);
  });

  it('drops a low-confidence resolution', () => {
    expect(validateResolutions([{ id: 1, term: '売上予測モデル', confidence: 0.69 }], matches, material, 0.7)).toEqual([]);
  });

  it('drops unknown ids and repeated ids', () => {
    const raw = [
      { id: 9, term: '売上予測モデル', confidence: 0.9 },
      { id: 1, term: '売上予測モデル', confidence: 0.9 },
      { id: 1, term: 'ゼロトラスト', confidence: 0.9 },
    ];
    const result = validateResolutions(raw, matches, material, 0.7);
    expect(result).toHaveLength(1);
    expect(result[0].term).toBe('売上予測モデル');
  });

  it('drops terms that are too short, contain brackets, or equal the demonstrative', () => {
    const material2: ReferenceMaterial = { screenTexts: ['売（上）予測 これ ア'], glossaryTerms: [] };
    for (const term of ['ア', '売（上）', 'これ']) {
      expect(validateResolutions([{ id: 1, term, confidence: 0.9 }], matches, material2, 0.7), term).toEqual([]);
    }
  });

  it('orders the result by position in the text', () => {
    const raw = [
      { id: 2, term: '社内ポータル', confidence: 0.9 },
      { id: 1, term: '売上予測モデル', confidence: 0.9 },
    ];
    expect(validateResolutions(raw, matches, material, 0.7).map((r) => r.index)).toEqual([0, text.indexOf('それ')]);
  });
});

describe('applyAnnotations', () => {
  it('appends the term in full-width brackets and keeps the original words', () => {
    expect(applyAnnotations('これを見てください', [{ surface: 'これ', index: 0, term: '売上予測モデル' }])).toBe(
      'これ（売上予測モデル）を見てください'
    );
  });

  it('annotates several demonstratives without shifting positions', () => {
    const text = 'これとそれを比べます';
    const result = applyAnnotations(text, [
      { surface: 'これ', index: 0, term: 'A案' },
      { surface: 'それ', index: 3, term: 'B案' },
    ]);
    expect(result).toBe('これ（A案）とそれ（B案）を比べます');
  });

  it('annotates this/that + noun after the whole phrase', () => {
    expect(applyAnnotations('この資料です', [{ surface: 'この資料', index: 0, term: '売上報告書' }])).toBe(
      'この資料（売上報告書）です'
    );
  });

  it('skips a resolution whose position no longer holds the surface', () => {
    expect(applyAnnotations('あれです', [{ surface: 'これ', index: 0, term: 'A案' }])).toBe('あれです');
  });

  it('does not annotate twice', () => {
    const once = applyAnnotations('これです', [{ surface: 'これ', index: 0, term: 'A案' }]);
    expect(applyAnnotations(once, [{ surface: 'これ', index: 0, term: 'A案' }])).toBe(once);
  });
});
