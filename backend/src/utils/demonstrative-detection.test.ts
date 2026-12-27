import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { findDemonstratives } from './demonstrative-detection.js';

const surfaces = (text: string) => findDemonstratives(text).map((m) => m.surface);

describe('findDemonstratives', () => {
  it('detects standalone demonstratives', () => {
    expect(surfaces('これを見てください')).toEqual(['これ']);
    expect(surfaces('それは重要です')).toEqual(['それ']);
    expect(surfaces('あれについて説明します')).toEqual(['あれ']);
    expect(surfaces('ここに書いてあります')).toEqual(['ここ']);
    expect(surfaces('そこが問題です')).toEqual(['そこ']);
    expect(surfaces('あそこにあります')).toEqual(['あそこ']);
    expect(surfaces('こちらをご覧ください')).toEqual(['こちら']);
  });

  it('prefers あそこ over そこ', () => {
    expect(findDemonstratives('あそこ')).toEqual([{ surface: 'あそこ', index: 0 }]);
  });

  it('detects この/その/あの followed by a noun', () => {
    expect(surfaces('この資料を共有します')).toEqual(['この資料']);
    expect(surfaces('そのデータを確認')).toEqual(['そのデータ']);
    expect(surfaces('あの会議の件')).toEqual(['あの会議']);
  });

  it('reports the offset of each match, in order', () => {
    expect(findDemonstratives('これとそれ')).toEqual([
      { surface: 'これ', index: 0 },
      { surface: 'それ', index: 3 },
    ]);
  });

  it('does not detect expressions that only start like a demonstrative', () => {
    for (const text of [
      'これから始めます',
      'これまでの経緯',
      'これらの項目',
      'それぞれの担当',
      'それから次へ',
      'それではお願いします',
      'あれこれ試した',
      'あればお知らせください',
      'そこそこの結果',
      'その他の意見',
      'その後の対応',
      'この間の件',
    ]) {
      expect(findDemonstratives(text), text).toEqual([]);
    }
  });

  it('keeps それ in "それです" but not the conjunction それで', () => {
    expect(surfaces('それです')).toEqual(['それ']);
    expect(surfaces('それで決まりました')).toEqual([]);
  });

  it('does not detect adnominal or adverbial forms', () => {
    expect(findDemonstratives('こんな問題はそうそうない')).toEqual([]);
    expect(findDemonstratives('このように進めます')).toEqual([]);
  });

  it('skips a demonstrative that is already followed by a bracket', () => {
    expect(findDemonstratives('これ（売上予測モデル）を見てください')).toEqual([]);
    expect(surfaces('これ（売上予測モデル）とそれ')).toEqual(['それ']);
  });

  it('returns nothing for empty text', () => {
    expect(findDemonstratives('')).toEqual([]);
  });
});

describe('Feature: demonstrative-resolution, Property 1: 検出結果は原文に対して整合している', () => {
  /**
   * **Validates: Requirements R3.1, R3.4**
   * Every match is a substring of the text at its index, and matches are ordered and do not overlap.
   */
  it('surface is a substring at index; indexes ascend without overlap', () => {
    const fragment = fc.constantFrom(
      'これ', 'それ', 'あれ', 'ここ', 'そこ', 'あそこ', 'この資料', 'その件', 'これから', 'それぞれ',
      'です', 'を', 'は', '見て', '（', '）', 'abc', '、', '売上', 'データ'
    );
    fc.assert(
      fc.property(fc.array(fragment, { maxLength: 12 }), (parts) => {
        const text = parts.join('');
        const matches = findDemonstratives(text);
        let previousEnd = 0;
        for (const match of matches) {
          expect(text.startsWith(match.surface, match.index)).toBe(true);
          expect(match.index).toBeGreaterThanOrEqual(previousEnd);
          previousEnd = match.index + match.surface.length;
        }
      }),
      { numRuns: 100 }
    );
  });

  it('never throws on arbitrary text', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary' }), (text) => {
        expect(() => findDemonstratives(text)).not.toThrow();
      }),
      { numRuns: 100 }
    );
  });
});
