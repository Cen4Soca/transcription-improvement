import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { docClient, TABLE_NAME } from '../utils/dynamodb-client.js';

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
  const result = await docClient.send(
    new QueryCommand({
      TableName: TABLE_NAME,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
      ExpressionAttributeValues: {
        ':pk': `SESSION#${sessionId}`,
        ':prefix': 'SEGMENT#',
      },
      ScanIndexForward: true,
    })
  );

  return (result.Items ?? []).map((item) => {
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
}

/**
 * Find one segment of a session by segmentId.
 * The sort key embeds startTime, so the segment is located with a filter.
 *
 * @returns The segment record, or null when the session has no such segment.
 */
export async function getSegmentRecord(
  sessionId: string,
  segmentId: string
): Promise<SegmentRecord | null> {
  const result = await docClient.send(
    new QueryCommand({
      TableName: TABLE_NAME,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
      FilterExpression: 'segmentId = :segmentId',
      ExpressionAttributeValues: {
        ':pk': `SESSION#${sessionId}`,
        ':prefix': 'SEGMENT#',
        ':segmentId': segmentId,
      },
    })
  );

  const item = result.Items?.[0];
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
  };
}
