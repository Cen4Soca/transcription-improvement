import { describe, it, expect } from 'vitest';
import {
  aggregateScreenLines,
  filterLines,
  isNameTileFrame,
  isTimestampLine,
  normalizeLineText,
  type AggregateOptions,
  type OcrFrame,
  type OcrLine,
} from './screen-line-aggregation.js';

const options: AggregateOptions = {
  minConfidence: 80,
  minChars: 3,
  nameTileMaxAreaRatio: 0.015,
  mergeGapSeconds: 90,
  chromeWindowSeconds: 120,
  chromeCoverage: 0.7,
  chromeMinWindows: 10,
  chromeMinActiveWindows: 5,
  maxLines: 5000,
};

/** A normal content line: wide, left-aligned (never looks like a name tile). */
function line(text: string, confidence = 95, top = 0.3): OcrLine {
  return { text, confidence, bbox: { left: 0.1, top, width: 0.5, height: 0.05 } };
}

/** A participant name tile line: small and centered. */
function tileLine(text: string): OcrLine {
  return { text, confidence: 99, bbox: { left: 0.45, top: 0.48, width: 0.1, height: 0.04 } };
}

function frame(timeSec: number, ...lines: OcrLine[]): OcrFrame {
  return { timeSec, lines };
}

describe('normalizeLineText / isTimestampLine', () => {
  it('removes ASCII and full-width whitespace', () => {
    expect(normalizeLineText(' 全社 分析　環境 ')).toBe('全社分析環境');
  });

  it('detects burned-in recording timestamps', () => {
    expect(isTimestampLine('2026-11-25 10:34:42')).toBe(true);
    expect(isTimestampLine('2026/11/25 10:34:42')).toBe(true);
    expect(isTimestampLine('会議は 2026年11月25日')).toBe(false);
  });
});

describe('filterLines', () => {
  it('drops low-confidence, short and timestamp lines', () => {
    const kept = filterLines(
      [
        line('十分に長い行', 95),
        line('低信頼度の行', 79.9),
        line('ab', 99),
        line('2026-11-25 10:34:42', 99),
      ],
      { minConfidence: 80, minChars: 3 }
    );
    expect(kept.map((l) => l.text)).toEqual(['十分に長い行']);
  });

  it('counts characters after removing whitespace', () => {
    const kept = filterLines([line('a b', 99), line('a b c', 99)], { minConfidence: 80, minChars: 3 });
    expect(kept.map((l) => l.text)).toEqual(['a b c']);
  });
});

describe('isNameTileFrame', () => {
  const opt = { nameTileMaxAreaRatio: 0.015 };

  it('detects a single small centered line', () => {
    expect(isNameTileFrame([tileLine('山田 太郎')], opt)).toBe(true);
  });

  it('detects two small centered lines', () => {
    expect(isNameTileFrame([tileLine('山田 太郎'), tileLine('Taro')], opt)).toBe(true);
  });

  it('is false for no lines and for three or more lines', () => {
    expect(isNameTileFrame([], opt)).toBe(false);
    expect(isNameTileFrame([tileLine('a1'), tileLine('b2'), tileLine('c3')], opt)).toBe(false);
  });

  it('is false when the text area reaches the threshold (a title slide)', () => {
    const big: OcrLine = { text: 'タイトル', confidence: 99, bbox: { left: 0.25, top: 0.45, width: 0.5, height: 0.1 } };
    expect(isNameTileFrame([big], opt)).toBe(false);
  });

  it('is false when the line is not near the center', () => {
    const offCenter: OcrLine = { text: '山田', confidence: 99, bbox: { left: 0.05, top: 0.9, width: 0.1, height: 0.04 } };
    expect(isNameTileFrame([offCenter], opt)).toBe(false);
  });
});

describe('aggregateScreenLines', () => {
  it('returns nothing for no frames', () => {
    expect(aggregateScreenLines([], 100, options)).toEqual([]);
  });

  it('ends an interval at the first frame where the line is no longer observed', () => {
    const result = aggregateScreenLines(
      [frame(0, line('スライドA')), frame(30, line('スライドA')), frame(60, line('スライドB'))],
      120,
      options
    );
    const a = result.find((r) => r.textKey === 'スライドA')!;
    const b = result.find((r) => r.textKey === 'スライドB')!;
    expect(a.startSec).toBe(0);
    expect(a.endSec).toBe(60);
    expect(b.startSec).toBe(60);
    expect(b.endSec).toBe(120); // still visible at the end of the video
  });

  it('gives a single observation an end at the next extracted frame', () => {
    const result = aggregateScreenLines(
      [frame(10, line('一瞬だけ表示')), frame(25, line('別の行です'))],
      100,
      options
    );
    const once = result.find((r) => r.textKey === '一瞬だけ表示')!;
    expect(once.startSec).toBe(10);
    expect(once.endSec).toBe(25);
  });

  it('merges a line that flickers out of one frame but returns within the merge gap', () => {
    const result = aggregateScreenLines(
      [frame(0, line('ちらつく行')), frame(30, line('別の行です')), frame(60, line('ちらつく行'))],
      200,
      options
    );
    const flicker = result.filter((r) => r.textKey === 'ちらつく行');
    expect(flicker).toHaveLength(1);
    expect(flicker[0].startSec).toBe(0);
    expect(flicker[0].endSec).toBe(200);
  });

  it('starts a new interval when the line returns after the merge gap', () => {
    const result = aggregateScreenLines(
      [frame(0, line('戻ってくる行')), frame(50, line('別の行です')), frame(200, line('戻ってくる行'))],
      300,
      options
    );
    const back = result.filter((r) => r.textKey === '戻ってくる行');
    expect(back).toHaveLength(2);
    expect(back[0]).toMatchObject({ startSec: 0, endSec: 50 });
    expect(back[1]).toMatchObject({ startSec: 200, endSec: 300 });
  });

  it('treats a name tile frame as an observation that ends earlier intervals', () => {
    const result = aggregateScreenLines(
      [frame(0, line('共有中の行です')), frame(60, tileLine('山田 太郎')), frame(300, line('共有中の行です'))],
      400,
      options
    );
    const shared = result.filter((r) => r.textKey === '共有中の行です');
    expect(shared).toHaveLength(2);
    expect(shared[0]).toMatchObject({ startSec: 0, endSec: 60 });
    expect(result.some((r) => r.textKey === '山田太郎')).toBe(false);
  });

  it('keeps the most confident reading as the text and confidence', () => {
    const result = aggregateScreenLines(
      [frame(0, line('Amazon Transcribe', 85)), frame(30, line('Amazon Transcribe', 99))],
      60,
      options
    );
    expect(result).toHaveLength(1);
    expect(result[0].confidence).toBe(99);
  });

  it('collapses duplicate lines inside one frame', () => {
    const result = aggregateScreenLines([frame(0, line('同じ行です'), line('同じ行です', 90))], 60, options);
    expect(result).toHaveLength(1);
  });

  it('merges frames that share the same timestamp', () => {
    const result = aggregateScreenLines(
      [frame(10, line('行その一です')), frame(10, line('行その二です'))],
      60,
      options
    );
    expect(result.map((r) => r.textKey).sort()).toEqual(['行その一です', '行その二です']);
    expect(result.every((r) => r.endSec > r.startSec)).toBe(true);
  });

  it('always yields a positive interval even when the duration is shorter than the start', () => {
    const result = aggregateScreenLines([frame(50, line('終端近くの行'))], 10, options);
    expect(result[0].endSec).toBeGreaterThan(result[0].startSec);
  });

  describe('UI chrome rule', () => {
    // 24 minutes, one frame every 2 minutes -> 12 windows with frames.
    const longFrames = Array.from({ length: 12 }, (_, i) =>
      frame(i * 120, line('ホーム挿入デザイン'), line(`スライド${i}の内容`))
    );

    it('drops lines present in nearly every window of a long video', () => {
      const result = aggregateScreenLines(longFrames, 1440, options);
      expect(result.some((r) => r.textKey === 'ホーム挿入デザイン')).toBe(false);
      expect(result.filter((r) => r.textKey.startsWith('スライド'))).toHaveLength(12);
    });

    it('does not apply the rule to videos with too few windows', () => {
      const shortFrames = longFrames.slice(0, 5);
      const result = aggregateScreenLines(shortFrames, 600, options);
      expect(result.some((r) => r.textKey === 'ホーム挿入デザイン')).toBe(true);
    });

    it('judges coverage over the windows that have text, so a long preamble does not hide the menus', () => {
      // 24 minutes: the first 12 minutes show no text at all (no shared screen),
      // then 6 windows share a screen whose menu bar is always visible.
      const preamble = Array.from({ length: 6 }, (_, i) => frame(i * 120));
      const shared = Array.from({ length: 6 }, (_, i) =>
        frame(720 + i * 120, line('ホーム挿入デザイン'), line(`スライド${i}の内容`))
      );
      const result = aggregateScreenLines([...preamble, ...shared], 1440, options);
      expect(result.some((r) => r.textKey === 'ホーム挿入デザイン')).toBe(false);
      expect(result.filter((r) => r.textKey.startsWith('スライド'))).toHaveLength(6);
    });
    it('skips the rule when text was seen in too few windows, even in a long video', () => {
      const preamble = Array.from({ length: 8 }, (_, i) => frame(i * 120));
      const shared = Array.from({ length: 4 }, (_, i) =>
        frame(960 + i * 120, line('ホーム挿入デザイン'), line(`スライド${i}の内容`))
      );
      const result = aggregateScreenLines([...preamble, ...shared], 1440, options);
      // 12 windows with frames, but only 4 with text (< chromeMinActiveWindows = 5)
      expect(result.some((r) => r.textKey === 'ホーム挿入デザイン')).toBe(true);
    });
    it('does not drop a line that is gone for much of the shared part (another application)', () => {
      // Menu bar of application A only in the first 3 of 8 shared windows (3/8 < 0.7).
      const shared = Array.from({ length: 8 }, (_, i) =>
        frame(i * 120, line(`スライド${i}の内容`), ...(i < 3 ? [line('アプリAのメニュー')] : []))
      );
      const frames = [...shared, ...Array.from({ length: 4 }, (_, i) => frame(960 + i * 120))];
      const result = aggregateScreenLines(frames, 1440, options);
      expect(result.some((r) => r.textKey === 'アプリAのメニュー')).toBe(true);
    });
    it('keeps a line that appears in less than the coverage threshold', () => {
      const frames = Array.from({ length: 12 }, (_, i) =>
        frame(i * 120, line(`スライド${i}の内容`), ...(i < 6 ? [line('前半だけの行です')] : []))
      );
      const result = aggregateScreenLines(frames, 1440, options);
      expect(result.some((r) => r.textKey === '前半だけの行です')).toBe(true);
    });
  });

  describe('line cap', () => {
    it('keeps the highest confidence lines instead of the earliest', () => {
      const frames = [
        frame(0, line('早い行です', 82)),
        frame(10, line('中間の行です', 90)),
        frame(20, line('最後の行です', 99)),
      ];
      const result = aggregateScreenLines(frames, 100, { ...options, maxLines: 2 });
      expect(result.map((r) => r.textKey)).toEqual(['中間の行です', '最後の行です']);
    });

    it('prefers longer visible lines when confidence is equal', () => {
      const frames = [
        frame(0, line('短い行です', 95)),
        frame(5, line('長い行です', 95)),
        frame(50, line('次の行です', 95)),
      ];
      const result = aggregateScreenLines(frames, 60, { ...options, maxLines: 2 });
      // 長い行です is visible 5..50 (45s) and 次の行です 50..60 (10s); 短い行です 0..5 (5s)
      expect(result.map((r) => r.textKey)).toEqual(['長い行です', '次の行です']);
    });
  });
});
