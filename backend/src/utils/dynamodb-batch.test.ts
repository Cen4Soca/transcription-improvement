import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockSend = vi.fn();
vi.mock('./dynamodb-client.js', () => ({
  docClient: { send: (...args: unknown[]) => mockSend(...args) },
  TABLE_NAME: 'TestTable',
}));

import { batchWriteAll, queryAllItems, setBatchBackoffBaseMs, BATCH_WRITE_LIMIT } from './dynamodb-batch.js';

const put = (n: number) => ({ PutRequest: { Item: { PK: `P#${n}`, SK: 'S' } } });

describe('batchWriteAll', () => {
  beforeEach(() => {
    mockSend.mockReset();
    setBatchBackoffBaseMs(0);
  });

  it('does nothing for an empty list', async () => {
    await batchWriteAll([]);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('splits requests into batches of 25', async () => {
    mockSend.mockResolvedValue({});
    await batchWriteAll(Array.from({ length: 60 }, (_, i) => put(i)));
    expect(mockSend).toHaveBeenCalledTimes(3);
    const sizes = mockSend.mock.calls.map((c) => c[0].input.RequestItems.TestTable.length);
    expect(sizes).toEqual([BATCH_WRITE_LIMIT, BATCH_WRITE_LIMIT, 10]);
  });

  it('retries unprocessed items until they are written', async () => {
    mockSend
      .mockResolvedValueOnce({ UnprocessedItems: { TestTable: [put(1)] } })
      .mockResolvedValueOnce({});
    await batchWriteAll([put(0), put(1)]);
    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(mockSend.mock.calls[1][0].input.RequestItems.TestTable).toEqual([put(1)]);
  });

  it('throws when items stay unprocessed after the last attempt', async () => {
    mockSend.mockResolvedValue({ UnprocessedItems: { TestTable: [put(1)] } });
    await expect(batchWriteAll([put(1)])).rejects.toThrow(/unprocessed/);
    expect(mockSend).toHaveBeenCalledTimes(5);
  });

  it('supports delete requests', async () => {
    mockSend.mockResolvedValue({});
    await batchWriteAll([{ DeleteRequest: { Key: { PK: 'a', SK: 'b' } } }]);
    expect(mockSend.mock.calls[0][0].input.RequestItems.TestTable[0].DeleteRequest.Key).toEqual({ PK: 'a', SK: 'b' });
  });
});

describe('queryAllItems', () => {
  beforeEach(() => {
    mockSend.mockReset();
  });

  it('follows LastEvaluatedKey until the query is exhausted', async () => {
    mockSend
      .mockResolvedValueOnce({ Items: [{ n: 1 }], LastEvaluatedKey: { PK: 'k1' } })
      .mockResolvedValueOnce({ Items: [{ n: 2 }], LastEvaluatedKey: { PK: 'k2' } })
      .mockResolvedValueOnce({ Items: [{ n: 3 }] });
    const items = await queryAllItems({ TableName: 'TestTable', KeyConditionExpression: 'PK = :pk' });
    expect(items).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
    expect(mockSend.mock.calls[1][0].input.ExclusiveStartKey).toEqual({ PK: 'k1' });
    expect(mockSend.mock.calls[2][0].input.ExclusiveStartKey).toEqual({ PK: 'k2' });
  });

  it('returns an empty list when there are no items', async () => {
    mockSend.mockResolvedValue({});
    expect(await queryAllItems({ TableName: 'TestTable' })).toEqual([]);
  });
});
