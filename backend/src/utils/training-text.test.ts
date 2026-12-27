import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { sanitizeTrainingLine, stripReferenceAnnotations, uniqueTrainingLines } from './training-text.js';
import { findDemonstratives } from './demonstrative-detection.js';
import { applyAnnotations } from './reference-resolution.js';

describe('stripReferenceAnnotations', () => {
  it('指示語の直後の全角括弧を取り除く', () => {
    expect(stripReferenceAnnotations('これ（売上予測モデル）を共有します')).toBe('これを共有します');
    expect(stripReferenceAnnotations('この資料（売上報告書）です')).toBe('この資料です');
    expect(stripReferenceAnnotations('そこ（本社ビル）に集まる')).toBe('そこに集まる');
  });

  it('1文に複数あっても、すべて取り除く', () => {
    expect(stripReferenceAnnotations('これ（A案）とそれ（B案）を比べます')).toBe('これとそれを比べます');
  });

  it('指示語に付いていない括弧は残す', () => {
    expect(stripReferenceAnnotations('売上（税込）を確認')).toBe('売上（税込）を確認');
    expect(stripReferenceAnnotations('これです（笑）')).toBe('これです（笑）');
  });

  it('半角括弧や、括弧が閉じていないものは変えない', () => {
    expect(stripReferenceAnnotations('これ(A案)です')).toBe('これ(A案)です');
    expect(stripReferenceAnnotations('これ（A案です')).toBe('これ（A案です');
  });

  it('括弧のない文はそのまま', () => {
    expect(stripReferenceAnnotations('これを見てください')).toBe('これを見てください');
  });

  it('Property: 補完を付けてから除去すると元の文に戻る', () => {
    const fragment = fc.constantFrom('これ', 'それ', 'あれ', 'ここ', 'そこ', 'この資料', 'です', 'を', '見て', '売上', 'データ');
    const termArb = fc
      .array(fc.constantFrom('売', '上', '予', '測', 'モ', 'デ', 'ル', 'A', 'B', '案'), { minLength: 2, maxLength: 8 })
      .map((chars) => chars.join(''));
    fc.assert(
      fc.property(fc.array(fragment, { minLength: 1, maxLength: 10 }), termArb, (parts, term) => {
        const text = parts.join('');
        const resolutions = findDemonstratives(text).map((m) => ({ surface: m.surface, index: m.index, term }));
        const annotated = applyAnnotations(text, resolutions);
        expect(stripReferenceAnnotations(annotated)).toBe(text);
      }),
      { numRuns: 100 }
    );
  });

  it('Property: 冪等であり、括弧を含まない文は変えない', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 60 }), (text) => {
        const once = stripReferenceAnnotations(text);
        expect(stripReferenceAnnotations(once)).toBe(once);
        if (!text.includes('（')) expect(once).toBe(text);
      }),
      { numRuns: 100 }
    );
  });
});

describe('sanitizeTrainingLine', () => {
  it('改行・タブなどの制御文字と連続する空白を、1つの空白にする', () => {
    expect(sanitizeTrainingLine(' 売上\t予測\r\n報告 ')).toBe('売上 予測 報告');
  });

  it('HTML のタグらしい断片を取り除く', () => {
    expect(sanitizeTrainingLine('<b>重要</b> な <a href="x">リンク</a>')).toBe('重要 な リンク');
  });

  it('タグでない「<」「>」は残す（数式や比較など）', () => {
    expect(sanitizeTrainingLine('売上 > 100 かつ 3 < 5')).toBe('売上 > 100 かつ 3 < 5');
  });

  it('使える文字が残らなければ空文字', () => {
    expect(sanitizeTrainingLine(' \u0000\u0007 <br> ')).toBe('');
  });
});

describe('uniqueTrainingLines', () => {
  it('同じ行は1回だけにし、最初に現れた順を保つ', () => {
    expect(uniqueTrainingLines(['A社', 'B社', 'A社'])).toEqual(['A社', 'B社']);
  });

  it('全角・半角や空白の違いだけの行も、同じ行として扱う', () => {
    expect(uniqueTrainingLines(['ＳＬＡ 管理', 'SLA管理'])).toEqual(['ＳＬＡ 管理']);
  });

  it('空になる行は除く', () => {
    expect(uniqueTrainingLines(['', '  ', '<br>', '有効'])).toEqual(['有効']);
  });

  it('Property: 出力に重複がなく、各行は清浄で、入力に現れた行の部分集合', () => {
    fc.assert(
      fc.property(fc.array(fc.string({ maxLength: 30 }), { maxLength: 30 }), (lines) => {
        const result = uniqueTrainingLines(lines);
        const keys = result.map((line) => line.normalize('NFKC').replace(/\s/g, ''));
        expect(new Set(keys).size).toBe(result.length);
        const cleaned = new Set(lines.map(sanitizeTrainingLine));
        for (const line of result) {
          expect(line).not.toMatch(/[\n\r\t]/);
          expect(line).toBe(line.trim());
          expect(cleaned.has(line)).toBe(true);
        }
      }),
      { numRuns: 100 }
    );
  });
});
