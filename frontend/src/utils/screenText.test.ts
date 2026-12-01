import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  activeLinesAt,
  extractionActionFor,
  isExtractionRunning,
  isVideoContentType,
  isVideoFileName,
} from './screenText';
import type { ScreenTextLine, ScreenTextStatus } from '../types/screen-text';

const line = (id: string, text: string, startSec: number, endSec: number): ScreenTextLine => ({
  id,
  text,
  startSec,
  endSec,
});

describe('isVideoFileName / isVideoContentType', () => {
  it('動画の拡張子を大文字小文字を問わず判定する', () => {
    expect(isVideoFileName('a.MP4')).toBe(true);
    expect(isVideoFileName('a.webm')).toBe(true);
    expect(isVideoFileName('a.mp3')).toBe(false);
    expect(isVideoFileName('noext')).toBe(false);
  });

  it('Content-Type が video/ で始まるものを動画とする', () => {
    expect(isVideoContentType('video/mp4')).toBe(true);
    expect(isVideoContentType('audio/mpeg')).toBe(false);
    expect(isVideoContentType(undefined)).toBe(false);
  });
});

describe('activeLinesAt', () => {
  const lines = [line('a', 'B text', 10, 20), line('b', 'A text', 10, 30), line('c', 'early', 0, 10)];

  it('開始 <= 位置 < 終了 の行だけを返す（終了時刻は含まない）', () => {
    expect(activeLinesAt(lines, 10).map((l) => l.id)).toEqual(['b', 'a']);
    expect(activeLinesAt(lines, 20).map((l) => l.id)).toEqual(['b']);
    expect(activeLinesAt(lines, 30)).toEqual([]);
  });

  it('同じ開始時刻はテキスト順に並べる', () => {
    expect(activeLinesAt(lines, 15).map((l) => l.text)).toEqual(['A text', 'B text']);
  });

  it('入力配列を変更しない', () => {
    const copy = [...lines];
    activeLinesAt(lines, 15);
    expect(lines).toEqual(copy);
  });

  it('Property: 返る行はすべて位置を含み、含む行は漏れなく返る', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            start: fc.integer({ min: 0, max: 100 }),
            len: fc.integer({ min: 1, max: 50 }),
          }),
          { maxLength: 20 }
        ),
        fc.integer({ min: 0, max: 150 }),
        (specs, time) => {
          const input = specs.map((s, i) => line(`l${i}`, `t${i}`, s.start, s.start + s.len));
          const result = activeLinesAt(input, time);
          const expected = input.filter((l) => l.startSec <= time && time < l.endSec);
          expect(result.map((l) => l.id).sort()).toEqual(expected.map((l) => l.id).sort());
        }
      ),
      { numRuns: 100 }
    );
  });
});

describe('extractionActionFor / isExtractionRunning', () => {
  const cases: Array<[ScreenTextStatus | undefined, string | null, boolean]> = [
    [undefined, 'extract', false],
    ['DISABLED', 'extract', false],
    ['FAILED', 'retry', false],
    ['COMPLETED', 'reextract', false],
    ['PENDING', null, true],
    ['IN_PROGRESS', null, true],
  ];
  it.each(cases)('%s → action=%s running=%s', (status, action, running) => {
    expect(extractionActionFor(status)).toBe(action);
    expect(isExtractionRunning(status)).toBe(running);
  });
});
