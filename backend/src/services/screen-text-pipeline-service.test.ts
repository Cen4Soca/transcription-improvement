import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import type { S3Client } from '@aws-sdk/client-s3';
import type { TextractClient } from '@aws-sdk/client-textract';

vi.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: vi.fn().mockResolvedValue('https://example.com/video.mp4?signed=1'),
}));
vi.mock('../repositories/media-file-repository.js', () => ({
  getById: vi.fn(),
  publishScreenTextGeneration: vi.fn(),
  failScreenTextJob: vi.fn(),
}));
vi.mock('../repositories/screen-text-repository.js', () => ({
  putScreenLines: vi.fn(),
  listScreenLines: vi.fn(),
  putScreenTermSources: vi.fn(),
  deleteScreenTextGeneration: vi.fn(),
  deleteScreenTextGenerations: vi.fn(),
}));
vi.mock('../repositories/screen-term-repository.js', () => ({
  deleteScreenTerms: vi.fn(),
}));

import * as mediaFileRepository from '../repositories/media-file-repository.js';
import * as screenTextRepository from '../repositories/screen-text-repository.js';
import * as screenTermRepository from '../repositories/screen-term-repository.js';
import {
  STALE_RUN,
  ScreenTextPipelineError,
  aggregate,
  buildTermPrompt,
  chunkScreenText,
  cleanTerm,
  deleteMediaScreenTextObjects,
  extractFrames,
  extractTerms,
  finalize,
  frameKey,
  jobPrefix,
  ocrFrame,
  ocrKey,
  parseTermList,
  parseTermEntries,
  setPipelineClients,
  setProcessRunner,
  type ProcessRunner,
  type TermExtractionProvider,
} from './screen-text-pipeline-service.js';

const s3Send = vi.fn();
const textractSend = vi.fn();

const getMedia = vi.mocked(mediaFileRepository.getById);
const publish = vi.mocked(mediaFileRepository.publishScreenTextGeneration);
const failJob = vi.mocked(mediaFileRepository.failScreenTextJob);
const putLines = vi.mocked(screenTextRepository.putScreenLines);
const listLines = vi.mocked(screenTextRepository.listScreenLines);
const putTermSources = vi.mocked(screenTextRepository.putScreenTermSources);

beforeEach(() => {
  vi.clearAllMocks();
  s3Send.mockReset();
  textractSend.mockReset();
  s3Send.mockResolvedValue({});
  setPipelineClients({
    s3: { send: s3Send } as unknown as S3Client,
    textract: { send: textractSend } as unknown as TextractClient,
  });
  process.env.DATA_BUCKET_NAME = 'data-bucket';
  getMedia.mockResolvedValue({ mediaFileId: 'media-1', screenTextJobId: 'job-1' } as never);
});

afterEach(() => {
  setProcessRunner(undefined);
});

describe('S3 layout', () => {
  it('keeps frames and OCR output under one prefix per run (so one lifecycle rule covers all)', () => {
    expect(jobPrefix('m', 'j')).toBe('screen-text/m/j/');
    expect(frameKey('m', 'j', 7)).toBe('screen-text/m/j/frames/00007.jpg');
    expect(ocrKey('m', 'j', 7)).toBe('screen-text/m/j/ocr/00007.json');
    expect(frameKey('m', 'j', 7).startsWith(jobPrefix('m', 'j'))).toBe(true);
  });
});

describe('term helpers', () => {
  it('parses the first JSON array of strings, tolerating code fences and prose', () => {
    expect(parseTermList('["A社","B製品"]')).toEqual(['A社', 'B製品']);
    expect(parseTermList('```json\n["A社", 3, "B製品"]\n```')).toEqual(['A社', 'B製品']);
    expect(parseTermList('結果: ["A社"] 以上です')).toEqual(['A社']);
  });

  it('parses terms with a familiarity score and a reason, and accepts plain strings too', () => {
    const output =
      '```json\n[{"term":"AWS","familiarity":5,"reason":"世界的に有名"},{"term":"GNKK","familiarity":"1"},"B製品",{"term":"X","familiarity":9,"reason":"  "}]\n```';
    expect(parseTermEntries(output)).toEqual([
      { term: 'AWS', familiarity: 5, reason: '世界的に有名' },
      { term: 'GNKK', familiarity: 1 },
      { term: 'B製品' },
      { term: 'X', familiarity: undefined },
    ]);
    expect(parseTermList(output)).toEqual(['AWS', 'GNKK', 'B製品', 'X']);
  });
  it('skips elements that are neither a string nor an object with a term', () => {
    expect(parseTermEntries('[3, null, {"name":"x"}, {"term":7}, {"term":"A社"}]')).toEqual([
      { term: 'A社', familiarity: undefined },
    ]);
  });
  it('truncates a long reason', () => {
    const [entry] = parseTermEntries(`[{"term":"A","familiarity":3,"reason":"${'あ'.repeat(300)}"}]`);
    expect(Array.from(entry.reason ?? '').length).toBe(100);
  });
  it('asks for the 1-5 rubric and the JSON object format, and to leave identifiers out', () => {
    const prompt = buildTermPrompt('画面');
    expect(prompt).toContain('INC0012359');
    expect(prompt).toContain('"familiarity"');
    for (const level of ['5:', '4:', '3:', '2:', '1:']) expect(prompt).toContain(level);
  });
  it('returns nothing for unusable output', () => {
    expect(parseTermList('')).toEqual([]);
    expect(parseTermList('no array here')).toEqual([]);
    expect(parseTermList('[broken json')).toEqual([]);
    expect(parseTermList('{"a":1}')).toEqual([]);
  });

  it('keeps plausible terms and drops noise', () => {
    expect(cleanTerm('  Snowflake ')).toBe('Snowflake');
    expect(cleanTerm('A')).toBeNull();
    expect(cleanTerm('2027年12月')).toBeNull();
    expect(cleanTerm('123,456')).toBeNull();
    expect(cleanTerm('x'.repeat(101))).toBeNull();
  });

  it('drops ticket and record numbers but keeps product names with digits', () => {
    for (const id of ['INC0012359', 'REQ-000123', 'CHG_12345', 'TKT#123456']) expect(cleanTerm(id)).toBeNull();
    for (const name of ['S3', 'EC2', 'M365', 'Db2onCloud', 'F205', 'Windows 11']) expect(cleanTerm(name)).toBe(name);
  });

  it('splits screen text into chunks within the limit, never splitting a line', () => {
    const lines = ['a'.repeat(40), 'b'.repeat(40), 'c'.repeat(40)];
    const chunks = chunkScreenText(lines, 90);
    expect(chunks).toEqual([`${lines[0]}\n${lines[1]}`, lines[2]]);
    expect(chunkScreenText([], 90)).toEqual([]);
  });

  it('puts the screen text and the UI-ignore instruction in the prompt', () => {
    const prompt = buildTermPrompt('売上目標');
    expect(prompt).toContain('売上目標');
    expect(prompt).toContain('UI文言');
    expect(prompt).toContain('JSON配列');
  });
});

describe('extractFrames', () => {
  const input = { mediaFileId: 'media-1', jobId: 'job-1', mediaBucket: 'media-bucket', mediaKey: 'media/media-1/a.mp4' };

  /** S3 serves the video for GetObject on the media key; every other call succeeds with {}. */
  function serveVideo(overrides: { Body?: unknown; ContentLength?: number } = {}) {
    s3Send.mockImplementation(async (command: { input: { Bucket?: string; Key?: string; Body?: unknown } }) => {
      if (command.input.Bucket === 'media-bucket' && command.input.Key === input.mediaKey && command.input.Body === undefined) {
        return { Body: Readable.from([Buffer.from('video-bytes')]), ContentLength: 11, ...overrides };
      }
      return {};
    });
  }

  beforeEach(() => {
    serveVideo();
  });

  /** A fake ffprobe/ffmpeg: ffprobe reports `duration`; ffmpeg writes `scores` and one JPEG per score. */
  function fakeTools(opts: { duration?: string; scores?: Array<[number, number]>; ffmpegCode?: number; timedOut?: boolean }): ProcessRunner {
    return async (command, args) => {
      if (command.endsWith('ffprobe')) {
        return { code: 0, stdout: opts.duration ?? '600.0', stderr: '', timedOut: false };
      }
      const pattern = args[args.length - 1];
      const dir = pattern.slice(0, pattern.lastIndexOf('/'));
      const filter = args[args.indexOf('-vf') + 1];
      const scoresPath = /file=(\S+)$/.exec(filter)![1];
      const scores = opts.scores ?? [];
      await mkdir(dir, { recursive: true });
      await writeFile(
        scoresPath,
        scores.map(([t, s], i) => `frame:${i}    pts:${t * 1000}  pts_time:${t}\nlavfi.scene_score=${s}\n`).join('')
      );
      for (let i = 0; i < scores.length; i++) {
        await writeFile(`${dir}/c_${String(i + 1).padStart(5, '0')}.jpg`, `jpeg-${i + 1}`);
      }
      return { code: opts.ffmpegCode ?? 0, stdout: '', stderr: 'ffmpeg log', timedOut: opts.timedOut ?? false };
    };
  }

  it('uploads only the kept frames and returns their keys and times', async () => {
    setProcessRunner(
      fakeTools({ scores: [[0, 0], [60, 0.00001], [103.6, 0.046], [150, 0.02]] })
    );
    const out = await extractFrames(input);

    expect(out).toMatchObject({ mediaFileId: 'media-1', jobId: 'job-1', durationSec: 600, candidateFrames: 4, thinned: false });
    expect(out.frames.map((f) => f.index)).toEqual([1, 2, 3, 4]);
    expect(out.frames[2]).toEqual({ index: 3, timeSec: 103.6, key: 'screen-text/media-1/job-1/frames/00003.jpg' });

    const uploads = s3Send.mock.calls.map((c) => c[0].input).filter((i) => i.Body !== undefined);
    expect(uploads).toHaveLength(4);
    expect(uploads.every((u) => u.Bucket === 'data-bucket' && u.ContentType === 'image/jpeg')).toBe(true);
  });

  it('thins across the whole video instead of cutting off when there are too many candidates', async () => {
    process.env.SCREEN_TEXT_MAX_FRAMES = '10';
    try {
      const scores: Array<[number, number]> = Array.from({ length: 60 }, (_, i) => [i * 10, 0.05]);
      setProcessRunner(fakeTools({ duration: '600', scores }));
      const out = await extractFrames(input);

      expect(out.candidateFrames).toBe(60);
      expect(out.thinned).toBe(true);
      expect(out.frames).toHaveLength(10);
      expect(Math.max(...out.frames.map((f) => f.timeSec))).toBeGreaterThanOrEqual(500);
      const uploads = s3Send.mock.calls.filter((c) => c[0].input.Body !== undefined);
      expect(uploads).toHaveLength(10); // frames that were not selected are never uploaded
    } finally {
      delete process.env.SCREEN_TEXT_MAX_FRAMES;
    }
  });

  it('gives ffprobe and ffmpeg a local copy of the video, not a URL', async () => {
    const seenInputs: string[] = [];
    let copied = '';
    const tools = fakeTools({ scores: [[0, 0]] });
    setProcessRunner(async (command, args, options) => {
      const flag = args.indexOf('-i');
      const inputArg = flag >= 0 ? args[flag + 1] : args[args.length - 1];
      seenInputs.push(inputArg);
      if (command.endsWith('ffprobe') && !copied) copied = await readFile(inputArg, 'utf8');
      return tools(command, args, options);
    });
    await extractFrames(input);
    expect(copied).toBe('video-bytes');
    expect(seenInputs.some((i) => i.startsWith('http'))).toBe(false);
    expect(seenInputs.every((i) => i.includes('/tmp/screen-text/job-1/') || i.includes('/screen-text/job-1/'))).toBe(true);
    const gets = s3Send.mock.calls.map((c) => c[0].input).filter((i) => i.Key === input.mediaKey);
    expect(gets).toHaveLength(1);
  });

  it('fails clearly when the video object has no content or is too large for local storage', async () => {
    setProcessRunner(fakeTools({ scores: [[0, 0]] }));
    serveVideo({ Body: undefined });
    await expect(extractFrames(input)).rejects.toMatchObject({ name: 'SCREEN_TEXT_EXTRACTION_FAILED' });

    serveVideo({ ContentLength: 9 * 1024 ** 3 });
    await expect(extractFrames(input)).rejects.toMatchObject({
      name: 'SCREEN_TEXT_EXTRACTION_FAILED',
      message: expect.stringContaining('limit for local processing'),
    });
    expect(existsSync('/tmp/screen-text/job-1')).toBe(false);
  });

  it('keeps the start of the tool output in the error, not only the end', async () => {
    const stderr = `TLS handshake failed: unable to get local issuer certificate\n${'x'.repeat(2000)}\n/path/in.mp4: Input/output error`;
    setProcessRunner(async () => ({ code: 1, stdout: '', stderr, timedOut: false }));
    await expect(extractFrames(input)).rejects.toMatchObject({
      message: expect.stringMatching(/TLS handshake failed.*Input\/output error$/s),
    });
  });

  it('removes its working directory afterwards', async () => {
    setProcessRunner(fakeTools({ scores: [[0, 0]] }));
    await extractFrames(input);
    expect(existsSync('/tmp/screen-text/job-1')).toBe(false);
  });

  it('rejects a video longer than the limit before running ffmpeg', async () => {
    const runner = vi.fn(fakeTools({ duration: '99999' }));
    setProcessRunner(runner);
    await expect(extractFrames(input)).rejects.toMatchObject({ name: 'SCREEN_TEXT_VIDEO_TOO_LONG' });
    expect(runner.mock.calls.every(([cmd]) => cmd.endsWith('ffprobe'))).toBe(true);
  });

  it('fails with the extraction error when ffmpeg exits non-zero or times out', async () => {
    setProcessRunner(fakeTools({ scores: [[0, 0]], ffmpegCode: 1 }));
    await expect(extractFrames(input)).rejects.toMatchObject({ name: 'SCREEN_TEXT_EXTRACTION_FAILED' });
    setProcessRunner(fakeTools({ scores: [[0, 0]], timedOut: true }));
    await expect(extractFrames(input)).rejects.toMatchObject({ name: 'SCREEN_TEXT_EXTRACTION_FAILED' });
  });

  it('fails when the duration cannot be read', async () => {
    setProcessRunner(async () => ({ code: 1, stdout: '', stderr: 'moov atom not found', timedOut: false }));
    await expect(extractFrames(input)).rejects.toMatchObject({ name: 'SCREEN_TEXT_EXTRACTION_FAILED' });
  });

  it('stops as stale when a newer run owns the media (or the media is gone)', async () => {
    const runner = vi.fn(fakeTools({ scores: [[0, 0]] }));
    setProcessRunner(runner);
    getMedia.mockResolvedValue({ mediaFileId: 'media-1', screenTextJobId: 'job-NEWER' } as never);
    await expect(extractFrames(input)).rejects.toMatchObject({ name: STALE_RUN });
    getMedia.mockResolvedValue(null);
    await expect(extractFrames(input)).rejects.toMatchObject({ name: STALE_RUN });
    expect(runner).not.toHaveBeenCalled();
  });
});

describe('ocrFrame', () => {
  const input = { mediaFileId: 'media-1', jobId: 'job-1', frame: { index: 3, timeSec: 103.6, key: 'screen-text/media-1/job-1/frames/00003.jpg' } };

  const puts = () => s3Send.mock.calls.map((c) => c[0].input).filter((i) => i.Body !== undefined);
  const deletes = () => s3Send.mock.calls.map((c) => c[0].input).filter((i) => i.Delete !== undefined);

  it('stores lines with geometry, then deletes the frame image', async () => {
    textractSend.mockResolvedValue({
      Blocks: [
        { BlockType: 'PAGE' },
        { BlockType: 'LINE', Text: 'Amazon Transcribe 導入効果', Confidence: 99.7, Geometry: { BoundingBox: { Left: 0.1, Top: 0.2, Width: 0.5, Height: 0.05 } } },
        { BlockType: 'WORD', Text: 'ignored', Confidence: 90 },
      ],
    });

    const out = await ocrFrame(input);

    expect(out).toEqual({ index: 3, ok: true });
    expect(textractSend.mock.calls[0][0].input.Document.S3Object).toEqual({ Bucket: 'data-bucket', Name: input.frame.key });
    const stored = JSON.parse(puts()[0].Body);
    expect(puts()[0].Key).toBe('screen-text/media-1/job-1/ocr/00003.json');
    expect(stored.lines).toEqual([
      { text: 'Amazon Transcribe 導入効果', confidence: 99.7, bbox: { left: 0.1, top: 0.2, width: 0.5, height: 0.05 } },
    ]);
    expect(stored.timeSec).toBe(103.6);
    expect(deletes()[0].Delete.Objects).toEqual([{ Key: input.frame.key }]);
    // The frame is only deleted after the OCR result was stored.
    expect(s3Send.mock.invocationCallOrder[0]).toBeLessThan(s3Send.mock.invocationCallOrder[1]);
  });

  it('records an unreadable frame as failed (skipped, not retried) and still deletes it', async () => {
    textractSend.mockRejectedValue(Object.assign(new Error('bad'), { name: 'UnsupportedDocumentException' }));
    const out = await ocrFrame(input);
    expect(out).toEqual({ index: 3, ok: false, reason: 'UnsupportedDocumentException' });
    expect(JSON.parse(puts()[0].Body)).toMatchObject({ failed: true, lines: [] });
    expect(deletes()).toHaveLength(1);
  });

  it('rethrows throttling so Step Functions retries, leaving the frame in place', async () => {
    textractSend.mockRejectedValue(Object.assign(new Error('slow down'), { name: 'ThrottlingException' }));
    await expect(ocrFrame(input)).rejects.toMatchObject({ name: 'ThrottlingException' });
    expect(puts()).toHaveLength(0);
    expect(deletes()).toHaveLength(0);
  });

  it('handles a frame without any text', async () => {
    textractSend.mockResolvedValue({ Blocks: [] });
    expect(await ocrFrame(input)).toEqual({ index: 3, ok: true });
    expect(JSON.parse(puts()[0].Body).lines).toEqual([]);
  });
});

describe('aggregate', () => {
  const frames = [
    { index: 1, timeSec: 0, key: 'k1' },
    { index: 2, timeSec: 60, key: 'k2' },
    { index: 3, timeSec: 120, key: 'k3' },
  ];
  const input = { mediaFileId: 'media-1', jobId: 'job-1', durationSec: 180, frames };

  const line = (text: string, confidence = 95) => ({ text, confidence, bbox: { left: 0.1, top: 0.3, width: 0.5, height: 0.05 } });

  /** Serve stored OCR JSON by frame index. */
  function serveOcr(byIndex: Record<number, unknown>) {
    s3Send.mockImplementation(async (command: { input: { Key: string } }) => {
      const match = /ocr\/(\d+)\.json$/.exec(command.input.Key);
      const index = Number(match![1]);
      return { Body: { transformToString: async () => JSON.stringify(byIndex[index]) } };
    });
  }

  it('builds ScreenLines for the run and counts them', async () => {
    serveOcr({
      1: { index: 1, timeSec: 0, lines: [line('導入効果の説明です')] },
      2: { index: 2, timeSec: 60, lines: [line('導入効果の説明です'), line('次のスライドです')] },
      3: { index: 3, timeSec: 120, lines: [line('次のスライドです')] },
    });

    const out = await aggregate(input);

    expect(out).toEqual({ lineCount: 2, ocrFailedFrames: 0 });
    const written = putLines.mock.calls[0][0];
    expect(written.map((l) => l.text)).toEqual(['導入効果の説明です', '次のスライドです']);
    expect(written.every((l) => l.mediaFileId === 'media-1' && l.jobId === 'job-1')).toBe(true);
    expect(written[0]).toMatchObject({ startSec: 0, endSec: 120 }); // ends at the first frame without it
    expect(written[1]).toMatchObject({ startSec: 60, endSec: 180 });
  });

  it('does not treat a failed frame as an observation (it must not end neighbouring lines)', async () => {
    const closeFrames = [
      { index: 1, timeSec: 0, key: 'k1' },
      { index: 2, timeSec: 40, key: 'k2' },
      { index: 3, timeSec: 80, key: 'k3' },
    ];
    serveOcr({
      1: { index: 1, timeSec: 0, lines: [line('ずっと見える行です')] },
      2: { index: 2, timeSec: 40, failed: true, lines: [] },
      3: { index: 3, timeSec: 80, lines: [line('ずっと見える行です')] },
    });
    const out = await aggregate({ ...input, frames: closeFrames, durationSec: 100 });
    expect(out.ocrFailedFrames).toBe(1);
    const written = putLines.mock.calls[0][0];
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ startSec: 0, endSec: 100 });
  });

  it('leaves no gap in the timeline when a failed frame splits an observation gap that is too wide to merge', async () => {
    serveOcr({
      1: { index: 1, timeSec: 0, lines: [line('ずっと見える行です')] },
      2: { index: 2, timeSec: 60, failed: true, lines: [] },
      3: { index: 3, timeSec: 120, lines: [line('ずっと見える行です')] },
    });
    await aggregate(input);
    const written = putLines.mock.calls[0][0];
    // 0s and 120s are further apart than the merge gap, so two intervals - but contiguous.
    expect(written.map((l) => [l.startSec, l.endSec])).toEqual([
      [0, 120],
      [120, 180],
    ]);
  });

  it('fails the run when OCR failed for every frame', async () => {
    serveOcr({
      1: { index: 1, timeSec: 0, failed: true, lines: [] },
      2: { index: 2, timeSec: 60, failed: true, lines: [] },
      3: { index: 3, timeSec: 120, failed: true, lines: [] },
    });
    await expect(aggregate(input)).rejects.toMatchObject({ name: 'SCREEN_TEXT_EXTRACTION_FAILED' });
    expect(putLines).not.toHaveBeenCalled();
  });

  it('stops as stale when a newer run owns the media', async () => {
    getMedia.mockResolvedValue({ mediaFileId: 'media-1', screenTextJobId: 'job-NEWER' } as never);
    await expect(aggregate(input)).rejects.toMatchObject({ name: STALE_RUN });
    expect(putLines).not.toHaveBeenCalled();
  });

  it('writes nothing for a video with no extracted frames', async () => {
    const out = await aggregate({ ...input, frames: [] });
    expect(out).toEqual({ lineCount: 0, ocrFailedFrames: 0 });
  });
});

describe('extractTerms', () => {
  const lines = [
    { mediaFileId: 'media-1', jobId: 'job-1', text: 'Snowflake の利用申請フロー', textKey: 'Snowflakeの利用申請フロー', startSec: 10, endSec: 70, confidence: 99 },
    { mediaFileId: 'media-1', jobId: 'job-1', text: 'QuickSight ダッシュボード', textKey: 'QuickSightダッシュボード', startSec: 80, endSec: 140, confidence: 99 },
  ];

  const provider = (impl: (text: string) => Promise<string[]>): TermExtractionProvider => ({ extractTerms: impl });

  it('stores grounded terms with their display intervals and line counts', async () => {
    listLines.mockResolvedValue(lines);
    const out = await extractTerms(
      { mediaFileId: 'media-1', jobId: 'job-1' },
      provider(async () => ['Snowflake', 'QuickSight', 'Snowflake', '2027年', 'x'])
    );

    expect(out).toEqual({ termCount: 2, termExtractionFailed: false });
    const sources = putTermSources.mock.calls[0][0];
    expect(sources.map((s) => s.term).sort()).toEqual(['QuickSight', 'Snowflake']);
    const snowflake = sources.find((s) => s.term === 'Snowflake')!;
    expect(snowflake).toMatchObject({ mediaFileId: 'media-1', jobId: 'job-1', lineCount: 1 });
    expect(snowflake.intervals).toEqual([{ startSec: 10, endSec: 70 }]);
    expect(snowflake.termKey).toMatch(/^[0-9a-f]{16}$/);
  });

  it('stores the familiarity score and reason; the lower score wins when chunks disagree', async () => {
    listLines.mockResolvedValue(lines);
    const out = await extractTerms(
      { mediaFileId: 'media-1', jobId: 'job-1' },
      { extractTerms: async () => [{ term: 'Snowflake', familiarity: 4, reason: '有名' }, 'QuickSight'] }
    );
    expect(out.termCount).toBe(2);
    const sources = putTermSources.mock.calls[0][0];
    const snowflake = sources.find((s) => s.term === 'Snowflake')!;
    expect(snowflake).toMatchObject({ familiarity: 4, familiarityReason: '有名' });
    const quicksight = sources.find((s) => s.term === 'QuickSight')!;
    expect(quicksight).not.toHaveProperty('familiarity');
  });
  it('keeps the lower score when the same term is rated in two chunks', async () => {
    const long = Array.from({ length: 3 }, (_, i) => ({
      ...lines[0],
      text: `Snowflake ${'あ'.repeat(5900)}${i}`,
      textKey: `Snowflake${'あ'.repeat(5900)}${i}`,
    }));
    listLines.mockResolvedValue(long);
    const scores = [5, 2, 4];
    let call = 0;
    await extractTerms(
      { mediaFileId: 'media-1', jobId: 'job-1' },
      { extractTerms: async () => [{ term: 'Snowflake', familiarity: scores[call++] ?? 5 }] }
    );
    expect(putTermSources.mock.calls[0][0][0].familiarity).toBe(2);
  });
  it('drops terms that do not appear on screen (the model rewrote them)', async () => {
    listLines.mockResolvedValue(lines);
    const out = await extractTerms(
      { mediaFileId: 'media-1', jobId: 'job-1' },
      provider(async () => ['Snowflake', 'Redshift'])
    );
    expect(out.termCount).toBe(1);
  });

  it('reports a model failure without throwing, keeping what other chunks produced', async () => {
    const long = Array.from({ length: 3 }, (_, i) => ({
      ...lines[0],
      text: `Snowflake${i} ${'あ'.repeat(5900)}`,
      textKey: `Snowflake${i}${'あ'.repeat(5900)}`,
    }));
    listLines.mockResolvedValue(long);
    let calls = 0;
    const out = await extractTerms(
      { mediaFileId: 'media-1', jobId: 'job-1' },
      provider(async () => {
        calls += 1;
        if (calls === 1) throw new Error('ThrottlingException');
        return ['Snowflake1'];
      })
    );
    expect(calls).toBeGreaterThan(1);
    expect(out.termExtractionFailed).toBe(true);
    expect(out.termCount).toBe(1);
  });

  it('does not call the model when there is no screen text', async () => {
    listLines.mockResolvedValue([]);
    const extract = vi.fn();
    const out = await extractTerms({ mediaFileId: 'media-1', jobId: 'job-1' }, { extractTerms: extract });
    expect(out).toEqual({ termCount: 0, termExtractionFailed: false });
    expect(extract).not.toHaveBeenCalled();
    expect(putTermSources).not.toHaveBeenCalled();
  });
});

describe('finalize', () => {
  const base = { mediaFileId: 'media-1', jobId: 'job-2' };
  const stats = { candidateFrames: 40, selectedFrames: 30, thinned: true, lineCount: 100, ocrFailedFrames: 1, termCount: 12, termExtractionFailed: false };

  beforeEach(() => {
    // The run's S3 prefix holds one frame; list then delete.
    s3Send.mockImplementation(async (command: { input: Record<string, unknown> }) =>
      command.input.Prefix ? { Contents: [{ Key: 'screen-text/media-1/job-2/ocr/00001.json' }], IsTruncated: false } : {}
    );
  });

  const s3Deletes = () => s3Send.mock.calls.map((c) => c[0].input).filter((i) => i.Delete !== undefined);

  it('SUCCESS: publishes the generation, removes the superseded one and unapproved candidates', async () => {
    publish.mockResolvedValue({ published: true, previousActiveJobId: 'job-1' });
    getMedia.mockResolvedValue({ mediaFileId: 'media-1', sessionId: 'session-1' } as never);

    const out = await finalize({ ...base, mode: 'SUCCESS', stats });

    expect(out).toEqual({ published: true });
    expect(publish).toHaveBeenCalledWith('media-1', 'job-2', expect.objectContaining({ lineCount: 100, thinned: true }));
    expect(screenTextRepository.deleteScreenTextGenerations).toHaveBeenCalledWith('media-1', 'job-2');
    expect(screenTermRepository.deleteScreenTerms).toHaveBeenCalledWith('session-1', ['CANDIDATE', 'REJECTED']);
    expect(s3Deletes()[0].Delete.Objects).toEqual([{ Key: 'screen-text/media-1/job-2/ocr/00001.json' }]);
  });

  it('SUCCESS on a first run keeps session terms untouched', async () => {
    publish.mockResolvedValue({ published: true, previousActiveJobId: undefined });
    await finalize({ ...base, mode: 'SUCCESS', stats });
    expect(screenTermRepository.deleteScreenTerms).not.toHaveBeenCalled();
  });

  it('SUCCESS for a stale run or deleted media publishes nothing and discards its own output', async () => {
    publish.mockResolvedValue({ published: false });
    const out = await finalize({ ...base, mode: 'SUCCESS', stats });
    expect(out).toEqual({ published: false });
    expect(screenTextRepository.deleteScreenTextGeneration).toHaveBeenCalledWith('media-1', 'job-2');
    expect(screenTextRepository.deleteScreenTextGenerations).not.toHaveBeenCalled();
    expect(s3Deletes()).toHaveLength(1); // temp objects still cleaned
  });

  it('FAILURE: records the code, keeps the published generation, and cleans this run only', async () => {
    const out = await finalize({ ...base, mode: 'FAILURE', errorCode: 'SCREEN_TEXT_VIDEO_TOO_LONG' });
    expect(out).toEqual({ published: false });
    expect(failJob).toHaveBeenCalledWith('media-1', 'job-2', 'SCREEN_TEXT_VIDEO_TOO_LONG', expect.any(Object));
    expect(screenTextRepository.deleteScreenTextGeneration).toHaveBeenCalledWith('media-1', 'job-2');
    expect(screenTextRepository.deleteScreenTextGenerations).not.toHaveBeenCalled();
    expect(s3Deletes()).toHaveLength(1);
  });

  it('FAILURE maps unknown error names to the generic extraction failure', async () => {
    await finalize({ ...base, mode: 'FAILURE', errorCode: 'States.Timeout' });
    expect(failJob).toHaveBeenCalledWith('media-1', 'job-2', 'SCREEN_TEXT_EXTRACTION_FAILED', expect.any(Object));
    await finalize({ ...base, mode: 'FAILURE' });
    expect(failJob).toHaveBeenLastCalledWith('media-1', 'job-2', 'SCREEN_TEXT_EXTRACTION_FAILED', expect.any(Object));
  });

  it('deletes temporary objects even when recording the result fails', async () => {
    publish.mockRejectedValue(new Error('dynamodb down'));
    await expect(finalize({ ...base, mode: 'SUCCESS', stats })).rejects.toThrow('dynamodb down');
    expect(s3Deletes()).toHaveLength(1);
  });

  it('records duration and defaults missing counters to zero', async () => {
    publish.mockResolvedValue({ published: true });
    await finalize({ ...base, mode: 'SUCCESS', startedAtMs: Date.now() - 5000 });
    const recorded = publish.mock.calls[0][2];
    expect(recorded.durationSeconds).toBeGreaterThanOrEqual(4);
    expect(recorded.lineCount).toBe(0);
    expect(recorded.termExtractionFailed).toBe(false);
  });
});

describe('deleteMediaScreenTextObjects', () => {
  it('deletes everything under the media prefix, following pagination', async () => {
    s3Send
      .mockResolvedValueOnce({ Contents: [{ Key: 'screen-text/media-1/a' }], IsTruncated: true, NextContinuationToken: 't1' })
      .mockResolvedValueOnce({}) // DeleteObjects
      .mockResolvedValueOnce({ Contents: [{ Key: 'screen-text/media-1/b' }], IsTruncated: false })
      .mockResolvedValueOnce({}); // DeleteObjects
    await deleteMediaScreenTextObjects('media-1');
    const lists = s3Send.mock.calls.map((c) => c[0].input).filter((i) => i.Prefix);
    expect(lists.map((l) => l.Prefix)).toEqual(['screen-text/media-1/', 'screen-text/media-1/']);
    expect(lists[1].ContinuationToken).toBe('t1');
  });

  it('is a no-op when nothing exists', async () => {
    s3Send.mockResolvedValue({ Contents: [], IsTruncated: false });
    await deleteMediaScreenTextObjects('media-1');
    expect(s3Send.mock.calls.map((c) => c[0].input).filter((i) => i.Delete)).toHaveLength(0);
  });
});

describe('ScreenTextPipelineError', () => {
  it('uses the error code as its name so Step Functions can route on it', () => {
    const error = new ScreenTextPipelineError('SCREEN_TEXT_VIDEO_TOO_LONG', 'too long');
    expect(error.name).toBe('SCREEN_TEXT_VIDEO_TOO_LONG');
    expect(error.errorCode).toBe('SCREEN_TEXT_VIDEO_TOO_LONG');
    expect(error).toBeInstanceOf(Error);
  });
});
