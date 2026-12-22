import {
  BatchWriteCommand,
  QueryCommand,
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
        FilterExpression: 'consensusStatus = :confirmed',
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
              'SET consensusStatus = :undecided, updatedAt = :now REMOVE consensusText',
            ConditionExpression: 'consensusStatus = :confirmed',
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
