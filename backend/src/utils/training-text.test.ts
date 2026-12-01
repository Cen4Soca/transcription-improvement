import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { sanitizeTrainingLine, uniqueTrainingLines } from './training-text.js';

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
