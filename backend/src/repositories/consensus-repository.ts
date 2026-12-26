import {
  BatchWriteCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { docClient, TABLE_NAME } from '../utils/dynamodb-client.js';

/** DynamoDB BatchWriteItem accepts at most 25 requests per call. */
const BATCH_WRITE_LIMIT = 25;

/** Base delay (ms) between retries of UnprocessedItems; grows linearly. */
const RETRY_BASE_DELAY_MS = 50;

type Key = { PK: string; SK: string };

/**
 * Delete the given keys with BatchWriteCommand, retrying UnprocessedItems
 * until none remain.
 */
async function batchDeleteKeys(keys: Key[]): Promise<void> {
  let pending: Record<string, any[]> | undefined = {
    [TABLE_NAME]: keys.map((Key) => ({ DeleteRequest: { Key } })),
  };
  let attempt = 0;
  while (pending && Object.keys(pending).length > 0) {
    if (attempt > 0) {
      await new Promise((resolve) =>
        setTimeout(resolve, RETRY_BASE_DELAY_MS * attempt)
      );
    }
    const result: { UnprocessedItems?: Record<string, any[]> } =
      await docClient.send(new BatchWriteCommand({ RequestItems: pending }));
    const unprocessed = result.UnprocessedItems;
    pending =
      unprocessed && Object.keys(unprocessed).length > 0
        ? unprocessed
        : undefined;
    attempt += 1;
  }
}

/**
 * Remove every confirmed consensus from a session so it can be re-reviewed.
 *
 * 1. Delete all ConsensusResult items (PK=SESSION#{sessionId}, SK begins_with CONSENSUS#).
 * 2. For each Segment with consensusStatus = 'CONFIRMED', SET consensusStatus = 'UNDECIDED',
 *    updatedAt = now and REMOVE consensusText.
 *
 * Idempotent: running it again on a partially cleared session finishes the remaining items.
 * CONFLICT / UNDECIDED segments and all Correction items are not touched.
 * A segment whose status changed concurrently (conditional check fails) is skipped.
 *
 * @param sessionId - The session whose consensus results to clear.
 * @returns Number of ConsensusResult items deleted and Segments reset to UNDECIDED.
 */
export async function clearSessionConsensus(
  sessionId: string
): Promise<{ deletedConsensusCount: number; resetSegmentCount: number }> {
  const pk = `SESSION#${sessionId}`;

  // Step 1: delete ConsensusResult items.
  let deletedConsensusCount = 0;
  let consensusStartKey: Record<string, unknown> | undefined;
  do {
    const page = await docClient.send(
      new QueryCommand({
        TableName: TABLE_NAME,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
        ExpressionAttributeValues: { ':pk': pk, ':prefix': 'CONSENSUS#' },
        ProjectionExpression: 'PK, SK',
        ExclusiveStartKey: consensusStartKey,
      })
    );
    const keys: Key[] = (page.Items ?? []).map((item) => ({
      PK: item.PK as string,
      SK: item.SK as string,
    }));
    for (let i = 0; i < keys.length; i += BATCH_WRITE_LIMIT) {
      const chunk = keys.slice(i, i + BATCH_WRITE_LIMIT);
      await batchDeleteKeys(chunk);
      deletedConsensusCount += chunk.length;
    }
    consensusStartKey = page.LastEvaluatedKey;
  } while (consensusStartKey);

  // Step 2: reset CONFIRMED segments to UNDECIDED.
  let resetSegmentCount = 0;
  let segmentStartKey: Record<string, unknown> | undefined;
  do {
    const page = await docClient.send(
      new QueryCommand({
        TableName: TABLE_NAME,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
        // A segment replaced by a split stays marked as deleted: resetting it would
        // bring the split original back next to its two halves.
        FilterExpression: 'consensusStatus = :confirmed AND attribute_not_exists(splitInto)',
        ExpressionAttributeValues: {
          ':pk': pk,
          ':prefix': 'SEGMENT#',
          ':confirmed': 'CONFIRMED',
        },
        ExclusiveStartKey: segmentStartKey,
      })
    );
    for (const item of page.Items ?? []) {
      try {
        await docClient.send(
          new UpdateCommand({
            TableName: TABLE_NAME,
            Key: { PK: item.PK, SK: item.SK },
            UpdateExpression:
              'SET consensusStatus = :undecided, updatedAt = :now REMOVE consensusText, deleted',
            ConditionExpression: 'consensusStatus = :confirmed AND attribute_not_exists(splitInto)',
            ExpressionAttributeValues: {
              ':undecided': 'UNDECIDED',
              ':confirmed': 'CONFIRMED',
              ':now': new Date().toISOString(),
            },
          })
        );
        resetSegmentCount += 1;
      } catch (error: unknown) {
        if (
          error instanceof Error &&
          error.name === 'ConditionalCheckFailedException'
        ) {
          continue;
        }
        throw error;
      }
    }
    segmentStartKey = page.LastEvaluatedKey;
  } while (segmentStartKey);

  return { deletedConsensusCount, resetSegmentCount };
}

export interface RestoreDeletedSegmentParams {
  sessionId: string;
  segmentId: string;
  /** Table keys of the SEGMENT item. */
  segmentPk: string;
  segmentSk: string;
  /** Text the segment is restored to (its original transcription text). */
  restoredText: string;
  /** User who performed the restore (recorded as confirmedBy). */
  actorUserId: string;
}

/**
 * Restore a segment whose deletion was confirmed by consensus.
 *
 * Atomically (single transaction):
 *  - overwrites the CONSENSUS item with the restored text, confirmedBy = actor
 *    (overriding a SYSTEM-confirmed result is intended here), and
 *  - sets the SEGMENT's consensusText and removes its `deleted` flag.
 *
 * Both writes are conditional on the segment still being deleted, so a
 * concurrent restore cannot be applied twice.
 *
 * @returns true when restored, false when the segment was no longer deleted.
 */
export async function restoreDeletedSegment(
  params: RestoreDeletedSegmentParams
): Promise<boolean> {
  const now = new Date().toISOString();

  try {
    await docClient.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Put: {
              TableName: TABLE_NAME,
              Item: {
                PK: `SESSION#${params.sessionId}`,
                SK: `CONSENSUS#${params.segmentId}`,
                entityType: 'ConsensusResult',
                sessionId: params.sessionId,
                segmentId: params.segmentId,
                consensusText: params.restoredText,
                status: 'CONFIRMED',
                confirmedAt: now,
                confirmedBy: params.actorUserId,
                createdAt: now,
                updatedAt: now,
              },
              ConditionExpression: 'attribute_exists(PK) AND deleted = :true',
              ExpressionAttributeValues: { ':true': true },
            },
          },
          {
            Update: {
              TableName: TABLE_NAME,
              Key: { PK: params.segmentPk, SK: params.segmentSk },
              UpdateExpression:
                'SET consensusText = :text, updatedAt = :now REMOVE deleted',
              ConditionExpression: 'deleted = :true',
              ExpressionAttributeValues: {
                ':text': params.restoredText,
                ':now': now,
                ':true': true,
              },
            },
          },
        ],
      })
    );
    return true;
  } catch (error: unknown) {
    if (
      error instanceof Error &&
      error.name === 'TransactionCanceledException'
    ) {
      return false;
    }
    throw error;
  }
}
