import { createHash } from 'node:crypto';
import { InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';
import { inferenceControlParams } from '../utils/bedrock-model-features.js';
import {
  BEDROCK_MODEL_ID,
  CORRECTION_TARGET_INSTRUCTION,
  FILLER_AND_MEANING_INSTRUCTION,
  getBedrockClient,
  loadGlossaryTerms,
  resolveEligibleTeams,
} from './suggestion-service.js';
import {
  listDraftTargetSegments,
  saveSegmentDraft,
  markSegmentDraftChecked,
  type DraftTargetSegment,
} from '../repositories/segment-repository.js';
import {
  finishDraftJob,
  getDraftJob,
  tryAcquireDraftJob,
  type DraftJobStatus,
} from '../repositories/draft-job-repository.js';
import { getUserById } from '../repositories/user-repository.js';
import type { AuthUser } from '../utils/auth-middleware.js';
import { buildGlossarySection, selectGlossaryTerms } from '../utils/suggestion-screen-context.js';
import type { GlossaryTerm } from '../types/screen-text.js';

/*
 * AI draft generation for a whole session (design.md §4).
 *
 * A draft is NOT a Correction: this module only writes draft attributes on
 * Segment items and the DRAFTJOB record. It never creates Correction records.
 */

// --- Provisional defaults (design.md §9.2; tune from dev measurements) ---
/** Segments per Bedrock call. */
export const DEFAULT_DRAFT_BATCH_SIZE = 30;
/** Concurrent Bedrock batch calls. */
export const DEFAULT_DRAFT_CONCURRENCY = 3;
/** A draft shorter than this share of the original length is discarded. */
export const DEFAULT_DRAFT_MIN_LENGTH_RATIO = 0.3;
/** A draft longer than this share of the original length is discarded. */
export const DEFAULT_DRAFT_MAX_LENGTH_RATIO = 1.5;
/** Glossary terms included per batch prompt (separate from the single-segment cap). */
export const DEFAULT_DRAFT_BATCH_GLOSSARY_MAX_TERMS = 50;
/** Prompt version stored with each draft; bump to invalidate drafts from older prompts. */
export const DEFAULT_DRAFT_PROMPT_VERSION = 'v1';
/**
 * A RUNNING record older than this is treated as a crashed run. Lambda timeout
 * (900 s) + margin, and shorter than the queue visibility timeout (960 s), so the
 * lease has expired by the time SQS redelivers the message of a crashed run.
 */
export const DRAFT_JOB_LEASE_MS = 930 * 1000;
/** Parallel DynamoDB updates while storing drafts. */
const SAVE_CONCURRENCY = 10;
/** Output token ceiling for one batch response. */
const BATCH_MAX_TOKENS = 8000;
/** Hex characters of the SHA-256 kept as draftBaseHash. */
const BASE_HASH_LENGTH = 16;
/** Attempts per batch (first call + one retry on failure or unparsable output). */
const BATCH_ATTEMPTS = 2;

export interface DraftConfig {
  batchSize: number;
  concurrency: number;
  minLengthRatio: number;
  maxLengthRatio: number;
  batchGlossaryMaxTerms: number;
  promptVersion: string;
}

function readNumber(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= min && value <= max ? value : fallback;
}

/** Read the tunable values from the environment, falling back to the defaults. */
export function getDraftConfig(env: NodeJS.ProcessEnv = process.env): DraftConfig {
  return {
    batchSize: Math.floor(readNumber(env['DRAFT_BATCH_SIZE'], DEFAULT_DRAFT_BATCH_SIZE, 1, 200)),
    concurrency: Math.floor(readNumber(env['DRAFT_CONCURRENCY'], DEFAULT_DRAFT_CONCURRENCY, 1, 10)),
    minLengthRatio: readNumber(env['DRAFT_MIN_LENGTH_RATIO'], DEFAULT_DRAFT_MIN_LENGTH_RATIO, 0, 1),
    maxLengthRatio: readNumber(env['DRAFT_MAX_LENGTH_RATIO'], DEFAULT_DRAFT_MAX_LENGTH_RATIO, 1, 10),
    batchGlossaryMaxTerms: Math.floor(
      readNumber(env['DRAFT_BATCH_GLOSSARY_MAX_TERMS'], DEFAULT_DRAFT_BATCH_GLOSSARY_MAX_TERMS, 1, 500)
    ),
    promptVersion: env['DRAFT_PROMPT_VERSION']?.trim() || DEFAULT_DRAFT_PROMPT_VERSION,
  };
}

/** SHA-256 of the original text, truncated. Stored as draftBaseHash and compared on read. */
export function hashOriginalText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, BASE_HASH_LENGTH);
}

/**
 * Pick the segments that still need a draft (design.md §4.1): non-empty text and
 * no draft or "checked, no draft" marker for the same prompt version and
 * original-text hash.
 */
export function selectDraftTargets(
  segments: readonly DraftTargetSegment[],
  promptVersion: string
): { targets: DraftTargetSegment[]; skipped: number } {
  const targets: DraftTargetSegment[] = [];
  let skipped = 0;
  for (const segment of segments) {
    if (segment.originalText.trim() === '') continue;
    if (
      segment.draftVersion === promptVersion &&
      segment.draftBaseHash === hashOriginalText(segment.originalText)
    ) {
      skipped += 1;
      continue;
    }
    targets.push(segment);
  }
  return { targets, skipped };
}

/** Split into time-ordered batches (input is already in time order). */
export function chunkSegments<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/** Build the batch prompt. The instruction text is shared with the single-segment prompt. */
export function buildBatchPrompt(
  batch: readonly Pick<DraftTargetSegment, 'segmentId' | 'originalText'>[],
  glossarySection = ''
): string {
  const input = JSON.stringify(
    batch.map((segment) => ({ id: segment.segmentId, text: segment.originalText.trim() }))
  );
  const glossaryBlock = glossarySection ? `\n\n${glossarySection}` : '';
  return (
    '以下は音声の文字起こし結果のセグメントを時間順に並べたJSON配列です。前後のセグメントは文脈として参照してください。' +
    `各セグメントについて、${CORRECTION_TARGET_INSTRUCTION}した結果を出力してください。` +
    `全てのセグメントで、${FILLER_AND_MEANING_INSTRUCTION}` +
    '修正の必要がないセグメントは出力に含めないでください（修正したセグメントだけを出力します）。修正したセグメントが1つもない場合は [] だけを出力してください。' +
    '出力は [{"id":"入力のid","text":"修正後のテキスト"}] の形式のJSON配列のみとし、説明やコードブロックは付けないでください。' +
    'idは入力のものをそのまま使ってください。' +
    `${glossaryBlock}\n\n入力: ${input}`
  );
}

/**
 * Parse the batch response into id -> text. Only the segments the model changed
 * are present; a segment that is absent from the response is treated as unchanged.
 * @returns null when the output is not a JSON array of {id, text} or contains an
 *          id that is not part of the batch (the caller retries the batch).
 */
export function parseBatchResponse(
  responseText: string,
  batch: readonly Pick<DraftTargetSegment, 'segmentId'>[]
): Map<string, string> | null {
  const start = responseText.indexOf('[');
  const end = responseText.lastIndexOf(']');
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(responseText.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const knownIds = new Set(batch.map((segment) => segment.segmentId));
  const result = new Map<string, string>();
  for (const entry of parsed) {
    if (typeof entry !== 'object' || entry === null) return null;
    const { id, text } = entry as { id?: unknown; text?: unknown };
    if (typeof id !== 'string' || typeof text !== 'string' || !knownIds.has(id)) return null;
    result.set(id, text);
  }
  return result;
}

/** Why a draft was not stored. */
export type DraftDiscardReason = 'unchanged' | 'empty' | 'lengthRatio';
export type DraftDiscardCounts = Record<DraftDiscardReason, number>;
/**
 * Check one draft (design.md §4.4).
 * @returns the text to store, or the reason it must be discarded.
 */
export function checkDraft(
  originalText: string,
  draft: string,
  config: Pick<DraftConfig, 'minLengthRatio' | 'maxLengthRatio'>
): { text: string } | { reason: DraftDiscardReason } {
  const original = originalText.trim();
  const candidate = draft.trim();
  if (candidate === '') return { reason: 'empty' };
  if (candidate === original) return { reason: 'unchanged' };
  const ratio = candidate.length / original.length;
  if (ratio < config.minLengthRatio || ratio > config.maxLengthRatio) return { reason: 'lengthRatio' };
  return { text: candidate };
}
/**
 * Validate one draft (design.md §4.4).
 * @returns the text to store, or null when the draft must be discarded.
 */
export function validateDraft(
  originalText: string,
  draft: string,
  config: Pick<DraftConfig, 'minLengthRatio' | 'maxLengthRatio'>
): string | null {
  const checked = checkDraft(originalText, draft, config);
  return 'text' in checked ? checked.text : null;
}
/** Sends one prompt to the model and returns the text output. */
export interface DraftModelProvider {
  generate(prompt: string): Promise<string>;
}

export const defaultDraftModelProvider: DraftModelProvider = {
  async generate(prompt: string): Promise<string> {
    const response = await getBedrockClient().send(
      new InvokeModelCommand({
        modelId: BEDROCK_MODEL_ID,
        contentType: 'application/json',
        accept: 'application/json',
        body: JSON.stringify({
          anthropic_version: 'bedrock-2023-05-31',
          max_tokens: BATCH_MAX_TOKENS,
          ...inferenceControlParams(BEDROCK_MODEL_ID),
          messages: [{ role: 'user', content: prompt }],
        }),
      })
    );
    const parsed = JSON.parse(new TextDecoder().decode(response.body)) as {
      content?: Array<{ type: string; text?: string }>;
    };
    return (parsed.content ?? [])
      .filter((block) => block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text ?? '')
      .join('\n');
  },
};

/**
 * Resolve the glossary terms for a run (design.md §4.3): EligibleTeams computed
 * for the user who started the transcription job (ADMIN => all session teams).
 * Best-effort: any failure means "no glossary".
 */
export async function loadDraftGlossaryTerms(
  sessionId: string,
  startedBy: string
): Promise<GlossaryTerm[]> {
  try {
    const record = await getUserById(startedBy);
    if (!record) return [];
    const user: AuthUser = {
      userId: record.userId,
      email: record.email,
      displayName: record.displayName,
      role: record.role,
    };
    const teamIds = await resolveEligibleTeams(sessionId, user);
    if (teamIds.length === 0) return [];
    const lists = await Promise.all(teamIds.map((teamId) => loadGlossaryTerms(teamId)));
    return lists.flat();
  } catch (error: unknown) {
    console.error(`Draft glossary resolution failed for session ${sessionId}:`, error);
    return [];
  }
}

async function mapLimit<T>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<void>
): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      await fn(items[index] as T);
    }
  });
  await Promise.all(workers);
}

function emptyDiscardCounts(): DraftDiscardCounts {
  return { unchanged: 0, empty: 0, lengthRatio: 0 };
}
export interface GenerateDraftsParams {
  sessionId: string;
  /** userId of the user who started the transcription job (job.startedBy). */
  startedBy: string;
  provider?: DraftModelProvider;
  config?: DraftConfig;
  /** Epoch ms after which no new batch is started (the run ends PARTIAL). */
  deadline?: number;
  now?: () => Date;
}

export interface GenerateDraftsResult {
  /** SKIPPED: already COMPLETED. BUSY: another live run holds the lease (retry later). */
  status: DraftJobStatus | 'SKIPPED' | 'BUSY';
  generated: number;
  failed: number;
  skipped: number;
  /** Segments that got no draft: unchanged by the model, or discarded by validation. */
  discarded: number;
  /** Breakdown of `discarded` by reason. */
  discardedByReason: DraftDiscardCounts;
}

/**
 * Generate drafts for every segment of a session that has none yet.
 * Idempotent: segments with a current draft are not sent to the model again, and
 * a concurrent or completed run makes this a no-op. The caller (SQS handler)
 * should treat PARTIAL / FAILED as a failure so the message is redelivered.
 */
export async function generateDraftSuggestions(
  params: GenerateDraftsParams
): Promise<GenerateDraftsResult> {
  const { sessionId, startedBy } = params;
  const provider = params.provider ?? defaultDraftModelProvider;
  const config = params.config ?? getDraftConfig();
  const now = params.now ?? (() => new Date());

  const acquired = await tryAcquireDraftJob({ sessionId, now: now(), leaseMs: DRAFT_JOB_LEASE_MS });
  if (!acquired) {
    const existing = await getDraftJob(sessionId);
    const status = existing?.status === 'RUNNING' ? 'BUSY' : 'SKIPPED';
    return { status, generated: 0, failed: 0, skipped: 0, discarded: 0, discardedByReason: emptyDiscardCounts() };
  }

  let generated = 0;
  let failed = 0;
  let discarded = 0;
  const discardedByReason = emptyDiscardCounts();
  let skipped = 0;
  try {
    const segments = await listDraftTargetSegments(sessionId);
    const selection = selectDraftTargets(segments, config.promptVersion);
    skipped = selection.skipped;
    const batches = chunkSegments(selection.targets, config.batchSize);
    const glossaryTerms =
      batches.length > 0 ? await loadDraftGlossaryTerms(sessionId, startedBy) : [];

    await mapLimit(batches, config.concurrency, async (batch) => {
      if (params.deadline !== undefined && now().getTime() > params.deadline) {
        failed += batch.length;
        return;
      }
      const relevantText = batch.map((segment) => segment.originalText).join('\n');
      const glossarySection = buildGlossarySection(
        selectGlossaryTerms(glossaryTerms, relevantText, config.batchGlossaryMaxTerms)
      );
      const prompt = buildBatchPrompt(batch, glossarySection);

      let drafts: Map<string, string> | null = null;
      for (let attempt = 0; attempt < BATCH_ATTEMPTS && drafts === null; attempt += 1) {
        try {
          drafts = parseBatchResponse(await provider.generate(prompt), batch);
        } catch (error: unknown) {
          console.error(`Draft batch call failed for session ${sessionId}:`, error);
        }
      }
      if (drafts === null) {
        failed += batch.length;
        return;
      }

      const toSave: Array<{ segment: DraftTargetSegment; text: string }> = [];
      const toMarkChecked: DraftTargetSegment[] = [];
      for (const segment of batch) {
        const raw = drafts.get(segment.segmentId);
        // A segment missing from the response was left unchanged by the model.
        const checked =
          raw === undefined
            ? ({ reason: 'unchanged' } as const)
            : checkDraft(segment.originalText, raw, config);
        if ('reason' in checked) {
          discarded += 1;
          discardedByReason[checked.reason] += 1;
          toMarkChecked.push(segment);
        } else {
          toSave.push({ segment, text: checked.text });
        }
      }
      // Segments that got no draft are recorded as checked so a retry does not send
      // them to the model again. A failed batch is not recorded (it is retried).
      await mapLimit(toMarkChecked, SAVE_CONCURRENCY, async (segment) => {
        await markSegmentDraftChecked({
          sessionId,
          sk: segment.sk,
          draftBaseHash: hashOriginalText(segment.originalText),
          draftVersion: config.promptVersion,
          draftGeneratedAt: now().toISOString(),
        });
      });
      await mapLimit(toSave, SAVE_CONCURRENCY, async ({ segment, text }) => {
        const saved = await saveSegmentDraft({
          sessionId,
          sk: segment.sk,
          draftText: text,
          draftBaseHash: hashOriginalText(segment.originalText),
          draftVersion: config.promptVersion,
          draftGeneratedAt: now().toISOString(),
        });
        if (saved) generated += 1;
      });
    });
  } catch (error: unknown) {
    await finishDraftJob({
      sessionId,
      status: 'FAILED',
      generatedCount: generated,
      failedCount: failed,
      skippedCount: skipped,
      now: now(),
    }).catch((finishError: unknown) => {
      console.error(`Failed to record FAILED draft job for session ${sessionId}:`, finishError);
    });
    throw error;
  }

  const status: DraftJobStatus =
    failed === 0 ? 'COMPLETED' : generated > 0 || skipped > 0 ? 'PARTIAL' : 'FAILED';
  await finishDraftJob({
    sessionId,
    status,
    generatedCount: generated,
    failedCount: failed,
    skippedCount: skipped,
    now: now(),
  });
  console.log(
    JSON.stringify({
      msg: 'draft-generation-finished',
      sessionId,
      status,
      generated,
      failed,
      skipped,
      discarded,
      discardedByReason,
    })
  );
  return { status, generated, failed, skipped, discarded, discardedByReason };
}
