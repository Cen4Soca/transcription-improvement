import { PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { docClient, TABLE_NAME } from '../utils/dynamodb-client.js';

/**
 * Cache of filler-detection results, one item per chunk of segments.
 *
 * Key design (session-scoped, so the session cascade delete removes it):
 *   PK: SESSION#{sessionId}
 *   SK: FILLER#{chunkKey}
 *
 * `chunkKey` is a content hash (segments, model, prompt version), so a changed
 * transcript, model or prompt never reads a stale entry; outdated items are
 * simply never looked up again.
 */
const FILLER_SK_PREFIX = 'FILLER#';

/**
 * Load every cached chunk result of a session.
 *
 * @returns Map of chunkKey -> segmentIds flagged as filler in that chunk.
 */
export async function getFillerChunkResults(
  sessionId: string
): Promise<Map<string, string[]>> {
  const results = new Map<string, string[]>();
  let startKey: Record<string, unknown> | undefined;

  do {
    const page = await docClient.send(
      new QueryCommand({
        TableName: TABLE_NAME,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
        ExpressionAttributeValues: {
          ':pk': `SESSION#${sessionId}`,
          ':prefix': FILLER_SK_PREFIX,
        },
        ExclusiveStartKey: startKey,
      })
    );

    for (const item of page.Items ?? []) {
      const sk = item['SK'] as string;
      const flagged = item['fillerSegmentIds'];
      if (Array.isArray(flagged)) {
        results.set(
          sk.slice(FILLER_SK_PREFIX.length),
          flagged.filter((id): id is string => typeof id === 'string')
        );
      }
    }
    startKey = page.LastEvaluatedKey;
  } while (startKey);

  return results;
}

/**
 * Store the result of one chunk (idempotent: the same chunk always yields the
 * same key, and a concurrent duplicate simply overwrites with an equal value).
 */
export async function saveFillerChunkResult(
  sessionId: string,
  chunkKey: string,
  fillerSegmentIds: string[]
): Promise<void> {
  await docClient.send(
    new PutCommand({
      TableName: TABLE_NAME,
      Item: {
        PK: `SESSION#${sessionId}`,
        SK: `${FILLER_SK_PREFIX}${chunkKey}`,
        entityType: 'FillerDetectionChunk',
        sessionId,
        fillerSegmentIds,
        createdAt: new Date().toISOString(),
      },
    })
  );
}
