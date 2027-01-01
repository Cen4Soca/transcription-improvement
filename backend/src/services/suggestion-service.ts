import {
  BedrockRuntimeClient,
  InvokeModelCommand,
} from '@aws-sdk/client-bedrock-runtime';
import {
  ComprehendClient,
  DetectKeyPhrasesCommand,
  DetectEntitiesCommand,
  type LanguageCode,
} from '@aws-sdk/client-comprehend';
import { TABLE_NAME } from '../utils/dynamodb-client.js';
import { queryAllItems } from '../utils/dynamodb-batch.js';
import { resolveBedrockRegion } from '../utils/bedrock-region.js';
import { inferenceControlParams } from '../utils/bedrock-model-features.js';
import {
  getSessionSegments,
  type SegmentSummary,
} from '../repositories/segment-repository.js';
import { getSessionById } from '../repositories/session-repository.js';
import * as mediaFileRepository from '../repositories/media-file-repository.js';
import * as screenTextRepository from '../repositories/screen-text-repository.js';
import * as glossaryRepository from '../repositories/glossary-repository.js';
import { getTeamIdsForSession } from '../repositories/team-repository.js';
import { getUserTeamIds } from './access-control-service.js';
import { resolveMediaFileIdForSession } from './screen-text-service.js';
import { isAdmin, type AuthUser } from '../utils/auth-middleware.js';
import { computeEligibleTeams } from '../utils/eligible-teams.js';
import { getScreenTextConfig } from '../utils/screen-text-config.js';
import { findDemonstratives, type DemonstrativeMatch } from '../utils/demonstrative-detection.js';
import {
  applyAnnotations,
  buildReferencePrompt,
  MAX_REFERENCE_TARGETS,
  parseReferenceResponse,
  validateResolutions,
  type RawReferenceResolution,
  type ReferenceMaterial,
} from '../utils/reference-resolution.js';
import {
  buildGlossarySection,
  buildScreenTextSection,
  selectGlossaryTerms,
  selectScreenLines,
} from '../utils/suggestion-screen-context.js';
import type { GlossaryTerm, ScreenLine } from '../types/screen-text.js';

/**
 * Suggestion source types indicating where a candidate originated.
 */
export type SuggestionSource = 'history' | 'bedrock' | 'comprehend' | 'screen-reference';

/** A demonstrative and the on-screen term it was resolved to (shown to the reviewer as the evidence). */
export interface ReferenceAnnotation {
  surface: string;
  term: string;
}

/**
 * A single suggestion candidate with text and source information.
 */
export interface SuggestionCandidate {
  text: string;
  source: SuggestionSource;
  /** Only for `screen-reference` candidates: what was appended to which demonstrative. */
  annotations?: ReferenceAnnotation[];
}

/**
 * Result of the suggestion generation process.
 */
export interface SuggestionResult {
  suggestions: SuggestionCandidate[];
  hasExternalApiError: boolean;
  /** What the prompt drew on beyond the transcript (shown in the UI, Requirement 6.10). */
  evidence?: SuggestionEvidence;
}

/** Which extra context sources were included in the prompt. */
export interface SuggestionEvidence {
  screenText: boolean;
  glossary: boolean;
}

/** Context string for the prompt plus the sources it contains. */
export interface SuggestionContext {
  context: string;
  evidence: SuggestionEvidence;
  /** The screen text and glossary terms that went into `context` (grounding for demonstrative resolution). */
  referenceMaterial: ReferenceMaterial;
}

/**
 * Interface for the demonstrative-resolution provider (Bedrock).
 * Returns the raw model answers; validation happens in the service.
 * Mock-friendly for testing.
 */
export interface ReferenceResolutionProvider {
  resolve(params: {
    text: string;
    context: string;
    matches: readonly DemonstrativeMatch[];
  }): Promise<RawReferenceResolution[]>;
}

/**
 * Interface for Bedrock (Claude) suggestion provider.
 * Mock-friendly for testing.
 */
export interface BedrockSuggestionProvider {
  getSuggestions(originalText: string, context?: string): Promise<SuggestionCandidate[]>;
}

/**
 * Interface for Comprehend suggestion provider.
 * Mock-friendly for testing.
 */
export interface ComprehendSuggestionProvider {
  getSuggestions(originalText: string): Promise<SuggestionCandidate[]>;
}

const MAX_SUGGESTIONS = 5;

/**
 * Merge suggestion candidates from multiple sources with priority ordering.
 * Priority: CorrectionHistory → Bedrock → Comprehend
 * Deduplicates by normalized text content (trimmed, case-sensitive).
 *
 * @param historyCandidates - Candidates from past correction history
 * @param bedrockCandidates - Candidates from Bedrock (Claude)
 * @param comprehendCandidates - Candidates from Comprehend
 * @param referenceCandidates - Demonstrative resolutions; ranked right after the history
 * @returns Merged and deduplicated candidates in priority order
 */
export function mergeSuggestions(
  historyCandidates: SuggestionCandidate[],
  bedrockCandidates: SuggestionCandidate[],
  comprehendCandidates: SuggestionCandidate[],
  referenceCandidates: SuggestionCandidate[] = []
): SuggestionCandidate[] {
  const seen = new Set<string>();
  const merged: SuggestionCandidate[] = [];

  const addCandidates = (candidates: SuggestionCandidate[]) => {
    for (const candidate of candidates) {
      const normalizedText = candidate.text.trim();
      if (normalizedText === '') continue;
      if (!seen.has(normalizedText)) {
        seen.add(normalizedText);
        // Spread keeps optional fields such as `annotations`.
        merged.push({ ...candidate, text: normalizedText });
      }
    }
  };

  addCandidates(historyCandidates);
  addCandidates(referenceCandidates);
  addCandidates(bedrockCandidates);
  addCandidates(comprehendCandidates);

  return merged;
}

/**
 * Limit the number of suggestion candidates to a maximum count.
 *
 * @param candidates - Full list of candidates
 * @param max - Maximum number of candidates to return
 * @returns Truncated list of candidates
 */
export function limitSuggestions(
  candidates: SuggestionCandidate[],
  max: number = MAX_SUGGESTIONS
): SuggestionCandidate[] {
  return candidates.slice(0, max);
}

/**
 * Query CorrectionHistory from DynamoDB for past corrections on the same segment.
 * Returns unique afterText values as history-based suggestion candidates.
 */
async function getCorrectionHistoryCandidates(
  segmentId: string
): Promise<SuggestionCandidate[]> {
  const items = await queryAllItems({
    TableName: TABLE_NAME,
    IndexName: 'GSI1',
    KeyConditionExpression: 'GSI1PK = :gsi1pk AND begins_with(GSI1SK, :prefix)',
    ExpressionAttributeValues: {
      ':gsi1pk': `SEGMENT#${segmentId}`,
      ':prefix': 'CORRECTION#',
    },
    ScanIndexForward: false,
  });

  const seen = new Set<string>();
  const candidates: SuggestionCandidate[] = [];

  for (const item of items) {
    const afterText = (item['afterText'] as string) ?? '';
    const trimmed = afterText.trim();
    if (trimmed !== '' && !seen.has(trimmed)) {
      seen.add(trimmed);
      candidates.push({ text: trimmed, source: 'history' });
    }
  }

  return candidates;
}

// --- External API configuration ---

/**
 * Bedrock model ID used for suggestion generation.
 *
 * Defaults to the JP cross-region inference profile for Claude Haiku 4.5.
 * In ap-northeast-1 (Tokyo), Anthropic foundation models only support the
 * INFERENCE_PROFILE inference type — invoking a bare foundation-model ID fails
 * with a ValidationException ("on-demand throughput isn't supported"). The
 * older Claude 3 / 3.5 profiles are now Legacy/EOL in this account, so Haiku
 * 4.5 is the current fast, cost-effective choice that is actually enabled.
 * Must match the model ID granted in infra (`api-stack.ts` / `bedrock-comprehend.ts`).
 */
export const BEDROCK_MODEL_ID =
  process.env.BEDROCK_MODEL_ID ?? 'jp.anthropic.claude-haiku-4-5-20251001-v1:0';

/** Comprehend language code for the transcription domain (Japanese). */
const COMPREHEND_LANGUAGE_CODE: LanguageCode =
  (process.env.COMPREHEND_LANGUAGE_CODE as LanguageCode) ?? 'ja';

/** Max suggestions requested from Bedrock in a single prompt. */
const BEDROCK_MAX_CANDIDATES = 3;

/**
 * Maximum total length (characters) of the surrounding-segment context injected
 * into the Bedrock prompt. Bounds prompt size / cost. Mirrors the 2000-char cap
 * used by session-name-suggestion-service's MAX_TRANSCRIPT_LENGTH.
 */
const MAX_CONTEXT_LENGTH = 2000;

/**
 * Japanese correction instructions shared by the single-segment prompt
 * (buildBedrockPrompt) and the batch draft prompt (draft-suggestion-service),
 * so both stay in sync.
 */
/** What to correct: mis-conversions and typos. */
export const CORRECTION_TARGET_INSTRUCTION = '誤変換や誤字脱字を修正';
/**
 * Filler removal and meaning preservation. Applies to every output. The example
 * anchors the expected behavior: fillers and the punctuation left around them are dropped.
 */
export const FILLER_AND_MEANING_INSTRUCTION =
  '「えー」「えーと」「えっと」「あのー」「そのー」などのフィラー（言い淀み）と、文頭の短い間投詞「あ、」「あの、」は削除してください。' +
  '例: 「えー、これから会議を、えっと始めます」→「これから会議を始めます」。' +
  '文中で意味を持つ「なんか」「まあ」は削除しないでください。' +
  'フィラー以外の語句は意味を変えないでください。' +
  '音声を聞かないと確認できない数字や固有名詞は、推測で補ったり変更したりしないでください。';
/** Marker appended to the target segment line so Claude can locate the segment under review. */
const TARGET_SEGMENT_MARKER = '  ← 修正対象のセグメント';

// --- Lazily-initialized AWS SDK clients (reused across warm invocations) ---

let bedrockClient: BedrockRuntimeClient | undefined;
let comprehendClient: ComprehendClient | undefined;

export function getBedrockClient(): BedrockRuntimeClient {
  if (!bedrockClient) {
    // Target the Bedrock endpoint in the inference profile's source region
    // (e.g. eu-central-1 for an `eu.` profile). Falls back to the SDK default
    // (Lambda execution region) when the model ID has no supported geo prefix.
    const region = resolveBedrockRegion(BEDROCK_MODEL_ID);
    bedrockClient = new BedrockRuntimeClient(region ? { region } : {});
  }
  return bedrockClient;
}

function getComprehendClient(): ComprehendClient {
  if (!comprehendClient) {
    comprehendClient = new ComprehendClient({});
  }
  return comprehendClient;
}

/**
 * Shape of the Anthropic Messages API response returned via Bedrock InvokeModel.
 */
interface BedrockClaudeResponse {
  content?: Array<{ type: string; text?: string }>;
}

/**
 * Format a single segment as a context line: "[話者ラベル] テキスト".
 * When the segment has no speaker label, the bracket prefix is omitted.
 */
function formatSegmentLine(segment: SegmentSummary): string {
  const label = segment.speakerLabel?.trim();
  const text = segment.originalText.trim();
  return label ? `[${label}] ${text}` : text;
}

/**
 * Merge a session's master speaker-label list with the labels derived from its
 * segments, preserving first-appearance order and removing duplicates/empties.
 *
 * This mirrors the review UI, which shows the UNION of ReviewSession.speakerLabels
 * and each Segment.speakerLabel.
 *
 * @param masterLabels - ReviewSession.speakerLabels (may be undefined).
 * @param segments - Session segments whose speakerLabel values are also included.
 * @returns Distinct, non-empty labels in order of first appearance.
 */
export function unionSpeakerLabels(
  masterLabels: string[] | undefined,
  segments: SegmentSummary[]
): string[] {
  const seen = new Set<string>();
  const labels: string[] = [];
  const add = (raw: string | undefined) => {
    const label = raw?.trim();
    if (label && !seen.has(label)) {
      seen.add(label);
      labels.push(label);
    }
  };

  for (const label of masterLabels ?? []) {
    add(label);
  }
  for (const segment of segments) {
    add(segment.speakerLabel);
  }

  return labels;
}

/**
 * Select the segments surrounding the target, centered on the target and
 * expanding alternately forward/backward, while keeping the total formatted
 * length within `maxChars`.
 *
 * The target segment is always included (even if it alone exceeds the budget).
 * Output order matches the input order (startTime ascending). When the target
 * id is not present in `segments`, an empty array is returned.
 *
 * Pure function — no I/O.
 *
 * @param segments - All session segments in startTime order.
 * @param targetSegmentId - The segment currently under review.
 * @param maxChars - Total formatted-length budget (default MAX_CONTEXT_LENGTH).
 * @returns The selected segments in startTime order.
 */
export function selectSurroundingSegments(
  segments: SegmentSummary[],
  targetSegmentId: string,
  maxChars: number = MAX_CONTEXT_LENGTH
): SegmentSummary[] {
  const targetIndex = segments.findIndex((s) => s.segmentId === targetSegmentId);
  if (targetIndex === -1) {
    return [];
  }

  // Formatted length of a segment as it will appear in the context block.
  const lineLength = (segment: SegmentSummary, isTarget: boolean): number =>
    formatSegmentLine(segment).length + (isTarget ? TARGET_SEGMENT_MARKER.length : 0);

  // Track the inclusive window [lo, hi]. The target is always included first.
  const selectedIndices = new Set<number>([targetIndex]);
  let total = lineLength(segments[targetIndex], true);

  let before = targetIndex - 1;
  let after = targetIndex + 1;
  // Expand alternately: after, before, after, before... to stay balanced.
  let takeAfter = true;

  while (before >= 0 || after < segments.length) {
    const canAfter = after < segments.length;
    const canBefore = before >= 0;
    // Decide which side to try this round, respecting availability.
    const side = takeAfter ? (canAfter ? 'after' : 'before') : canBefore ? 'before' : 'after';

    if (side === 'after' && canAfter) {
      const cost = lineLength(segments[after], false);
      if (total + cost > maxChars) break;
      selectedIndices.add(after);
      total += cost;
      after += 1;
    } else if (side === 'before' && canBefore) {
      const cost = lineLength(segments[before], false);
      if (total + cost > maxChars) break;
      selectedIndices.add(before);
      total += cost;
      before -= 1;
    } else {
      break;
    }

    takeAfter = !takeAfter;
  }

  return segments.filter((_, index) => selectedIndices.has(index));
}

/**
 * Build the Japanese context string injected into the Bedrock prompt from the
 * session's speaker list and the selected surrounding segments.
 *
 * Layout:
 *   このセッションの話者: 話者A, 話者B
 *
 *   前後の文脈:
 *   [話者A] ...
 *   [話者B] ...   ← 修正対象のセグメント
 *
 * The speaker line is omitted when there are no labels. The target segment line
 * is marked so Claude can identify the segment under review. Returns an empty
 * string when there is nothing to show.
 *
 * Pure function — no I/O.
 */
export function buildSegmentContext(params: {
  speakerLabels: string[];
  surroundingSegments: SegmentSummary[];
  targetSegmentId: string;
}): string {
  const { speakerLabels, surroundingSegments, targetSegmentId } = params;

  const sections: string[] = [];

  if (speakerLabels.length > 0) {
    sections.push(`このセッションの話者: ${speakerLabels.join(', ')}`);
  }

  const lines = surroundingSegments
    .map((segment) => {
      const line = formatSegmentLine(segment);
      if (line.trim() === '') return '';
      return segment.segmentId === targetSegmentId ? `${line}${TARGET_SEGMENT_MARKER}` : line;
    })
    .filter((line) => line !== '');

  if (lines.length > 0) {
    sections.push(['前後の文脈:', ...lines].join('\n'));
  }

  return sections.join('\n\n');
}

// --- In-instance caches (design.md §10.4) ---

/** How long ScreenLines / glossary terms stay cached in a warm Lambda instance. */
const CONTEXT_CACHE_TTL_MS = 5 * 60 * 1000;

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const screenLinesCache = new Map<string, CacheEntry<ScreenLine[]>>();
const glossaryCache = new Map<string, CacheEntry<GlossaryTerm[]>>();

async function cached<T>(
  cache: Map<string, CacheEntry<T>>,
  key: string,
  load: () => Promise<T>
): Promise<T> {
  const hit = cache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.value;
  const value = await load();
  cache.set(key, { value, expiresAt: Date.now() + CONTEXT_CACHE_TTL_MS });
  return value;
}

/** Clear the in-instance caches (tests). */
export function clearSuggestionContextCaches(): void {
  screenLinesCache.clear();
  glossaryCache.clear();
}

/** Published ScreenLines of a media file; empty when none have been published. */
async function loadScreenLines(mediaFileId: string): Promise<ScreenLine[]> {
  return cached(screenLinesCache, mediaFileId, async () => {
    const media = await mediaFileRepository.getById(mediaFileId);
    if (!media?.screenTextActiveJobId) return [];
    return screenTextRepository.listScreenLines(mediaFileId, media.screenTextActiveJobId);
  });
}

export async function loadGlossaryTerms(teamId: string): Promise<GlossaryTerm[]> {
  return cached(glossaryCache, teamId, () => glossaryRepository.listGlossaryTerms(teamId));
}

/**
 * The teams whose glossary may be used for this session and user: the session's
 * assigned teams intersected with the user's teams (all assigned teams for ADMIN).
 * Without a user, no glossary is used.
 */
export async function resolveEligibleTeams(sessionId: string, user: AuthUser | undefined): Promise<string[]> {
  if (!user) return [];
  const admin = isAdmin(user);
  const [sessionTeamIds, userTeamIds] = await Promise.all([
    getTeamIdsForSession(sessionId),
    admin ? Promise.resolve([] as string[]) : getUserTeamIds(user.userId),
  ]);
  return computeEligibleTeams(sessionTeamIds, userTeamIds, admin);
}

/**
 * Fetch and assemble the context for a segment under review.
 *
 * Sections (each best-effort and independent; a failure drops only that section):
 * 1. Surrounding segments + speaker list (existing behaviour, <= 2,000 chars).
 * 2. On-screen text near the segment (<= SUGGESTION_SCREEN_CONTEXT_MAX_CHARS).
 * 3. Glossary terms of the EligibleTeams (<= SUGGESTION_GLOSSARY_MAX_TERMS).
 *
 * Never throws: on failure it logs to CloudWatch and returns what it has, so
 * suggestion generation falls back to the original text alone.
 *
 * @param sessionId - The session the segment belongs to.
 * @param segmentId - The segment under review.
 * @param user - The requesting user; needed to resolve the glossary. Omitted => no glossary.
 */
export async function getSuggestionContext(
  sessionId: string,
  segmentId: string,
  user?: AuthUser
): Promise<SuggestionContext> {
  const sections: string[] = [];
  const evidence: SuggestionEvidence = { screenText: false, glossary: false };
  let sessionMediaFileId: string | undefined;
  let segments: SegmentSummary[] = [];

  try {
    const [session, loadedSegments] = await Promise.all([
      getSessionById(sessionId),
      getSessionSegments(sessionId),
    ]);
    segments = loadedSegments;
    sessionMediaFileId = session?.mediaFileId;

    const speakerLabels = unionSpeakerLabels(session?.speakerLabels, segments);
    const surroundingSegments = selectSurroundingSegments(segments, segmentId);
    const base = buildSegmentContext({ speakerLabels, surroundingSegments, targetSegmentId: segmentId });
    if (base !== '') sections.push(base);
  } catch (error: unknown) {
    // Context is best-effort: log the real failure for diagnosability (same
    // policy as the Bedrock/Comprehend failure logs) and carry on without it.
    console.error(
      `getSuggestionContext failed for session ${sessionId} segment ${segmentId}:`,
      error
    );
  }

  const targetIndex = segments.findIndex((segment) => segment.segmentId === segmentId);
  const target = targetIndex >= 0 ? segments[targetIndex] : undefined;
  const config = getScreenTextConfig();
  let selectedScreenTexts: string[] = [];
  let selectedGlossaryTerms: string[] = [];

  // --- On-screen text ---
  if (target) {
    try {
      const mediaFileId = sessionMediaFileId ?? (await resolveMediaFileIdForSession(sessionId));
      if (mediaFileId) {
        const lines = await loadScreenLines(mediaFileId);
        const end = target.endTime ?? segments[targetIndex + 1]?.startTime ?? target.startTime;
        const selected = selectScreenLines(
          lines,
          { start: target.startTime, end: Math.max(end, target.startTime) },
          config.suggestionContextPaddingSeconds,
          config.suggestionScreenContextMaxChars
        );
        const section = buildScreenTextSection(selected);
        if (section !== '') {
          sections.push(section);
          evidence.screenText = true;
          selectedScreenTexts = selected.map((line) => line.text);
        }
      }
    } catch (error: unknown) {
      console.error(`Screen text context failed for session ${sessionId} segment ${segmentId}:`, error);
    }
  }

  // --- Glossary (EligibleTeams only) ---
  try {
    const eligibleTeamIds = await resolveEligibleTeams(sessionId, user);
    if (eligibleTeamIds.length > 0) {
      const termLists = await Promise.all(eligibleTeamIds.map((teamId) => loadGlossaryTerms(teamId)));
      const relevantText = [target?.originalText ?? '', ...selectedScreenTexts].join('\n');
      const selected = selectGlossaryTerms(
        termLists.flat(),
        relevantText,
        config.suggestionGlossaryMaxTerms
      );
      const section = buildGlossarySection(selected);
      if (section !== '') {
        sections.push(section);
        evidence.glossary = true;
        selectedGlossaryTerms = selected.map((glossaryTerm) => glossaryTerm.term);
      }
    }
  } catch (error: unknown) {
    console.error(`Glossary context failed for session ${sessionId} segment ${segmentId}:`, error);
  }

  return {
    context: sections.join('\n\n'),
    evidence,
    referenceMaterial: { screenTexts: selectedScreenTexts, glossaryTerms: selectedGlossaryTerms },
  };
}

/**
 * Build the Anthropic Messages API prompt for correction suggestions.
 * Instructs Claude to return one candidate per line with no extra commentary
 * so the response can be parsed deterministically.
 */
function buildBedrockPrompt(originalText: string, context?: string): string {
  const contextLine = context ? `\n周辺の文脈: ${context}` : '';
  return (
    '以下は音声の文字起こし結果の1セグメントです。' +
    `${CORRECTION_TARGET_INSTRUCTION}した候補を最大${BEDROCK_MAX_CANDIDATES}件提案してください。` +
    `全ての候補で、${FILLER_AND_MEANING_INSTRUCTION}` +
    '各候補は修正後のテキストのみを1行ずつ出力し、番号・記号・説明は付けないでください。' +
    `\n\n文字起こしテキスト: ${originalText}${contextLine}`
  );
}

/**
 * Parse Claude's line-delimited output into suggestion candidates.
 */
function parseBedrockCandidates(responseText: string): SuggestionCandidate[] {
  return responseText
    .split('\n')
    .map((line) => line.trim())
    // Strip common list markers (e.g. "1.", "- ", "・") the model may still add.
    .map((line) => line.replace(/^[\d]+[.)．、]\s*/, '').replace(/^[-*・]\s*/, '').trim())
    .filter((line) => line !== '')
    .slice(0, BEDROCK_MAX_CANDIDATES)
    .map((text) => ({ text, source: 'bedrock' as const }));
}

/**
 * Default Bedrock suggestion provider.
 * Calls Amazon Bedrock (Claude) via the InvokeModel API to generate text
 * correction suggestions for a transcription segment.
 */
export const defaultBedrockProvider: BedrockSuggestionProvider = {
  async getSuggestions(originalText: string, context?: string): Promise<SuggestionCandidate[]> {
    const trimmed = originalText.trim();
    if (trimmed === '') {
      return [];
    }

    const requestBody = {
      anthropic_version: 'bedrock-2023-05-31',
      max_tokens: 512,
      // Deterministic/efficient output via the control the model supports:
      // `temperature: 0` for Haiku 4.5, `output_config.effort: 'low'` for
      // Haiku 5.5 (which removed temperature). The two are mutually exclusive.
      ...inferenceControlParams(BEDROCK_MODEL_ID),
      messages: [
        {
          role: 'user',
          content: buildBedrockPrompt(trimmed, context),
        },
      ],
    };

    const response = await getBedrockClient().send(
      new InvokeModelCommand({
        modelId: BEDROCK_MODEL_ID,
        contentType: 'application/json',
        accept: 'application/json',
        body: JSON.stringify(requestBody),
      })
    );

    const decoded = new TextDecoder().decode(response.body);
    const parsed = JSON.parse(decoded) as BedrockClaudeResponse;

    const text = (parsed.content ?? [])
      .filter((block) => block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text ?? '')
      .join('\n');

    return parseBedrockCandidates(text);
  },
};

/**
 * Default demonstrative-resolution provider (Bedrock, same model and region as the
 * correction suggestions). Returns the model's answers unvalidated.
 */
const defaultReferenceProvider: ReferenceResolutionProvider = {
  async resolve({ text, context, matches }): Promise<RawReferenceResolution[]> {
    const response = await getBedrockClient().send(
      new InvokeModelCommand({
        modelId: BEDROCK_MODEL_ID,
        contentType: 'application/json',
        accept: 'application/json',
        body: JSON.stringify({
          anthropic_version: 'bedrock-2023-05-31',
          max_tokens: 512,
          ...inferenceControlParams(BEDROCK_MODEL_ID),
          messages: [{ role: 'user', content: buildReferencePrompt({ text, context, matches }) }],
        }),
      })
    );

    const parsed = JSON.parse(new TextDecoder().decode(response.body)) as BedrockClaudeResponse;
    const answer = (parsed.content ?? [])
      .filter((block) => block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text ?? '')
      .join('\n');
    return parseReferenceResponse(answer);
  },
};

/**
 * Build the demonstrative-resolution candidate for a segment (Requirements R1-R4).
 *
 * Returns [] — and never throws — when there is no on-screen text near the segment, no
 * demonstrative in the text, nothing survives validation, or the model call fails. A failure
 * is only logged: it must not affect the other suggestions.
 */
async function getReferenceCandidates(
  originalText: string,
  context: string,
  material: ReferenceMaterial,
  evidence: SuggestionEvidence,
  provider: ReferenceResolutionProvider
): Promise<SuggestionCandidate[]> {
  if (!evidence.screenText) return [];
  const matches = findDemonstratives(originalText).slice(0, MAX_REFERENCE_TARGETS);
  if (matches.length === 0) return [];

  try {
    const raw = await provider.resolve({ text: originalText, context, matches });
    const resolutions = validateResolutions(
      raw,
      matches,
      material,
      getScreenTextConfig().referenceMinConfidence
    );
    if (resolutions.length === 0) return [];

    const text = applyAnnotations(originalText, resolutions);
    if (text === originalText) return [];
    return [
      {
        text,
        source: 'screen-reference',
        annotations: resolutions.map(({ surface, term }) => ({ surface, term })),
      },
    ];
  } catch (error: unknown) {
    console.error(`Reference resolution failed (model ${BEDROCK_MODEL_ID}):`, error);
    return [];
  }
}

/**
 * Default Comprehend suggestion provider.
 * Uses Amazon Comprehend DetectKeyPhrases and DetectEntities to surface
 * key phrases and named entities from the segment. These act as
 * lower-priority correction candidates (e.g. proper nouns worth confirming).
 */
const defaultComprehendProvider: ComprehendSuggestionProvider = {
  async getSuggestions(originalText: string): Promise<SuggestionCandidate[]> {
    const trimmed = originalText.trim();
    if (trimmed === '') {
      return [];
    }

    const client = getComprehendClient();

    const [keyPhraseResult, entityResult] = await Promise.all([
      client.send(
        new DetectKeyPhrasesCommand({
          Text: trimmed,
          LanguageCode: COMPREHEND_LANGUAGE_CODE,
        })
      ),
      client.send(
        new DetectEntitiesCommand({
          Text: trimmed,
          LanguageCode: COMPREHEND_LANGUAGE_CODE,
        })
      ),
    ]);

    const seen = new Set<string>();
    const candidates: SuggestionCandidate[] = [];

    const addText = (raw: string | undefined) => {
      const text = (raw ?? '').trim();
      if (text !== '' && !seen.has(text)) {
        seen.add(text);
        candidates.push({ text, source: 'comprehend' });
      }
    };

    for (const phrase of keyPhraseResult.KeyPhrases ?? []) {
      addText(phrase.Text);
    }
    for (const entity of entityResult.Entities ?? []) {
      addText(entity.Text);
    }

    return candidates;
  },
};

/**
 * Generate suggestions for a segment by combining multiple sources.
 *
 * Flow:
 * 1. Query CorrectionHistory and assemble the surrounding-segment context in parallel
 * 2. Call Bedrock (with context) and Comprehend in parallel
 * 3. Merge results with priority: history → bedrock → comprehend
 * 4. Deduplicate and limit to max 5 candidates
 * 5. On external API failure, return history candidates + error flag
 *
 * @param sessionId - The session the segment belongs to (used to build context)
 * @param segmentId - The segment to generate suggestions for
 * @param originalText - The original text of the segment
 * @param user - The requesting user (resolves which team glossaries may be used)
 * @param bedrockProvider - Bedrock suggestion provider (injectable for testing)
 * @param comprehendProvider - Comprehend suggestion provider (injectable for testing)
 */
export async function generateSuggestions(
  sessionId: string,
  segmentId: string,
  originalText: string,
  user: AuthUser | undefined,
  bedrockProvider: BedrockSuggestionProvider = defaultBedrockProvider,
  comprehendProvider: ComprehendSuggestionProvider = defaultComprehendProvider,
  referenceProvider: ReferenceResolutionProvider = defaultReferenceProvider
): Promise<SuggestionResult> {
  // Step 1: Get history candidates and the surrounding-segment context in
  // parallel. Both must resolve before we can call Bedrock, since Bedrock's
  // prompt includes the context. getSuggestionContext never throws (it falls
  // back to an empty string), so it does not affect hasExternalApiError.
  const [historyCandidates, { context, evidence, referenceMaterial }] = await Promise.all([
    getCorrectionHistoryCandidates(segmentId),
    getSuggestionContext(sessionId, segmentId, user),
  ]);

  // Step 2: Call Bedrock (with context) and Comprehend in parallel
  let bedrockCandidates: SuggestionCandidate[] = [];
  let comprehendCandidates: SuggestionCandidate[] = [];
  let hasExternalApiError = false;

  // Demonstrative resolution runs alongside; it never rejects (failures are logged only)
  // and does not touch hasExternalApiError.
  const [[bedrockResult, comprehendResult], referenceCandidates] = await Promise.all([
    Promise.allSettled([
      bedrockProvider.getSuggestions(originalText, context || undefined),
      comprehendProvider.getSuggestions(originalText),
    ]),
    getReferenceCandidates(originalText, context, referenceMaterial, evidence, referenceProvider),
  ]);

  if (bedrockResult.status === 'fulfilled') {
    bedrockCandidates = bedrockResult.value;
  } else {
    hasExternalApiError = true;
    // Log the real failure (e.g. Bedrock AccessDenied / model not enabled /
    // ValidationException) to CloudWatch. The caller only sees the
    // hasExternalApiError flag, so without this the root cause is invisible.
    console.error(
      `Bedrock getSuggestions failed for segment ${segmentId} (model ${BEDROCK_MODEL_ID}):`,
      bedrockResult.reason
    );
  }

  if (comprehendResult.status === 'fulfilled') {
    comprehendCandidates = comprehendResult.value;
  } else {
    hasExternalApiError = true;
    // Log the real Comprehend failure (e.g. unsupported language, throttling)
    // to CloudWatch for the same diagnosability reason as above.
    console.error(
      `Comprehend getSuggestions failed for segment ${segmentId}:`,
      comprehendResult.reason
    );
  }

  // Step 3: Merge with priority ordering and deduplicate
  const merged = mergeSuggestions(
    historyCandidates,
    bedrockCandidates,
    comprehendCandidates,
    referenceCandidates
  );

  // Step 4: Limit to max candidates. A demonstrative resolution must not be pushed out by
  // the cut-off, so the others are limited to the room it leaves (it ranks after the history).
  const references = merged.filter((candidate) => candidate.source === 'screen-reference');
  const others = limitSuggestions(
    merged.filter((candidate) => candidate.source !== 'screen-reference'),
    MAX_SUGGESTIONS - references.length
  );
  const historyCount = others.filter((candidate) => candidate.source === 'history').length;
  const suggestions = [...others.slice(0, historyCount), ...references, ...others.slice(historyCount)];

  return { suggestions, hasExternalApiError, evidence };
}
