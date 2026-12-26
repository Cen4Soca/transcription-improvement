import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  BatchWriteCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { clearSessionConsensus } from './consensus-repository.js';

const mockSend = vi.fn();
vi.mock('../utils/dynamodb-client.js', () => ({
  docClient: { send: (...args: unknown[]) => mockSend(...args) },
  TABLE_NAME: 'TestTable',
}));

const consensusItems = (n: number, offset = 0) =>
  Array.from({ length: n }, (_, i) => ({
    PK: 'SESSION#s1',
    SK: `CONSENSUS#seg-${offset + i}`,
  }));
const segmentItems = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    PK: 'SESSION#s1',
    SK: `SEGMENT#${i}`,
    consensusStatus: 'CONFIRMED',
  }));

type Cmd = { constructor: { name: string }; input: any };
const callsOf = (type: unknown) =>
  mockSend.mock.calls
    .map((c) => c[0] as Cmd)
    .filter((c) => c instanceof (type as new (...a: any[]) => object));

/** Route mock responses by command type; queues are consumed in order. */
function setup(opts: {
  consensusPages?: { Items: unknown[]; LastEvaluatedKey?: unknown }[];
  segmentPages?: { Items: unknown[]; LastEvaluatedKey?: unknown }[];
  batch?: (() => unknown)[];
  update?: ((input: any) => unknown)[];
}) {
  const cp = [...(opts.consensusPages ?? [{ Items: [] }])];
  const sp = [...(opts.segmentPages ?? [{ Items: [] }])];
  const bt = [...(opts.batch ?? [])];
  const up = [...(opts.update ?? [])];
  mockSend.mockImplementation(async (cmd: Cmd) => {
    if (cmd instanceof QueryCommand) {
      const isSeg = cmd.input.ExpressionAttributeValues[':prefix'] === 'SEGMENT#';
      return (isSeg ? sp : cp).shift() ?? { Items: [] };
    }
    if (cmd instanceof BatchWriteCommand) {
      const f = bt.shift();
      return f ? f() : {};
    }
    if (cmd instanceof UpdateCommand) {
      const f = up.shift();
      return f ? f(cmd.input) : {};
    }
    throw new Error('unexpected command');
  });
}

describe('consensus-repository clearSessionConsensus', () => {
  beforeEach(() => {
    mockSend.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('pages ConsensusResult queries via LastEvaluatedKey and deletes all items', async () => {
    const lek = { PK: 'SESSION#s1', SK: 'CONSENSUS#seg-2' };
    setup({
      consensusPages: [
        { Items: consensusItems(3), LastEvaluatedKey: lek },
        { Items: consensusItems(2, 3) },
      ],
    });
    const result = await clearSessionConsensus('s1');
    const queries = callsOf(QueryCommand).filter(
      (c) => c.input.ExpressionAttributeValues[':prefix'] === 'CONSENSUS#'
    );
    expect(queries).toHaveLength(2);
    expect(queries[0].input.ExclusiveStartKey).toBeUndefined();
    expect(queries[1].input.ExclusiveStartKey).toEqual(lek);
    expect(queries[0].input.ExpressionAttributeValues[':pk']).toBe('SESSION#s1');
    expect(result).toEqual({ deletedConsensusCount: 5, resetSegmentCount: 0 });
  });

  it('deletes in BatchWrite chunks of at most 25', async () => {
    setup({ consensusPages: [{ Items: consensusItems(60) }] });
    const result = await clearSessionConsensus('s1');
    const batches = callsOf(BatchWriteCommand);
    expect(batches.map((b) => b.input.RequestItems.TestTable.length)).toEqual([
      25, 25, 10,
    ]);
    expect(batches[0].input.RequestItems.TestTable[0]).toEqual({
      DeleteRequest: { Key: { PK: 'SESSION#s1', SK: 'CONSENSUS#seg-0' } },
    });
    expect(result.deletedConsensusCount).toBe(60);
  });

  it('retries UnprocessedItems until none remain', async () => {
    vi.useFakeTimers();
    const leftover = {
      TestTable: [
        { DeleteRequest: { Key: { PK: 'SESSION#s1', SK: 'CONSENSUS#seg-1' } } },
      ],
    };
    setup({
      consensusPages: [{ Items: consensusItems(3) }],
      batch: [
        () => ({ UnprocessedItems: leftover }),
        () => ({ UnprocessedItems: leftover }),
        () => ({}),
      ],
    });
    const promise = clearSessionConsensus('s1');
    await vi.runAllTimersAsync();
    const result = await promise;
    const batches = callsOf(BatchWriteCommand);
    expect(batches).toHaveLength(3);
    expect(batches[1].input.RequestItems).toEqual(leftover);
    expect(batches[2].input.RequestItems).toEqual(leftover);
    expect(result.deletedConsensusCount).toBe(3);
  });

  it('queries only CONFIRMED segments and pages via LastEvaluatedKey', async () => {
    const lek = { PK: 'SESSION#s1', SK: 'SEGMENT#1' };
    setup({
      segmentPages: [
        { Items: segmentItems(2), LastEvaluatedKey: lek },
        { Items: segmentItems(1) },
      ],
    });
    const result = await clearSessionConsensus('s1');
    const queries = callsOf(QueryCommand).filter(
      (c) => c.input.ExpressionAttributeValues[':prefix'] === 'SEGMENT#'
    );
    expect(queries).toHaveLength(2);
    expect(queries[0].input.FilterExpression).toBe(
      'consensusStatus = :confirmed AND attribute_not_exists(splitInto)'
    );
    expect(queries[0].input.ExpressionAttributeValues[':confirmed']).toBe('CONFIRMED');
    expect(queries[1].input.ExclusiveStartKey).toEqual(lek);
    expect(result.resetSegmentCount).toBe(3);
  });

  it('updates each segment with the expected expression and condition', async () => {
    setup({ segmentPages: [{ Items: segmentItems(1) }] });
    await clearSessionConsensus('s1');
    const updates = callsOf(UpdateCommand);
    expect(updates).toHaveLength(1);
    const input = updates[0].input;
    expect(input.TableName).toBe('TestTable');
    expect(input.Key).toEqual({ PK: 'SESSION#s1', SK: 'SEGMENT#0' });
    expect(input.UpdateExpression).toBe(
      'SET consensusStatus = :undecided, updatedAt = :now REMOVE consensusText, deleted'
    );
    expect(input.ConditionExpression).toBe(
      'consensusStatus = :confirmed AND attribute_not_exists(splitInto)'
    );
    expect(input.ExpressionAttributeValues[':undecided']).toBe('UNDECIDED');
    expect(input.ExpressionAttributeValues[':confirmed']).toBe('CONFIRMED');
    expect(Number.isNaN(Date.parse(input.ExpressionAttributeValues[':now']))).toBe(false);
  });

  it('skips segments whose condition check fails and does not count them', async () => {
    const conflict = Object.assign(new Error('changed'), {
      name: 'ConditionalCheckFailedException',
    });
    setup({
      segmentPages: [{ Items: segmentItems(3) }],
      update: [
        () => ({}),
        () => {
          throw conflict;
        },
        () => ({}),
      ],
    });
    const result = await clearSessionConsensus('s1');
    expect(callsOf(UpdateCommand)).toHaveLength(3);
    expect(result.resetSegmentCount).toBe(2);
  });

  it('rethrows other update errors', async () => {
    setup({
      segmentPages: [{ Items: segmentItems(1) }],
      update: [
        () => {
          throw new Error('throttled');
        },
      ],
    });
    await expect(clearSessionConsensus('s1')).rejects.toThrow('throttled');
  });

  it('does not update CONFLICT / UNDECIDED segments (filtered out by the query)', async () => {
    // The query's FilterExpression returns no items for non-CONFIRMED segments.
    setup({ segmentPages: [{ Items: [] }] });
    const result = await clearSessionConsensus('s1');
    expect(callsOf(UpdateCommand)).toHaveLength(0);
    const seg = callsOf(QueryCommand).find(
      (c) => c.input.ExpressionAttributeValues[':prefix'] === 'SEGMENT#'
    )!;
    expect(seg.input.ExpressionAttributeValues[':confirmed']).toBe('CONFIRMED');
    expect(seg.input.ExpressionAttributeValues).not.toHaveProperty(':conflict');
    expect(result).toEqual({ deletedConsensusCount: 0, resetSegmentCount: 0 });
  });

  it('returns both counts for a mixed session', async () => {
    setup({
      consensusPages: [{ Items: consensusItems(4) }],
      segmentPages: [{ Items: segmentItems(4) }],
    });
    expect(await clearSessionConsensus('s1')).toEqual({
      deletedConsensusCount: 4,
      resetSegmentCount: 4,
    });
  });
});
