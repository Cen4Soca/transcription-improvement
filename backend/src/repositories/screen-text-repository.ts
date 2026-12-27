/**
 * Screen Text Repository
 *
 * DynamoDB access for ScreenLine and ScreenTermSource items, which live in the
 * media partition next to the MediaFile METADATA record.
 *
 * Key design (design.md §3):
 *   PK: MEDIA#{mediaFileId}
 *   SK: SCREENLINE#{jobId}#{startPad}#{hash8}     one line + its display interval
 *   SK: TERMSRC#{jobId}#{termKey}                 extracted term (before per-session state)
 *
 * Each pipeline run writes its own generation (`jobId`). Readers select the
 * published generation by prefix, so a re-run never exposes a half-written set.
 */
import { createHash } from 'node:crypto';
import { TABLE_NAME } from '../utils/dynamodb-client.js';
import { batchWriteAll, queryAllItems, type BatchWriteRequest } from '../utils/dynamodb-batch.js';
import { normalizeLineText } from '../utils/screen-line-aggregation.js';
import {
  SCREEN_TEXT_KEYS,
  SCREEN_LINE_ENTITY_TYPE,
  SCREEN_TERM_SOURCE_ENTITY_TYPE,
  type ScreenLine,
  type ScreenTermSource,
} from '../types/screen-text.js';

/** Deterministic 8-hex-character hash so a retried write targets the same item. */
export function computeLineHash(textKey: string, startSec: number): string {
  return createHash('sha1').update(`${textKey}|${startSec}`, 'utf8').digest('hex').slice(0, 8);
}

function lineToItem(line: ScreenLine): Record<string, unknown> {
  return {
    PK: SCREEN_TEXT_KEYS.mediaPk(line.mediaFileId),
    SK: SCREEN_TEXT_KEYS.lineSk(line.jobId, line.startSec, computeLineHash(line.textKey, line.startSec)),
    entityType: SCREEN_LINE_ENTITY_TYPE,
    mediaFileId: line.mediaFileId,
    jobId: line.jobId,
    text: line.text,
    startSec: line.startSec,
    endSec: line.endSec,
    confidence: line.confidence,
  };
}

function itemToLine(item: Record<string, unknown>): ScreenLine {
  const text = item['text'] as string;
  return {
    mediaFileId: item['mediaFileId'] as string,
    jobId: item['jobId'] as string,
    text,
    textKey: normalizeLineText(text),
    startSec: item['startSec'] as number,
    endSec: item['endSec'] as number,
    confidence: item['confidence'] as number,
  };
}

function termSourceToItem(source: ScreenTermSource): Record<string, unknown> {
  return {
    PK: SCREEN_TEXT_KEYS.mediaPk(source.mediaFileId),
    SK: SCREEN_TEXT_KEYS.termSourceSk(source.jobId, source.termKey),
    entityType: SCREEN_TERM_SOURCE_ENTITY_TYPE,
    mediaFileId: source.mediaFileId,
    jobId: source.jobId,
    termKey: source.termKey,
    term: source.term,
    intervals: source.intervals,
    lineCount: source.lineCount,
    ...(source.familiarity !== undefined ? { familiarity: source.familiarity } : {}),
    ...(source.familiarityReason ? { familiarityReason: source.familiarityReason } : {}),
  };
}

function itemToTermSource(item: Record<string, unknown>): ScreenTermSource {
  return {
    mediaFileId: item['mediaFileId'] as string,
    jobId: item['jobId'] as string,
    termKey: item['termKey'] as string,
    term: item['term'] as string,
    intervals: (item['intervals'] as ScreenTermSource['intervals'] | undefined) ?? [],
    lineCount: (item['lineCount'] as number | undefined) ?? 0,
    ...(typeof item['familiarity'] === 'number' ? { familiarity: item['familiarity'] } : {}),
    ...(typeof item['familiarityReason'] === 'string' ? { familiarityReason: item['familiarityReason'] } : {}),
  };
}

/** Write ScreenLines (idempotent: the key is derived from the content). */
export async function putScreenLines(lines: ScreenLine[]): Promise<void> {
  await batchWriteAll(lines.map((line) => ({ PutRequest: { Item: lineToItem(line) } })));
}

/** All ScreenLines of one generation, in time order (the SK sorts by start time). */
export async function listScreenLines(mediaFileId: string, jobId: string): Promise<ScreenLine[]> {
  const items = await queryAllItems({
    TableName: TABLE_NAME,
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
    ExpressionAttributeValues: {
      ':pk': SCREEN_TEXT_KEYS.mediaPk(mediaFileId),
      ':prefix': SCREEN_TEXT_KEYS.linePrefix(jobId),
    },
  });
  return items.map(itemToLine);
}

/** Write extracted terms of one generation. */
export async function putScreenTermSources(sources: ScreenTermSource[]): Promise<void> {
  await batchWriteAll(sources.map((source) => ({ PutRequest: { Item: termSourceToItem(source) } })));
}

/** All extracted terms of one generation. */
export async function listScreenTermSources(
  mediaFileId: string,
  jobId: string
): Promise<ScreenTermSource[]> {
  const items = await queryAllItems({
    TableName: TABLE_NAME,
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
    ExpressionAttributeValues: {
      ':pk': SCREEN_TEXT_KEYS.mediaPk(mediaFileId),
      ':prefix': SCREEN_TEXT_KEYS.termSourcePrefix(jobId),
    },
  });
  return items.map(itemToTermSource);
}

/** Keys (PK/SK only) of every item under a prefix in the media partition. */
async function listKeys(mediaFileId: string, skPrefix: string): Promise<{ PK: string; SK: string }[]> {
  const items = await queryAllItems({
    TableName: TABLE_NAME,
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
    ProjectionExpression: 'PK, SK',
    ExpressionAttributeValues: {
      ':pk': SCREEN_TEXT_KEYS.mediaPk(mediaFileId),
      ':prefix': skPrefix,
    },
  });
  return items.map((item) => ({ PK: item['PK'] as string, SK: item['SK'] as string }));
}

async function deleteKeys(keys: { PK: string; SK: string }[]): Promise<number> {
  const requests: BatchWriteRequest[] = keys.map((Key) => ({ DeleteRequest: { Key } }));
  await batchWriteAll(requests);
  return keys.length;
}

/**
 * Delete every generation of ScreenLines and ScreenTermSources of a media file,
 * except the generation `keepJobId` (when given). Returns the number deleted.
 *
 * Used by finalize (keep the newly published generation), failure cleanup (keep
 * the previously published one) and media deletion (keep nothing).
 */
export async function deleteScreenTextGenerations(
  mediaFileId: string,
  keepJobId?: string
): Promise<number> {
  const keepLine = keepJobId ? SCREEN_TEXT_KEYS.linePrefix(keepJobId) : undefined;
  const keepTerm = keepJobId ? SCREEN_TEXT_KEYS.termSourcePrefix(keepJobId) : undefined;

  const [lineKeys, termKeys] = await Promise.all([
    listKeys(mediaFileId, SCREEN_TEXT_KEYS.allLinesPrefix),
    listKeys(mediaFileId, SCREEN_TEXT_KEYS.allTermSourcesPrefix),
  ]);

  const doomed = [
    ...lineKeys.filter((k) => !keepLine || !k.SK.startsWith(keepLine)),
    ...termKeys.filter((k) => !keepTerm || !k.SK.startsWith(keepTerm)),
  ];
  return deleteKeys(doomed);
}

/** Delete only one generation (used when a failed run must clean up its own output). */
export async function deleteScreenTextGeneration(mediaFileId: string, jobId: string): Promise<number> {
  const [lineKeys, termKeys] = await Promise.all([
    listKeys(mediaFileId, SCREEN_TEXT_KEYS.linePrefix(jobId)),
    listKeys(mediaFileId, SCREEN_TEXT_KEYS.termSourcePrefix(jobId)),
  ]);
  return deleteKeys([...lineKeys, ...termKeys]);
}
