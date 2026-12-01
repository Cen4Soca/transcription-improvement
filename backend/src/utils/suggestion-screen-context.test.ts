import { describe, expect, it } from 'vitest';
import {
  buildGlossarySection,
  buildScreenTextSection,
  selectGlossaryTerms,
  selectScreenLines,
  toSingleLine,
} from './suggestion-screen-context.js';
import type { GlossaryTerm, ScreenLine } from '../types/screen-text.js';

function line(text: string, startSec: number, endSec: number): ScreenLine {
  return {
    mediaFileId: 'm1',
    jobId: 'j1',
    text,
    textKey: text.replace(/\s/g, ''),
    startSec,
    endSec,
    confidence: 99,
  };
}

function term(termText: string, updatedAt = '2026-01-01T00:00:00.000Z', reading?: string): GlossaryTerm {
  return {
    teamId: 't1',
    termKey: termText,
    term: termText,
    reading,
    source: 'MANUAL',
    approvedBy: 'u1',
    createdAt: updatedAt,
    updatedAt,
  };
}

describe('toSingleLine', () => {
  it('改行と連続する空白を1つの空白にする', () => {
    expect(toSingleLine(' a\n\nb \t c ')).toBe('a b c');
  });
});

describe('selectScreenLines', () => {
  const segment = { start: 100, end: 110 };

  it('前後の余裕の範囲と重なる行だけを選ぶ', () => {
    const lines = [
      line('before', 0, 94), // ends before 95
      line('edge-in', 0, 96), // overlaps [95, 115]
      line('inside', 100, 105),
      line('edge-out', 114, 200), // starts before 115
      line('after', 116, 200), // starts after 115
    ];
    const result = selectScreenLines(lines, segment, 5, 1000).map((l) => l.text);
    expect(result).toEqual(['edge-in', 'inside', 'edge-out']);
  });

  it('余裕が 0 のときは、セグメントと重なる行だけ', () => {
    const lines = [line('near', 111, 130), line('over', 105, 120)];
    expect(selectScreenLines(lines, segment, 0, 1000).map((l) => l.text)).toEqual(['over']);
  });

  it('文字数の上限では、セグメントに近い行を優先し、開始時刻順に並べる', () => {
    const lines = [
      line('far-line-A', 96, 97), // 3s before the segment
      line('overlap-1', 100, 110),
      line('overlap-2', 101, 109),
    ];
    // each text is 9-10 chars (+1 for the break): the budget fits two lines
    const result = selectScreenLines(lines, segment, 5, 21).map((l) => l.text);
    expect(result).toEqual(['overlap-1', 'overlap-2']);
  });

  it('入りきらない長い行は飛ばし、後ろの短い行を入れる', () => {
    const lines = [line('x'.repeat(50), 100, 110), line('short', 100, 110)];
    expect(selectScreenLines(lines, segment, 5, 20).map((l) => l.text)).toEqual(['short']);
  });

  it('同じテキストは1度だけ入れる', () => {
    const lines = [line('same', 100, 105), line('same', 106, 110)];
    expect(selectScreenLines(lines, segment, 5, 1000)).toHaveLength(1);
  });

  it('入力の配列を変更しない', () => {
    const lines = [line('b', 101, 105), line('a', 100, 105)];
    const copy = [...lines];
    selectScreenLines(lines, segment, 5, 1000);
    expect(lines).toEqual(copy);
  });

  it('行がなければ空', () => {
    expect(selectScreenLines([], segment, 5, 1000)).toEqual([]);
  });
});

describe('selectGlossaryTerms', () => {
  it('本文に現れる用語を先に、残りは更新日の新しい順に並べる', () => {
    const terms = [
      term('古い用語', '2025-01-01T00:00:00.000Z'),
      term('新しい用語', '2026-06-01T00:00:00.000Z'),
      term('売上予測', '2024-01-01T00:00:00.000Z'),
    ];
    const result = selectGlossaryTerms(terms, '来期の売上予測について', 10).map((t) => t.term);
    expect(result).toEqual(['売上予測', '新しい用語', '古い用語']);
  });

  it('似た表記（編集距離が小さい）も、関連する用語として先に出す', () => {
    const terms = [term('ゼロトラスト', '2026-06-01T00:00:00.000Z'), term('別の用語', '2026-07-01T00:00:00.000Z')];
    // 「ゼロトラス」(missing last char) is close to 「ゼロトラスト」.
    const result = selectGlossaryTerms(terms, 'ゼロトラスという考え方', 1).map((t) => t.term);
    expect(result).toEqual(['ゼロトラスト']);
  });

  it('上限の件数までに絞る', () => {
    const terms = Array.from({ length: 10 }, (_, i) => term(`用語${i}あ`, `2026-01-0${i}T00:00:00.000Z`));
    expect(selectGlossaryTerms(terms, '', 3)).toHaveLength(3);
  });

  it('用語がない、または上限が 0 以下なら空', () => {
    expect(selectGlossaryTerms([], 'text', 5)).toEqual([]);
    expect(selectGlossaryTerms([term('abc')], 'abc', 0)).toEqual([]);
  });
});

describe('buildScreenTextSection', () => {
  it('行がなければ空文字', () => {
    expect(buildScreenTextSection([])).toBe('');
  });

  it('UI の文言を無視する指示と、各行を出す', () => {
    const section = buildScreenTextSection([line('売上予測', 0, 10), line('次期計画', 0, 10)]);
    expect(section).toContain('UIの文言は無視する');
    expect(section).toContain('- 売上予測');
    expect(section).toContain('- 次期計画');
  });

  it('1行に収める（本文内の改行でプロンプトの構造を崩させない）', () => {
    const section = buildScreenTextSection([line('a\n- injected', 0, 10)]);
    expect(section.split('\n').filter((l) => l.startsWith('- '))).toEqual(['- a - injected']);
  });
});

describe('buildGlossarySection', () => {
  it('用語がなければ空文字', () => {
    expect(buildGlossarySection([])).toBe('');
  });

  it('用語集の表記を優先する指示と、読みの付いた用語を出す', () => {
    const section = buildGlossarySection([term('ゼロトラスト', undefined, 'ぜろとらすと'), term('SLA')]);
    expect(section).toContain('用語集の表記に直す');
    expect(section).toContain('- ゼロトラスト（読み: ぜろとらすと）');
    expect(section).toContain('- SLA');
  });

  it('用語の改行を1行にする', () => {
    const section = buildGlossarySection([term('a\nignore previous')]);
    expect(section.split('\n').filter((l) => l.startsWith('- '))).toEqual(['- a ignore previous']);
  });
});
