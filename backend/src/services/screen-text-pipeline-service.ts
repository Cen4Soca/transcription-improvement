/**
 * Screen Text Pipeline Service
 *
 * The steps of the Step Functions pipeline (design.md §2.1, §4-§7):
 *
 *   extractFrames -> ocrFrame (parallel Map) -> aggregate -> extractTerms -> finalize
 *
 * The task Lambda handlers are thin wrappers around these functions. External
 * dependencies (ffmpeg, S3, Textract, Bedrock) are lazily created and can be
 * replaced in tests.
 */
import { spawn } from 'node:child_process';
import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { DetectDocumentTextCommand, TextractClient } from '@aws-sdk/client-textract';
import { BedrockRuntimeClient, InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';
import * as mediaFileRepository from '../repositories/media-file-repository.js';
import * as screenTextRepository from '../repositories/screen-text-repository.js';
import * as screenTermRepository from '../repositories/screen-term-repository.js';
import { getScreenTextConfig } from '../utils/screen-text-config.js';
import { ERROR_CODES } from '../utils/error-codes.js';
import {
  buildCandidates,
  buildFfmpegArgs,
  buildFfprobeDurationArgs,
  candidateFileName,
  parseDurationSeconds,
  parseSceneScores,
} from '../utils/frame-extraction.js';
import { thinFrames } from '../utils/frame-thinning.js';
import {
  aggregateScreenLines,
  type OcrFrame,
  type OcrLine,
} from '../utils/screen-line-aggregation.js';
import { computeTermKey } from '../utils/glossary-term.js';
import { normalizeForMatch } from '../utils/term-ranking.js';
import { parseFamiliarity } from '../utils/term-familiarity.js';
import { resolveBedrockRegion } from '../utils/bedrock-region.js';
import { inferenceControlParams } from '../utils/bedrock-model-features.js';
import type { ScreenLine, ScreenTermSource, ScreenTextStats, TermInterval } from '../types/screen-text.js';

// ============================================================
// Errors, shared types, S3 layout
// ============================================================

/**
 * A pipeline failure with a user-meaningful detailed code. The error `name` is the
 * code, so Step Functions surfaces it as `$.error.Error` to the failure handler.
 */
export class ScreenTextPipelineError extends Error {
  constructor(
    public readonly errorCode: string,
    message: string
  ) {
    super(message);
    this.name = errorCode;
  }
}

/** The run is no longer the current one (or the media was deleted): stop quietly. */
export const STALE_RUN = 'SCREEN_TEXT_STALE_RUN';

export interface FrameRef {
  index: number;
  timeSec: number;
  key: string;
}

export interface ExtractFramesInput {
  mediaFileId: string;
  jobId: string;
  mediaBucket: string;
  mediaKey: string;
}

export interface ExtractFramesOutput {
  mediaFileId: string;
  jobId: string;
  durationSec: number;
  frames: FrameRef[];
  candidateFrames: number;
  thinned: boolean;
}

const padIndex = (index: number): string => String(index).padStart(5, '0');

export function jobPrefix(mediaFileId: string, jobId: string): string {
  return `screen-text/${mediaFileId}/${jobId}/`;
}
export function frameKey(mediaFileId: string, jobId: string, index: number): string {
  return `${jobPrefix(mediaFileId, jobId)}frames/${padIndex(index)}.jpg`;
}
export function ocrKey(mediaFileId: string, jobId: string, index: number): string {
  return `${jobPrefix(mediaFileId, jobId)}ocr/${padIndex(index)}.json`;
}

// ============================================================
// Clients and process runner (lazy, replaceable in tests)
// ============================================================

let s3Client: S3Client | undefined;
let textractClient: TextractClient | undefined;
let bedrockClient: BedrockRuntimeClient | undefined;

const getS3 = (): S3Client => (s3Client ??= new S3Client({}));
const getTextract = (): TextractClient => (textractClient ??= new TextractClient({}));

const BEDROCK_MODEL_ID = process.env.BEDROCK_MODEL_ID ?? 'jp.anthropic.claude-haiku-4-5-20251001-v1:0';
function getBedrock(): BedrockRuntimeClient {
  if (!bedrockClient) {
    const region = resolveBedrockRegion(BEDROCK_MODEL_ID);
    bedrockClient = new BedrockRuntimeClient(region ? { region } : {});
  }
  return bedrockClient;
}

export function setPipelineClients(clients: {
  s3?: S3Client;
  textract?: TextractClient;
  bedrock?: BedrockRuntimeClient;
}): void {
  if (clients.s3) s3Client = clients.s3;
  if (clients.textract) textractClient = clients.textract;
  if (clients.bedrock) bedrockClient = clients.bedrock;
}

export interface ProcessResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}
export type ProcessRunner = (
  command: string,
  args: string[],
  options: { timeoutMs: number }
) => Promise<ProcessResult>;

/** Default runner: spawn without a shell, keep only the tail of stderr, kill on timeout. */
const defaultRunner: ProcessRunner = (command, args, { timeoutMs }) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => {
      stdout = (stdout + chunk.toString()).slice(-8192);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-8192);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
  });

let runner: ProcessRunner = defaultRunner;
export function setProcessRunner(custom: ProcessRunner | undefined): void {
  runner = custom ?? defaultRunner;
}

const FFMPEG_PATH = process.env.FFMPEG_PATH ?? '/opt/bin/ffmpeg';
const FFPROBE_PATH = process.env.FFPROBE_PATH ?? '/opt/bin/ffprobe';
/** Leave headroom before the 15 minute Lambda limit. */
const FFMPEG_TIMEOUT_MS = 13 * 60 * 1000;
const FFPROBE_TIMEOUT_MS = 60 * 1000;
const WORK_ROOT = process.env.SCREEN_TEXT_WORK_DIR ?? '/tmp/screen-text';
/**
 * Largest video copied to local storage. The extract-frames Lambda has 10 GiB of /tmp, and the
 * candidate frames need room too.
 */
const MAX_LOCAL_VIDEO_BYTES = 8 * 1024 ** 3;

/**
 * Keep the start AND the end of a tool's stderr for an error message. ffmpeg / ffprobe print the
 * real cause first and a generic line ("Input/output error") last, so the tail alone hides it.
 */
function summarizeStderr(stderr: string, head = 250, tail = 350): string {
  const text = stderr.trim();
  if (text.length <= head + tail) return text;
  return `${text.slice(0, head)} ... ${text.slice(-tail)}`;
}

/** Copy the video from S3 to local storage and return its size in bytes. */
async function downloadVideo(bucket: string, key: string, destination: string): Promise<number> {
  const response = await getS3().send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const body = response.Body as Readable | undefined;
  if (!body) {
    throw new ScreenTextPipelineError(ERROR_CODES.SCREEN_TEXT_EXTRACTION_FAILED, 'The video object has no content');
  }
  const size = response.ContentLength ?? 0;
  if (size > MAX_LOCAL_VIDEO_BYTES) {
    body.destroy();
    throw new ScreenTextPipelineError(
      ERROR_CODES.SCREEN_TEXT_EXTRACTION_FAILED,
      `The video is ${size} bytes; the limit for local processing is ${MAX_LOCAL_VIDEO_BYTES}`
    );
  }
  await pipeline(body, createWriteStream(destination));
  return size;
}

function dataBucket(): string {
  const bucket = process.env.DATA_BUCKET_NAME ?? '';
  if (!bucket) throw new Error('DATA_BUCKET_NAME environment variable is not set');
  return bucket;
}

/** Run `fn` over `items` with at most `limit` in flight. */
async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return results;
}

/** Throw STALE_RUN unless `jobId` is still the media file's latest run. */
async function assertCurrentRun(mediaFileId: string, jobId: string): Promise<void> {
  const media = await mediaFileRepository.getById(mediaFileId);
  if (!media || media.screenTextJobId !== jobId) {
    throw new ScreenTextPipelineError(STALE_RUN, `Run ${jobId} is stale or media ${mediaFileId} was deleted`);
  }
}

// ============================================================
// Step 1: extract frames
// ============================================================

/**
 * Detect screen changes with ffmpeg in ONE pass, thin the candidates across the
 * whole video, and upload the kept frames to S3 (design.md §5).
 */
export async function extractFrames(input: ExtractFramesInput): Promise<ExtractFramesOutput> {
  const config = getScreenTextConfig();
  await assertCurrentRun(input.mediaFileId, input.jobId);

  const workDir = `${WORK_ROOT}/${input.jobId}`;
  const candidateDir = `${workDir}/cand`;
  const scoresPath = `${workDir}/scores.txt`;
  const videoPath = `${workDir}/input.video`;
  await rm(workDir, { recursive: true, force: true });
  await mkdir(candidateDir, { recursive: true });

  try {
    // Opening a presigned https URL from the static ffmpeg build failed on Lambda with a bare
    // "Input/output error" (most likely it has no usable CA bundle). Read the object with the AWS
    // SDK instead and give ffmpeg a local file: no TLS in ffmpeg, and it can seek freely.
    const videoBytes = await downloadVideo(input.mediaBucket, input.mediaKey, videoPath);

    const durationSec = await probeDuration(videoPath);
    if (durationSec > config.maxVideoSeconds) {
      throw new ScreenTextPipelineError(
        ERROR_CODES.SCREEN_TEXT_VIDEO_TOO_LONG,
        `Video is ${Math.round(durationSec)}s; the limit is ${config.maxVideoSeconds}s`
      );
    }

    const result = await runner(
      FFMPEG_PATH,
      buildFfmpegArgs({
        input: videoPath,
        outputDir: candidateDir,
        scoresPath,
        sceneThreshold: config.sceneThreshold,
        minGapSeconds: config.minGapSeconds,
        safetyIntervalSeconds: config.safetyIntervalSeconds,
      }),
      { timeoutMs: FFMPEG_TIMEOUT_MS }
    );
    if (result.timedOut) {
      throw new ScreenTextPipelineError(
        ERROR_CODES.SCREEN_TEXT_EXTRACTION_FAILED,
        'ffmpeg exceeded its time budget'
      );
    }
    if (result.code !== 0) {
      throw new ScreenTextPipelineError(
        ERROR_CODES.SCREEN_TEXT_EXTRACTION_FAILED,
        `ffmpeg exited with ${result.code}: ${summarizeStderr(result.stderr, 250, 500)}`
      );
    }

    const scoresText = await readFile(scoresPath, 'utf8').catch(() => '');
    const candidates = buildCandidates(parseSceneScores(scoresText), config.sceneThreshold);
    const { selected, thinned } = thinFrames(candidates, durationSec, config.maxFrames);

    const frames = await mapWithConcurrency(selected, 8, async (candidate): Promise<FrameRef> => {
      const key = frameKey(input.mediaFileId, input.jobId, candidate.index);
      const path = `${candidateDir}/${candidateFileName(candidate.index)}`;
      const { size } = await stat(path);
      await getS3().send(
        new PutObjectCommand({
          Bucket: dataBucket(),
          Key: key,
          Body: createReadStream(path),
          ContentLength: size,
          ContentType: 'image/jpeg',
        })
      );
      return { index: candidate.index, timeSec: candidate.timeSec, key };
    });

    console.log(
      JSON.stringify({ msg: 'frames extracted', jobId: input.jobId, videoBytes, durationSec, candidates: candidates.length, selected: frames.length, thinned })
    );
    return {
      mediaFileId: input.mediaFileId,
      jobId: input.jobId,
      durationSec,
      frames,
      candidateFrames: candidates.length,
      thinned,
    };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

async function probeDuration(videoPath: string): Promise<number> {
  const result = await runner(FFPROBE_PATH, buildFfprobeDurationArgs(videoPath), {
    timeoutMs: FFPROBE_TIMEOUT_MS,
  });
  const duration = result.code === 0 ? parseDurationSeconds(result.stdout) : null;
  if (duration === null) {
    throw new ScreenTextPipelineError(
      ERROR_CODES.SCREEN_TEXT_EXTRACTION_FAILED,
      `Could not read the video duration: ${summarizeStderr(result.stderr)}`
    );
  }
  return duration;
}

// ============================================================
// Step 2: OCR one frame
// ============================================================

export interface OcrFrameInput {
  mediaFileId: string;
  jobId: string;
  frame: FrameRef;
}

export interface OcrFrameOutput {
  index: number;
  ok: boolean;
  /** Error name when the frame could not be read (it is skipped, not retried). */
  reason?: string;
}

/** Textract errors that retrying cannot fix; the frame is recorded as failed. */
const PERMANENT_TEXTRACT_ERRORS = new Set([
  'InvalidParameterException',
  'UnsupportedDocumentException',
  'BadDocumentException',
  'DocumentTooLargeException',
  'InvalidS3ObjectException',
]);

interface StoredOcr {
  index: number;
  timeSec: number;
  failed?: boolean;
  lines: OcrLine[];
}

/**
 * OCR a frame with Textract (referencing the S3 object, not loading it), store the
 * lines + geometry as JSON, and delete the frame image (Requirement 4.1).
 * Throttling and other transient errors are rethrown so Step Functions retries.
 */
export async function ocrFrame(input: OcrFrameInput): Promise<OcrFrameOutput> {
  const { mediaFileId, jobId, frame } = input;
  const bucket = dataBucket();

  let stored: StoredOcr;
  let output: OcrFrameOutput;
  try {
    const response = await getTextract().send(
      new DetectDocumentTextCommand({ Document: { S3Object: { Bucket: bucket, Name: frame.key } } })
    );
    const lines: OcrLine[] = [];
    for (const block of response.Blocks ?? []) {
      if (block.BlockType !== 'LINE' || !block.Text) continue;
      const box = block.Geometry?.BoundingBox;
      lines.push({
        text: block.Text,
        confidence: block.Confidence ?? 0,
        bbox: {
          left: box?.Left ?? 0,
          top: box?.Top ?? 0,
          width: box?.Width ?? 0,
          height: box?.Height ?? 0,
        },
      });
    }
    stored = { index: frame.index, timeSec: frame.timeSec, lines };
    output = { index: frame.index, ok: true };
  } catch (error: unknown) {
    const name = error instanceof Error ? error.name : 'UnknownError';
    if (!PERMANENT_TEXTRACT_ERRORS.has(name)) throw error;
    stored = { index: frame.index, timeSec: frame.timeSec, failed: true, lines: [] };
    output = { index: frame.index, ok: false, reason: name };
  }

  await getS3().send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: ocrKey(mediaFileId, jobId, frame.index),
      Body: JSON.stringify(stored),
      ContentType: 'application/json',
    })
  );
  await getS3().send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: [{ Key: frame.key }], Quiet: true } }));
  return output;
}

// ============================================================
// Step 3: aggregate
// ============================================================

export interface AggregateInput {
  mediaFileId: string;
  jobId: string;
  durationSec: number;
  frames: FrameRef[];
}

export interface AggregateOutput {
  lineCount: number;
  ocrFailedFrames: number;
}

/** Read every OCR result, build ScreenLine intervals and store them as a new generation. */
export async function aggregate(input: AggregateInput): Promise<AggregateOutput> {
  const config = getScreenTextConfig();
  await assertCurrentRun(input.mediaFileId, input.jobId);

  const stored = await mapWithConcurrency(input.frames, 10, async (frame) => {
    const response = await getS3().send(
      new GetObjectCommand({ Bucket: dataBucket(), Key: ocrKey(input.mediaFileId, input.jobId, frame.index) })
    );
    const body = await response.Body?.transformToString();
    return JSON.parse(body ?? '{"lines":[],"failed":true}') as StoredOcr & { timeSec?: number };
  });

  const ocrFailedFrames = stored.filter((s) => s.failed).length;
  if (input.frames.length > 0 && ocrFailedFrames === input.frames.length) {
    throw new ScreenTextPipelineError(
      ERROR_CODES.SCREEN_TEXT_EXTRACTION_FAILED,
      'OCR failed for every extracted frame'
    );
  }

  const ocrFrames: OcrFrame[] = input.frames
    .map((frame, i) => ({ timeSec: frame.timeSec, lines: stored[i].failed ? [] : stored[i].lines }))
    // A failed frame is not an observation: it must not end the intervals of lines around it.
    .filter((_, i) => !stored[i].failed);

  const intervals = aggregateScreenLines(ocrFrames, input.durationSec, config);

  const lines: ScreenLine[] = intervals.map((interval) => ({
    mediaFileId: input.mediaFileId,
    jobId: input.jobId,
    text: interval.text,
    textKey: interval.textKey,
    startSec: interval.startSec,
    endSec: interval.endSec,
    confidence: interval.confidence,
  }));
  await screenTextRepository.putScreenLines(lines);

  return { lineCount: lines.length, ocrFailedFrames };
}

// ============================================================
// Step 4: extract terms
// ============================================================

/**
 * Maximum characters of screen text sent to the model per call. Smaller chunks give the model
 * less to skim: on a dev recording (794 lines), 4,000 characters found more organisation-specific
 * terms and returned the same terms on 95% of runs, against 88% for 12,000 (temperature 0,
 * 3 runs each), at about 1.6x the time (21 s against 13 s).
 */
const TERM_CHUNK_CHARS = 4000;
const MAX_TERMS_PER_CHUNK = 100;
const MAX_INTERVALS_PER_TERM = 20;

/** One extracted term, with the model's own rating of how well it knows the term. */
export interface TermEntry {
  term: string;
  /** 1..5 (see the rubric in `buildTermPrompt`); undefined when the model did not answer. */
  familiarity?: number;
  reason?: string;
}

export interface TermExtractionProvider {
  /** Plain strings are accepted too (no score). */
  extractTerms(screenText: string): Promise<Array<string | TermEntry>>;
}

const MAX_REASON_CHARS = 100;

export function buildTermPrompt(screenText: string): string {
  return (
    '以下は、会議の画面共有（スライド、資料、アプリケーション画面）からOCRで読み取った文字です。\n' +
    '文字起こしの校閲で、正しい表記の手がかりになる固有名詞、専門用語、製品名、サービス名、略語を抽出してください。\n' +
    '- メニュー名、ボタン名、ファイル操作など、アプリケーションのUI文言は含めないでください。\n' +
    '- 一般的な単語や、日付・数値だけの語は含めないでください。\n' +
    '- チケット番号、管理番号、表・項目・ファイルの番号のような識別子（例: INC0012359、F205、A60）は含めないでください。製品名やサービス名の一部の数字（例: S3、Db2、Microsoft 365）は含めてかまいません。\n' +
    '- 各用語について、あなた自身がその用語を、この画面の文脈での意味でどのくらい知っているかを、次の基準で1〜5の整数で答えてください。\n' +
    '  5: 世界的に有名で、意味が一つに決まる（例: AWS, Google, Slack）\n' +
    '  4: 広く知られた製品名・技術用語・公的機関名（例: MFA, QuickSight, 日本郵便）\n' +
    '  3: 業界では知られているが、意味や表記が揺れうる\n' +
    '  2: 特定の組織や業界の用語の可能性が高い\n' +
    '  1: 組織固有で、一般には知られていない（社内のシステム名、部署名、プロジェクト名など）\n' +
    '  短い略語は、一般的な意味を知っていても、この組織では別の意味かもしれません。確信がなければ低く答えてください。\n' +
    `- 出力はJSON配列だけにし、説明は付けないでください。形式: [{"term":"用語A","familiarity":5,"reason":"理由を20字程度で"}]。最大${MAX_TERMS_PER_CHUNK}件。\n\n` +
    `画面の文字:\n${screenText}`
  );
}

/**
 * Parse the model output: the first JSON array, tolerant of code fences. Each element is either
 * a string or an object `{ term, familiarity?, reason? }`; anything else is skipped.
 */
export function parseTermEntries(output: string): TermEntry[] {
  const start = output.indexOf('[');
  const end = output.lastIndexOf(']');
  if (start === -1 || end <= start) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(output.slice(start, end + 1));
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const entries: TermEntry[] = [];
  for (const item of parsed as unknown[]) {
    if (typeof item === 'string') {
      entries.push({ term: item });
    } else if (item && typeof item === 'object' && typeof (item as { term?: unknown }).term === 'string') {
      const record = item as { term: string; familiarity?: unknown; reason?: unknown };
      const reason = typeof record.reason === 'string' ? record.reason.trim().slice(0, MAX_REASON_CHARS) : '';
      entries.push({
        term: record.term,
        familiarity: parseFamiliarity(record.familiarity),
        ...(reason ? { reason } : {}),
      });
    }
  }
  return entries;
}

/** The terms only (kept for callers that do not need the scores). */
export function parseTermList(output: string): string[] {
  return parseTermEntries(output).map((entry) => entry.term);
}

/**
 * A ticket or record number: a short letter prefix and a long run of digits (INC0012359, REQ-000123).
 * Shorter codes such as F205 are left to the prompt, because product names look the same (M365).
 */
const RECORD_NUMBER = /^[A-Za-z]{1,5}[-_#]?\d{5,}$/;

/** Keep plausible terms: 2-100 characters, not just digits / punctuation, not a record number. */
export function cleanTerm(raw: string): string | null {
  const term = raw.trim();
  const length = Array.from(term).length;
  if (length < 2 || length > 100) return null;
  if (/^[\d\s.,:/\-_%年月日時分秒]+$/.test(term)) return null;
  if (RECORD_NUMBER.test(term)) return null;
  return term;
}

/** Split ScreenLine texts into chunks of at most `maxChars` characters. */
export function chunkScreenText(texts: string[], maxChars: number = TERM_CHUNK_CHARS): string[] {
  const chunks: string[] = [];
  let current = '';
  for (const text of texts) {
    if (current.length > 0 && current.length + text.length + 1 > maxChars) {
      chunks.push(current);
      current = '';
    }
    current = current ? `${current}\n${text}` : text;
  }
  if (current) chunks.push(current);
  return chunks;
}

const defaultTermProvider: TermExtractionProvider = {
  async extractTerms(screenText: string): Promise<TermEntry[]> {
    const response = await getBedrock().send(
      new InvokeModelCommand({
        modelId: BEDROCK_MODEL_ID,
        contentType: 'application/json',
        accept: 'application/json',
        body: JSON.stringify({
          anthropic_version: 'bedrock-2023-05-31',
          // Up to 100 terms, each with a score and a short reason, must fit or the JSON is cut off.
          max_tokens: 8192,
          ...inferenceControlParams(BEDROCK_MODEL_ID),
          messages: [{ role: 'user', content: buildTermPrompt(screenText) }],
        }),
      })
    );
    const decoded = JSON.parse(new TextDecoder().decode(response.body)) as {
      content?: Array<{ type: string; text?: string }>;
    };
    const text = (decoded.content ?? [])
      .filter((block) => block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text ?? '')
      .join('\n');
    return parseTermEntries(text);
  },
};

export interface ExtractTermsInput {
  mediaFileId: string;
  jobId: string;
}

export interface ExtractTermsOutput {
  termCount: number;
  termExtractionFailed: boolean;
}

/**
 * Extract proper nouns / technical terms from the stored ScreenLines and store them
 * (with their display intervals) as ScreenTermSource items.
 * A model failure is reported through `termExtractionFailed`, never thrown (Requirement 5.7).
 */
export async function extractTerms(
  input: ExtractTermsInput,
  provider: TermExtractionProvider = defaultTermProvider
): Promise<ExtractTermsOutput> {
  const lines = await screenTextRepository.listScreenLines(input.mediaFileId, input.jobId);
  if (lines.length === 0) return { termCount: 0, termExtractionFailed: false };

  const chunks = chunkScreenText(lines.map((l) => l.text));
  const found = new Map<string, TermEntry>(); // termKey -> term (+ score)
  let failed = false;

  for (const chunk of chunks) {
    try {
      const terms = await provider.extractTerms(chunk);
      for (const raw of terms.slice(0, MAX_TERMS_PER_CHUNK)) {
        const entry: TermEntry = typeof raw === 'string' ? { term: raw } : raw;
        const term = cleanTerm(entry.term);
        if (!term) continue;
        const key = computeTermKey(term);
        const previous = found.get(key);
        if (!previous) {
          found.set(key, { ...entry, term });
        } else if (
          entry.familiarity !== undefined &&
          (previous.familiarity === undefined || entry.familiarity < previous.familiarity)
        ) {
          // The same term seen in another chunk: keep the lower score, so nothing is hidden on one optimistic answer.
          found.set(key, { ...previous, familiarity: entry.familiarity, reason: entry.reason });
        }
      }
    } catch (error: unknown) {
      failed = true;
      console.error(`Term extraction failed for a chunk (job ${input.jobId}):`, error);
    }
  }

  const sources: ScreenTermSource[] = [];
  for (const [termKey, { term, familiarity, reason }] of found) {
    const needle = normalizeForMatch(term);
    const matching = lines.filter((l) => normalizeForMatch(l.textKey).includes(needle));
    if (matching.length === 0) continue; // the model rewrote the text; not grounded on screen
    const intervals: TermInterval[] = matching
      .slice(0, MAX_INTERVALS_PER_TERM)
      .map((l) => ({ startSec: l.startSec, endSec: l.endSec }));
    sources.push({
      mediaFileId: input.mediaFileId,
      jobId: input.jobId,
      termKey,
      term,
      intervals,
      lineCount: matching.length,
      ...(familiarity !== undefined ? { familiarity } : {}),
      ...(reason ? { familiarityReason: reason } : {}),
    });
  }

  await screenTextRepository.putScreenTermSources(sources);
  return { termCount: sources.length, termExtractionFailed: failed };
}

// ============================================================
// Step 5: finalize
// ============================================================

export interface FinalizeInput {
  mediaFileId: string;
  jobId: string;
  mode: 'SUCCESS' | 'FAILURE';
  /** FAILURE: detailed error code (from the failed step's error name). */
  errorCode?: string;
  /** Run start as epoch milliseconds, or ... */
  startedAtMs?: number;
  /** ... as an ISO timestamp (what Step Functions passes: `$$.Execution.StartTime`). */
  startedAt?: string;
  stats?: Partial<ScreenTextStats>;
}

export interface FinalizeOutput {
  published: boolean;
}

/** Error names that are legitimate detailed codes; anything else becomes a generic failure. */
const KNOWN_FAILURE_CODES = new Set<string>([
  ERROR_CODES.SCREEN_TEXT_VIDEO_TOO_LONG,
  ERROR_CODES.SCREEN_TEXT_EXTRACTION_FAILED,
]);

/** Delete every object under an S3 prefix of the data bucket. */
async function deletePrefix(prefix: string): Promise<void> {
  const bucket = dataBucket();
  let token: string | undefined;
  do {
    const listed = await getS3().send(
      new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token })
    );
    const objects = (listed.Contents ?? []).flatMap((o) => (o.Key ? [{ Key: o.Key }] : []));
    if (objects.length > 0) {
      await getS3().send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: objects, Quiet: true } }));
    }
    token = listed.IsTruncated ? listed.NextContinuationToken : undefined;
  } while (token);
}

async function deleteJobObjects(mediaFileId: string, jobId: string): Promise<void> {
  await deletePrefix(jobPrefix(mediaFileId, jobId));
}

/** Delete all frames and intermediate OCR files of a media file (media deletion). */
export async function deleteMediaScreenTextObjects(mediaFileId: string): Promise<void> {
  await deletePrefix(`screen-text/${mediaFileId}/`);
}

/** CloudWatch Embedded Metric Format line (Requirement 15.2). */
function emitMetrics(stats: ScreenTextStats, outcome: 'SUCCESS' | 'FAILURE'): void {
  console.log(
    JSON.stringify({
      _aws: {
        Timestamp: Date.now(),
        CloudWatchMetrics: [
          {
            Namespace: 'TranscriptionReview/ScreenText',
            Dimensions: [['Outcome']],
            Metrics: [
              { Name: 'CandidateFrames', Unit: 'Count' },
              { Name: 'SelectedFrames', Unit: 'Count' },
              { Name: 'Thinned', Unit: 'Count' },
              { Name: 'ScreenLines', Unit: 'Count' },
              { Name: 'OcrFailedFrames', Unit: 'Count' },
              { Name: 'DurationSeconds', Unit: 'Seconds' },
            ],
          },
        ],
      },
      Outcome: outcome,
      CandidateFrames: stats.candidateFrames,
      SelectedFrames: stats.selectedFrames,
      Thinned: stats.thinned ? 1 : 0,
      ScreenLines: stats.lineCount,
      OcrFailedFrames: stats.ocrFailedFrames,
      DurationSeconds: stats.durationSeconds ?? 0,
    })
  );
}

function completeStats(partial: Partial<ScreenTextStats> | undefined, startedAtMs?: number): ScreenTextStats {
  return {
    candidateFrames: partial?.candidateFrames ?? 0,
    selectedFrames: partial?.selectedFrames ?? 0,
    thinned: partial?.thinned ?? false,
    ocrFailedFrames: partial?.ocrFailedFrames ?? 0,
    lineCount: partial?.lineCount ?? 0,
    termCount: partial?.termCount ?? 0,
    termExtractionFailed: partial?.termExtractionFailed ?? false,
    durationSeconds: startedAtMs ? Math.round((Date.now() - startedAtMs) / 1000) : undefined,
  };
}

/**
 * Close the run.
 *
 * SUCCESS: publish this generation (readers switch to it), delete the superseded
 *   generation, and drop the unapproved term candidates of the linked session so
 *   they are rebuilt from the new extraction (Requirement 15.4).
 * FAILURE: record FAILED (the previously published generation stays readable) and
 *   remove this run's partial output.
 * Either way the frames and intermediate OCR files are deleted (Requirements 4.1, 4.2).
 * A stale run or a deleted media file publishes nothing and cleans up after itself.
 */
export async function finalize(input: FinalizeInput): Promise<FinalizeOutput> {
  const { mediaFileId, jobId } = input;
  const parsedStart = input.startedAt ? Date.parse(input.startedAt) : Number.NaN;
  const startedAtMs = input.startedAtMs ?? (Number.isFinite(parsedStart) ? parsedStart : undefined);
  const stats = completeStats(input.stats, startedAtMs);

  try {
    if (input.mode === 'SUCCESS') {
      const result = await mediaFileRepository.publishScreenTextGeneration(mediaFileId, jobId, stats);
      if (!result.published) {
        // Stale run or media deleted meanwhile: discard what this run wrote (Requirement 13.6).
        await screenTextRepository.deleteScreenTextGeneration(mediaFileId, jobId);
        return { published: false };
      }
      // Drop every other generation (the superseded one and any leftovers of failed runs).
      await screenTextRepository.deleteScreenTextGenerations(mediaFileId, jobId);
      if (result.previousActiveJobId) {
        // A re-extraction replaces the unapproved candidates; approved ones are kept.
        const media = await mediaFileRepository.getById(mediaFileId);
        if (media?.sessionId) {
          await screenTermRepository.deleteScreenTerms(media.sessionId, ['CANDIDATE', 'REJECTED']);
        }
      }
      emitMetrics(stats, 'SUCCESS');
      return { published: true };
    }

    const errorCode =
      input.errorCode && KNOWN_FAILURE_CODES.has(input.errorCode)
        ? input.errorCode
        : ERROR_CODES.SCREEN_TEXT_EXTRACTION_FAILED;
    await mediaFileRepository.failScreenTextJob(mediaFileId, jobId, errorCode, stats);
    // Keep the previously published generation; remove only this run's partial output.
    await screenTextRepository.deleteScreenTextGeneration(mediaFileId, jobId);
    emitMetrics(stats, 'FAILURE');
    return { published: false };
  } finally {
    await deleteJobObjects(mediaFileId, jobId);
  }
}

