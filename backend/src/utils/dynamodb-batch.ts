/**
 * Small DynamoDB helpers shared by repositories that handle many items:
 * full pagination of a Query, and BatchWrite with retry of unprocessed items.
 */
import { BatchWriteCommand, QueryCommand, type QueryCommandInput } from '@aws-sdk/lib-dynamodb';
import { docClient, TABLE_NAME } from './dynamodb-client.js';

/** DynamoDB BatchWriteItem accepts at most 25 requests. */
export const BATCH_WRITE_LIMIT = 25;

const MAX_BATCH_ATTEMPTS = 5;
const BASE_BACKOFF_MS = 50;

export type BatchWriteRequest =
  | { PutRequest: { Item: Record<string, unknown> } }
  | { DeleteRequest: { Key: Record<string, unknown> } };

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Backoff base is overridable so tests do not wait. */
let backoffBaseMs = BASE_BACKOFF_MS;
export function setBatchBackoffBaseMs(ms: number): void {
  backoffBaseMs = ms;
}

/**
 * Write (put/delete) all requests, 25 at a time, retrying UnprocessedItems with
 * exponential backoff.
 * @throws Error when items are still unprocessed after the last attempt.
 */
export async function batchWriteAll(requests: BatchWriteRequest[]): Promise<void> {
  for (let i = 0; i < requests.length; i += BATCH_WRITE_LIMIT) {
    let pending: BatchWriteRequest[] = requests.slice(i, i + BATCH_WRITE_LIMIT);

    for (let attempt = 1; pending.length > 0; attempt++) {
      const response = await docClient.send(
        new BatchWriteCommand({ RequestItems: { [TABLE_NAME]: pending } })
      );
      pending = (response?.UnprocessedItems?.[TABLE_NAME] as BatchWriteRequest[] | undefined) ?? [];
      if (pending.length === 0) break;
      if (attempt >= MAX_BATCH_ATTEMPTS) {
        throw new Error(`BatchWrite left ${pending.length} item(s) unprocessed after ${attempt} attempts`);
      }
      await sleep(backoffBaseMs * 2 ** (attempt - 1));
    }
  }
}

/** Run a Query to completion, following LastEvaluatedKey. */
export async function queryAllItems(
  input: Omit<QueryCommandInput, 'ExclusiveStartKey'>
): Promise<Record<string, unknown>[]> {
  const items: Record<string, unknown>[] = [];
  let startKey: Record<string, unknown> | undefined;
  do {
    const result = await docClient.send(new QueryCommand({ ...input, ExclusiveStartKey: startKey }));
    items.push(...((result?.Items ?? []) as Record<string, unknown>[]));
    startKey = result?.LastEvaluatedKey as Record<string, unknown> | undefined;
  } while (startKey);
  return items;
}

/**
 * Run a Query with `Select: 'COUNT'` to completion and sum the per-page counts
 * (a single COUNT query also stops at 1 MB of evaluated data).
 */
export async function queryCountAll(
  input: Omit<QueryCommandInput, 'ExclusiveStartKey' | 'Select'>
): Promise<number> {
  let count = 0;
  let startKey: Record<string, unknown> | undefined;
  do {
    const result = await docClient.send(
      new QueryCommand({ ...input, Select: 'COUNT', ExclusiveStartKey: startKey })
    );
    count += result?.Count ?? 0;
    startKey = result?.LastEvaluatedKey as Record<string, unknown> | undefined;
  } while (startKey);
  return count;
}
