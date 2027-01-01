import { GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { docClient, TABLE_NAME } from '../utils/dynamodb-client.js';

export type DraftJobStatus = 'RUNNING' | 'COMPLETED' | 'PARTIAL' | 'FAILED';

/** Per-session record of draft generation (PK = SESSION#{sessionId}, SK = DRAFTJOB). */
export interface DraftJobRecord {
  sessionId: string;
  status: DraftJobStatus;
  attempts: number;
  generatedCount: number;
  failedCount: number;
  skippedCount: number;
  startedAt: string;
  leaseExpiresAt: string;
  finishedAt?: string;
}

function keyOf(sessionId: string): { PK: string; SK: string } {
  return { PK: `SESSION#${sessionId}`, SK: 'DRAFTJOB' };
}

/**
 * Try to start a generation run. Succeeds when there is no record, the previous
 * run ended PARTIAL / FAILED, or a RUNNING record's lease has expired (the
 * Lambda timed out). Fails (returns false) for COMPLETED and for a live RUNNING
 * run, which makes duplicate events no-ops. The write is atomic.
 */
export async function tryAcquireDraftJob(params: {
  sessionId: string;
  now: Date;
  leaseMs: number;
}): Promise<boolean> {
  const nowIso = params.now.toISOString();
  const leaseIso = new Date(params.now.getTime() + params.leaseMs).toISOString();
  try {
    await docClient.send(
      new UpdateCommand({
        TableName: TABLE_NAME,
        Key: keyOf(params.sessionId),
        UpdateExpression:
          'SET entityType = :entityType, sessionId = :sessionId, #status = :running, ' +
          'attempts = if_not_exists(attempts, :zero) + :one, startedAt = :now, leaseExpiresAt = :lease ' +
          'REMOVE finishedAt',
        ConditionExpression:
          'attribute_not_exists(PK) OR #status IN (:partial, :failed) OR ' +
          '(#status = :running AND leaseExpiresAt < :now)',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: {
          ':entityType': 'DraftJob',
          ':sessionId': params.sessionId,
          ':running': 'RUNNING',
          ':partial': 'PARTIAL',
          ':failed': 'FAILED',
          ':zero': 0,
          ':one': 1,
          ':now': nowIso,
          ':lease': leaseIso,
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

/** Record the outcome of a run. Counts accumulate across attempts. */
export async function finishDraftJob(params: {
  sessionId: string;
  status: Exclude<DraftJobStatus, 'RUNNING'>;
  generatedCount: number;
  failedCount: number;
  skippedCount: number;
  now: Date;
}): Promise<void> {
  await docClient.send(
    new UpdateCommand({
      TableName: TABLE_NAME,
      Key: keyOf(params.sessionId),
      UpdateExpression:
        'SET #status = :status, generatedCount = if_not_exists(generatedCount, :zero) + :generated, ' +
        'failedCount = :failed, skippedCount = :skipped, finishedAt = :now',
      ExpressionAttributeNames: { '#status': 'status' },
      ExpressionAttributeValues: {
        ':status': params.status,
        ':zero': 0,
        ':generated': params.generatedCount,
        ':failed': params.failedCount,
        ':skipped': params.skippedCount,
        ':now': params.now.toISOString(),
      },
    })
  );
}

export async function getDraftJob(sessionId: string): Promise<DraftJobRecord | null> {
  const result = await docClient.send(
    new GetCommand({ TableName: TABLE_NAME, Key: keyOf(sessionId) })
  );
  const item = result.Item;
  if (!item) return null;
  return {
    sessionId,
    status: item['status'] as DraftJobStatus,
    attempts: (item['attempts'] as number) ?? 0,
    generatedCount: (item['generatedCount'] as number) ?? 0,
    failedCount: (item['failedCount'] as number) ?? 0,
    skippedCount: (item['skippedCount'] as number) ?? 0,
    startedAt: item['startedAt'] as string,
    leaseExpiresAt: item['leaseExpiresAt'] as string,
    ...(item['finishedAt'] ? { finishedAt: item['finishedAt'] as string } : {}),
  };
}
