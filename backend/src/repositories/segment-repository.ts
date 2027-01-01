import { TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { formatStartTimeForSK } from '../utils/format-start-time.js';
import { DELETED_SENTINEL } from '../utils/deleted-sentinel.js';
import { docClient, TABLE_NAME } from '../utils/dynamodb-client.js';
import { queryAllItems } from '../utils/dynamodb-batch.js';

/**
 * Lightweight projection of a transcription Segment used when building the
 * surrounding-context prompt for suggestion generation. Only the fields the
 * prompt builder needs are included (id, ordering, text, speaker).
 */
export interface SegmentSummary {
  segmentId: string;
  startTime: number;
  /** End time in seconds, when the stored segment has one. */
  endTime?: number;
  originalText: string;
  speakerLabel?: string;
  /** True when a consensus confirmed the deletion of this segment. */
  deleted?: boolean;
  /** Consensus status; absent when the stored segment has none. */
  consensusStatus?: 'UNDECIDED' | 'CONFIRMED' | 'CONFLICT';
}

/**
 * Fetch all segments of a session ordered by startTime (ascending).
 *
 * Uses the single-table access pattern PK = SESSION#{sessionId},
 * SK begins_with SEGMENT# with ScanIndexForward: true — the same pattern as
 * getTranscriptTextForSession (session-name-suggestion-service) and
 * getSegmentSpeakerLabels (session-repository). The DynamoDB sort key is laid
 * out so this scan returns segments in startTime order.
 *
 * @param sessionId - The session whose segments to retrieve.
 * @returns The session's segments as lightweight summaries (possibly empty).
 */
export async function getSessionSegments(
  sessionId: string
): Promise<SegmentSummary[]> {
  const items = await queryAllItems({
    TableName: TABLE_NAME,
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
    ExpressionAttributeValues: {
      ':pk': `SESSION#${sessionId}`,
      ':prefix': 'SEGMENT#',
    },
    ScanIndexForward: true,
  });

  // A segment replaced by a split is kept for history only; it is not part of the transcript.
  return items
    .filter((item) => !item['splitInto'])
    .map((item) => {
      const speakerLabel = item['speakerLabel'] as string | undefined;
      const endTime = item['endTime'];
      return {
        segmentId: (item['segmentId'] as string) ?? '',
        startTime: (item['startTime'] as number) ?? 0,
        ...(typeof endTime === 'number' ? { endTime } : {}),
        originalText: (item['originalText'] as string) ?? '',
        // Preserve the optional nature of speakerLabel: omit when absent/empty.
        ...(speakerLabel ? { speakerLabel } : {}),
        ...(item['deleted'] === true ? { deleted: true } : {}),
        ...(typeof item['consensusStatus'] === 'string'
          ? { consensusStatus: item['consensusStatus'] as 'UNDECIDED' | 'CONFIRMED' | 'CONFLICT' }
          : {}),
      };
    });
}

/** A stored segment together with its table keys, for targeted updates. */
export interface SegmentRecord {
  pk: string;
  sk: string;
  segmentId: string;
  originalText: string;
  consensusStatus: 'UNDECIDED' | 'CONFIRMED' | 'CONFLICT';
  deleted: boolean;
  startTime: number;
  endTime: number;
  speakerLabel?: string;
  /** The two segmentIds that replaced this segment when it was split. */
  splitInto?: [string, string];
  /** The segmentId this segment was created from by a split. */
  splitFrom?: string;
}

/**
 * Find one segment of a session by segmentId.
 * The sort key embeds startTime, so the segment is located with a filter.
 *
 * @returns The segment record, or null when the session has no such segment.
 */
export async function getSegmentRecord(
  sessionId: string,
  segmentId: string,
  options: { consistent?: boolean } = {}
): Promise<SegmentRecord | null> {
  const items = await queryAllItems({
    TableName: TABLE_NAME,
    ...(options.consistent ? { ConsistentRead: true } : {}),
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
    FilterExpression: 'segmentId = :segmentId',
    ExpressionAttributeValues: {
      ':pk': `SESSION#${sessionId}`,
      ':prefix': 'SEGMENT#',
      ':segmentId': segmentId,
    },
  });

  const item = items[0];
  if (!item) {
    return null;
  }

  return {
    pk: item['PK'] as string,
    sk: item['SK'] as string,
    segmentId: item['segmentId'] as string,
    originalText: (item['originalText'] as string) ?? '',
    consensusStatus:
      (item['consensusStatus'] as 'UNDECIDED' | 'CONFIRMED' | 'CONFLICT') ?? 'UNDECIDED',
    deleted: item['deleted'] === true,
    startTime: (item['startTime'] as number) ?? 0,
    endTime: (item['endTime'] as number) ?? 0,
    ...(item['speakerLabel'] ? { speakerLabel: item['speakerLabel'] as string } : {}),
    ...(Array.isArray(item['splitInto'])
      ? { splitInto: item['splitInto'] as [string, string] }
      : {}),
    ...(typeof item['splitFrom'] === 'string' ? { splitFrom: item['splitFrom'] as string } : {}),
  };
}

/** One half of a split segment. */
export interface SplitHalf {
  segmentId: string;
  startTime: number;
  endTime: number;
  originalText: string;
  speakerLabel?: string;
}

/**
 * Replace a segment with two new segments in one transaction.
 *
 * The original segment is kept for history and marked like a consensus-confirmed
 * deletion (deleted, CONFIRMED, sentinel text) plus `splitInto`, so every
 * reader that already skips deleted segments ignores it. The write is
 * conditional on the original still being a live, unconfirmed, unsplit segment.
 *
 * @returns true when split, false when the original changed concurrently.
 */
export async function splitSegmentRecord(params: {
  sessionId: string;
  original: SegmentRecord;
  first: SplitHalf;
  second: SplitHalf;
}): Promise<boolean> {
  const { sessionId, original, first, second } = params;
  const now = new Date().toISOString();
  const buildPut = (half: SplitHalf) => ({
    Put: {
      TableName: TABLE_NAME,
      Item: {
        PK: `SESSION#${sessionId}`,
        SK: `SEGMENT#${formatStartTimeForSK(half.startTime)}#${half.segmentId}`,
        entityType: 'Segment',
        segmentId: half.segmentId,
        sessionId,
        startTime: half.startTime,
        endTime: half.endTime,
        originalText: half.originalText,
        ...(half.speakerLabel ? { speakerLabel: half.speakerLabel } : {}),
        consensusStatus: 'UNDECIDED',
        splitFrom: original.segmentId,
        createdAt: now,
      },
      ConditionExpression: 'attribute_not_exists(PK) AND attribute_not_exists(SK)',
    },
  });
  try {
    await docClient.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: TABLE_NAME,
              Key: { PK: original.pk, SK: original.sk },
              UpdateExpression:
                'SET deleted = :true, consensusStatus = :confirmed, consensusText = :sentinel, splitInto = :splitInto, updatedAt = :now',
              ConditionExpression:
                'attribute_exists(PK) AND attribute_not_exists(splitInto) AND attribute_not_exists(deleted) AND consensusStatus <> :confirmed',
              ExpressionAttributeValues: {
                ':true': true,
                ':confirmed': 'CONFIRMED',
                ':sentinel': DELETED_SENTINEL,
                ':splitInto': [first.segmentId, second.segmentId],
                ':now': now,
              },
            },
          },
          buildPut(first),
          buildPut(second),
        ],
      })
    );
    return true;
  } catch (error: unknown) {
    if (error instanceof Error && error.name === 'TransactionCanceledException') {
      return false;
    }
    throw error;
  }
}

/**
 * Undo a split: bring the original segment back and remove the two halves, in
 * one transaction.
 *
 * Conditional on the original still being split into exactly these halves and on
 * each half being untouched (UNDECIDED, not deleted, not split again), so a half
 * that was confirmed, deleted or split further in the meantime blocks the undo.
 *
 * @returns true when undone, false when a condition failed.
 */
export async function unsplitSegmentRecord(params: {
  original: SegmentRecord;
  firstHalf: SegmentRecord;
  secondHalf: SegmentRecord;
}): Promise<boolean> {
  const { original, firstHalf, secondHalf } = params;
  const buildDelete = (half: SegmentRecord) => ({
    Delete: {
      TableName: TABLE_NAME,
      Key: { PK: half.pk, SK: half.sk },
      ConditionExpression:
        'consensusStatus = :undecided AND attribute_not_exists(deleted) AND attribute_not_exists(splitInto) AND splitFrom = :from',
      ExpressionAttributeValues: { ':undecided': 'UNDECIDED', ':from': original.segmentId },
    },
  });
  try {
    await docClient.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: TABLE_NAME,
              Key: { PK: original.pk, SK: original.sk },
              UpdateExpression:
                'SET consensusStatus = :undecided, updatedAt = :now REMOVE deleted, consensusText, splitInto',
              ConditionExpression: 'splitInto = :halves',
              ExpressionAttributeValues: {
                ':undecided': 'UNDECIDED',
                ':halves': [firstHalf.segmentId, secondHalf.segmentId],
                ':now': new Date().toISOString(),
              },
            },
          },
          buildDelete(firstHalf),
          buildDelete(secondHalf),
        ],
      })
    );
    return true;
  } catch (error: unknown) {
    if (error instanceof Error && error.name === 'TransactionCanceledException') {
      return false;
    }
    throw error;
  }
}

/** Segment projection used by draft generation, including the stored draft markers. */
export interface DraftTargetSegment {
  sk: string;
  segmentId: string;
  startTime: number;
  originalText: string;
  speakerLabel?: string;
  /** Hash of the originalText the stored draft was generated from. */
  draftBaseHash?: string;
  /** Prompt version the stored draft was generated with. */
  draftVersion?: string;
}

/**
 * List the segments of a session that are candidates for draft generation,
 * in time order. Segments replaced by a split and segments confirmed as
 * deleted are excluded. Empty-text filtering is left to the caller.
 */
export async function listDraftTargetSegments(sessionId: string): Promise<DraftTargetSegment[]> {
  const items = await queryAllItems({
    TableName: TABLE_NAME,
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
    ExpressionAttributeValues: {
      ':pk': `SESSION#${sessionId}`,
      ':prefix': 'SEGMENT#',
    },
    ScanIndexForward: true,
  });
  return items
    .filter((item) => !item['splitInto'] && item['deleted'] !== true)
    .map((item) => ({
      sk: item['SK'] as string,
      segmentId: (item['segmentId'] as string) ?? '',
      startTime: (item['startTime'] as number) ?? 0,
      originalText: (item['originalText'] as string) ?? '',
      ...(item['speakerLabel'] ? { speakerLabel: item['speakerLabel'] as string } : {}),
      ...(typeof item['draftBaseHash'] === 'string' ? { draftBaseHash: item['draftBaseHash'] } : {}),
      ...(typeof item['draftVersion'] === 'string' ? { draftVersion: item['draftVersion'] } : {}),
    }));
}

/**
 * Store an AI draft on a segment. Conditional on the segment still existing so
 * a segment removed during generation is not resurrected.
 *
 * @returns false when the segment no longer exists.
 */
export async function saveSegmentDraft(params: {
  sessionId: string;
  sk: string;
  draftText: string;
  draftBaseHash: string;
  draftVersion: string;
  draftGeneratedAt: string;
}): Promise<boolean> {
  try {
    await docClient.send(
      new UpdateCommand({
        TableName: TABLE_NAME,
        Key: { PK: `SESSION#${params.sessionId}`, SK: params.sk },
        UpdateExpression:
          'SET draftText = :text, draftBaseHash = :hash, draftVersion = :version, draftGeneratedAt = :at',
        ConditionExpression: 'attribute_exists(PK)',
        ExpressionAttributeValues: {
          ':text': params.draftText,
          ':hash': params.draftBaseHash,
          ':version': params.draftVersion,
          ':at': params.draftGeneratedAt,
        },
      })
    );
    return true;
  } catch (error: unknown) {
    if (error instanceof Error && error.name === 'ConditionalCheckFailedException') {
      return false;
    }
    throw error;
  }
}

/**
 * Record that a segment was checked for a draft and none was stored (the model left
 * it unchanged, or the draft was discarded by validation). Writes the same
 * draftBaseHash / draftVersion markers as a stored draft but no draftText, and removes
 * any stale draftText, so a retry of the run does not send the segment to the model
 * again. Conditional on the segment still existing.
 *
 * @returns false when the segment no longer exists.
 */
export async function markSegmentDraftChecked(params: {
  sessionId: string;
  sk: string;
  draftBaseHash: string;
  draftVersion: string;
  draftGeneratedAt: string;
}): Promise<boolean> {
  try {
    await docClient.send(
      new UpdateCommand({
        TableName: TABLE_NAME,
        Key: { PK: `SESSION#${params.sessionId}`, SK: params.sk },
        UpdateExpression:
          'SET draftBaseHash = :hash, draftVersion = :version, draftGeneratedAt = :at REMOVE draftText',
        ConditionExpression: 'attribute_exists(PK)',
        ExpressionAttributeValues: {
          ':hash': params.draftBaseHash,
          ':version': params.draftVersion,
          ':at': params.draftGeneratedAt,
        },
      })
    );
    return true;
  } catch (error: unknown) {
    if (error instanceof Error && error.name === 'ConditionalCheckFailedException') {
      return false;
    }
    throw error;
  }
}
