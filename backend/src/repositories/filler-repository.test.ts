import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { getFillerChunkResults, saveFillerChunkResult } from './filler-repository.js';

const mockSend = vi.fn();
vi.mock('../utils/dynamodb-client.js', () => ({
  docClient: { send: (...args: unknown[]) => mockSend(...args) },
  TABLE_NAME: 'TestTable',
}));

describe('filler-repository', () => {
  beforeEach(() => {
    mockSend.mockReset();
  });

  describe('getFillerChunkResults', () => {
    it('maps every cached chunk by its key', async () => {
      mockSend.mockResolvedValueOnce({
        Items: [
          { SK: 'FILLER#aaa', fillerSegmentIds: ['seg-1', 'seg-2'] },
          { SK: 'FILLER#bbb', fillerSegmentIds: [] },
        ],
      });

      const results = await getFillerChunkResults('s1');

      expect(results).toEqual(
        new Map([
          ['aaa', ['seg-1', 'seg-2']],
          ['bbb', []],
        ])
      );
      const command = mockSend.mock.calls[0]?.[0];
      expect(command).toBeInstanceOf(QueryCommand);
      expect(command.input.ExpressionAttributeValues).toEqual({
        ':pk': 'SESSION#s1',
        ':prefix': 'FILLER#',
      });
    });

    it('follows pagination', async () => {
      mockSend
        .mockResolvedValueOnce({
          Items: [{ SK: 'FILLER#a', fillerSegmentIds: ['x'] }],
          LastEvaluatedKey: { PK: 'p', SK: 'FILLER#a' },
        })
        .mockResolvedValueOnce({ Items: [{ SK: 'FILLER#b', fillerSegmentIds: ['y'] }] });

      const results = await getFillerChunkResults('s1');

      expect(results.size).toBe(2);
      expect(mockSend.mock.calls[1]?.[0].input.ExclusiveStartKey).toEqual({ PK: 'p', SK: 'FILLER#a' });
    });

    it('skips malformed items and returns an empty map when nothing is cached', async () => {
      mockSend.mockResolvedValueOnce({
        Items: [{ SK: 'FILLER#bad', fillerSegmentIds: 'oops' }],
      });
      await expect(getFillerChunkResults('s1')).resolves.toEqual(new Map());

      mockSend.mockResolvedValueOnce({});
      await expect(getFillerChunkResults('s1')).resolves.toEqual(new Map());
    });
  });

  describe('saveFillerChunkResult', () => {
    it('stores the result under the session partition so cascade delete removes it', async () => {
      mockSend.mockResolvedValue({});

      await saveFillerChunkResult('s1', 'abc', ['seg-1']);

      const command = mockSend.mock.calls[0]?.[0];
      expect(command).toBeInstanceOf(PutCommand);
      expect(command.input.Item).toMatchObject({
        PK: 'SESSION#s1',
        SK: 'FILLER#abc',
        fillerSegmentIds: ['seg-1'],
      });
    });
  });
});
