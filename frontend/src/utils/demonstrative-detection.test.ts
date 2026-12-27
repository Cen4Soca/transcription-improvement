import { describe, expect, it } from 'vitest';
import { findDemonstratives } from './demonstrative-detection';

const surfaces = (text: string) => findDemonstratives(text).map((m) => m.surface);

/**
 * バックエンド（backend/src/utils/demonstrative-detection.test.ts）と同じサンプル。
 * 定義がずれていないことを確認する。
 */
describe('findDemonstratives（バックエンドと同じ定義）', () => {
  it('名詞的な指示語を検出する', () => {
    expect(surfaces('これを見てください')).toEqual(['これ']);
    expect(surfaces('それは重要です')).toEqual(['それ']);
    expect(surfaces('あれについて説明します')).toEqual(['あれ']);
    expect(surfaces('ここに書いてあります')).toEqual(['ここ']);
    expect(surfaces('そこが問題です')).toEqual(['そこ']);
    expect(surfaces('あそこにあります')).toEqual(['あそこ']);
    expect(surfaces('こちらをご覧ください')).toEqual(['こちら']);
  });

  it('あそこを、そこより先に一致させる', () => {
    expect(findDemonstratives('あそこ')).toEqual([{ surface: 'あそこ', index: 0 }]);
  });

  it('この/その/あの + 名詞を検出する', () => {
    expect(surfaces('この資料を共有します')).toEqual(['この資料']);
    expect(surfaces('そのデータを確認')).toEqual(['そのデータ']);
    expect(surfaces('あの会議の件')).toEqual(['あの会議']);
  });

  it('出現順に、開始位置つきで返す', () => {
    expect(findDemonstratives('これとそれ')).toEqual([
      { surface: 'これ', index: 0 },
      { surface: 'それ', index: 3 },
    ]);
  });

  it('指示語で始まるだけの表現は検出しない', () => {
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

  it('「それです」の それ は検出し、接続詞の それで は検出しない', () => {
    expect(surfaces('それです')).toEqual(['それ']);
    expect(surfaces('それで決まりました')).toEqual([]);
  });

  it('連体詞・副詞は検出しない', () => {
    expect(findDemonstratives('こんな問題はそうそうない')).toEqual([]);
    expect(findDemonstratives('このように進めます')).toEqual([]);
  });

  it('すでに括弧が続いている指示語は除く', () => {
    expect(findDemonstratives('これ（売上予測モデル）を見てください')).toEqual([]);
    expect(surfaces('これ（売上予測モデル）とそれ')).toEqual(['それ']);
  });

  it('空文字では何も返さない', () => {
    expect(findDemonstratives('')).toEqual([]);
  });
});
