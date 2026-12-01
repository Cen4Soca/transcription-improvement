import { describe, it, expect } from 'vitest';
import {
  buildFfmpegArgs,
  buildFfprobeDurationArgs,
  parseDurationSeconds,
  parseSceneScores,
  buildCandidates,
  candidateFileName,
} from './frame-extraction.js';

const baseOptions = {
  input: 'https://example.com/video.mp4?X-Amz-Signature=abc',
  outputDir: '/tmp/cand',
  scoresPath: '/tmp/scores.txt',
  sceneThreshold: 0.004,
  minGapSeconds: 3,
  safetyIntervalSeconds: 60,
};

describe('buildFfmpegArgs', () => {
  it('builds the PoC-validated select expression from the settings', () => {
    const args = buildFfmpegArgs(baseOptions);
    const vf = args[args.indexOf('-vf') + 1];
    expect(vf).toContain(
      "select='isnan(prev_selected_t)+gte(t-prev_selected_t,60)+gt(scene,0.004)*gte(t-prev_selected_t,3)'"
    );
    expect(vf).toContain('metadata=print:key=lavfi.scene_score:file=/tmp/scores.txt');
  });

  it('passes the input as a single argument (no shell interpolation)', () => {
    const args = buildFfmpegArgs(baseOptions);
    expect(args[args.indexOf('-i') + 1]).toBe(baseOptions.input);
    expect(args).toContain('-an');
    expect(args[args.length - 1]).toBe('/tmp/cand/c_%05d.jpg');
  });

  it('adds a duration cap only when requested', () => {
    expect(buildFfmpegArgs(baseOptions)).not.toContain('-t');
    const capped = buildFfmpegArgs({ ...baseOptions, maxDurationSeconds: 600 });
    expect(capped[capped.indexOf('-t') + 1]).toBe('600');
  });

  it('rejects a scores path that could break out of the filtergraph', () => {
    expect(() => buildFfmpegArgs({ ...baseOptions, scoresPath: "/tmp/a'b" })).toThrow();
    expect(() => buildFfmpegArgs({ ...baseOptions, scoresPath: '/tmp/a,b' })).toThrow();
    expect(() => buildFfmpegArgs({ ...baseOptions, scoresPath: '/tmp/a b' })).toThrow();
  });

  it('rejects non-finite or negative numeric settings', () => {
    expect(() => buildFfmpegArgs({ ...baseOptions, sceneThreshold: Number.NaN })).toThrow();
    expect(() => buildFfmpegArgs({ ...baseOptions, minGapSeconds: -1 })).toThrow();
  });
});

describe('ffprobe helpers', () => {
  it('builds ffprobe arguments that print only the duration', () => {
    const args = buildFfprobeDurationArgs('https://example.com/v.mp4');
    expect(args).toContain('format=duration');
    expect(args[args.length - 1]).toBe('https://example.com/v.mp4');
  });

  it('parses a duration', () => {
    expect(parseDurationSeconds('3701.666667\n')).toBeCloseTo(3701.666667);
  });

  it('returns null for unusable output', () => {
    expect(parseDurationSeconds('')).toBeNull();
    expect(parseDurationSeconds('N/A')).toBeNull();
    expect(parseDurationSeconds('0')).toBeNull();
  });
});

describe('parseSceneScores', () => {
  // Real output captured from ffmpeg `metadata=print` on a synthetic test video.
  const sample = [
    'frame:0    pts:0       pts_time:0',
    'lavfi.scene_score=0.000000',
    'frame:1    pts:921600  pts_time:60',
    'lavfi.scene_score=0.000011',
    'frame:2    pts:1591296 pts_time:103.6',
    'lavfi.scene_score=0.046466',
    '',
  ].join('\n');

  it('parses time/score pairs in output order', () => {
    expect(parseSceneScores(sample)).toEqual([
      { timeSec: 0, score: 0 },
      { timeSec: 60, score: 0.000011 },
      { timeSec: 103.6, score: 0.046466 },
    ]);
  });

  it('ignores a score line without a preceding time line', () => {
    expect(parseSceneScores('lavfi.scene_score=0.5\n')).toEqual([]);
  });

  it('returns an empty list for empty input', () => {
    expect(parseSceneScores('')).toEqual([]);
  });
});

describe('buildCandidates', () => {
  it('uses 1-based file indices and flags frames at or below the threshold as safety frames', () => {
    const candidates = buildCandidates(
      [
        { timeSec: 0, score: 0 },
        { timeSec: 60, score: 0.000011 },
        { timeSec: 103.6, score: 0.046466 },
      ],
      0.004
    );
    expect(candidates.map((c) => c.index)).toEqual([1, 2, 3]);
    expect(candidates.map((c) => c.isSafety)).toEqual([true, true, false]);
  });
});

describe('candidateFileName', () => {
  it('matches the ffmpeg output pattern c_%05d.jpg', () => {
    expect(candidateFileName(1)).toBe('c_00001.jpg');
    expect(candidateFileName(123)).toBe('c_00123.jpg');
  });
});
