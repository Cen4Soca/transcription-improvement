import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { restoreDeletedSegment } from './consensus-repository.js';

const mockSend = vi.fn();
vi.mock('../utils/dynamodb-client.js', () => ({
  docClient: { send: (...args: unknown[]) => mockSend(...args) },
  TABLE_NAME: 'TestTable',
}));

const params = {
  sessionId: 's1',
  segmentId: 'seg-1',
  segmentPk: 'SESSION#s1',
  segmentSk: 'SEGMENT#00001.000#seg-1',
  restoredText: 'えーと',
  actorUserId: 'tl-1',
};

describe('restoreDeletedSegment', () => {
  beforeEach(() => {
    mockSend.mockReset();
  });

  it('writes the consensus and the segment in one conditional transaction', async () => {
    mockSend.mockResolvedValue({});

    const restored = await restoreDeletedSegment(params);

    expect(restored).toBe(true);
    expect(mockSend).toHaveBeenCalledTimes(1);
    const command = mockSend.mock.calls[0]?.[0];
    expect(command).toBeInstanceOf(TransactWriteCommand);

    const [put, update] = command.input.TransactItems;
    expect(put.Put.Item).toMatchObject({
      PK: 'SESSION#s1',
      SK: 'CONSENSUS#seg-1',
      consensusText: 'えーと',
      confirmedBy: 'tl-1',
      status: 'CONFIRMED',
    });
    expect(put.Put.Item.deleted).toBeUndefined();
    expect(put.Put.ConditionExpression).toContain('deleted = :true');

    expect(update.Update.Key).toEqual({ PK: 'SESSION#s1', SK: 'SEGMENT#00001.000#seg-1' });
    expect(update.Update.UpdateExpression).toContain('REMOVE deleted');
    expect(update.Update.ConditionExpression).toBe('deleted = :true');
  });

  it('returns false when the transaction is cancelled (segment no longer deleted)', async () => {
    const error = new Error('cancelled');
    error.name = 'TransactionCanceledException';
    mockSend.mockRejectedValue(error);

    await expect(restoreDeletedSegment(params)).resolves.toBe(false);
  });

  it('rethrows other errors', async () => {
    mockSend.mockRejectedValue(new Error('throttled'));

    await expect(restoreDeletedSegment(params)).rejects.toThrow('throttled');
  });
});
