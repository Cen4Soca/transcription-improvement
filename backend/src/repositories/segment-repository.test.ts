import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getSessionSegments, getSegmentRecord } from './segment-repository.js';

vi.mock('../utils/dynamodb-client.js', () => ({
  docClient: {
    send: vi.fn(),
  },
  TABLE_NAME: 'TestTable',
}));

describe('getSessionSegments', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('maps DynamoDB items to SegmentSummary in returned order', async () => {
    const { docClient } = await import('../utils/dynamodb-client.js');
    vi.mocked(docClient.send).mockResolvedValueOnce({
      Items: [
        {
          segmentId: 'seg1',
          startTime: 0,
          originalText: 'first',
          speakerLabel: 'SpeakerA',
        },
        {
          segmentId: 'seg2',
          startTime: 1.5,
          originalText: 'second',
          speakerLabel: 'SpeakerB',
        },
      ],
    } as never);

    const result = await getSessionSegments('session-1');

    expect(result).toEqual([
      { segmentId: 'seg1', startTime: 0, originalText: 'first', speakerLabel: 'SpeakerA' },
      { segmentId: 'seg2', startTime: 1.5, originalText: 'second', speakerLabel: 'SpeakerB' },
    ]);
  });

  it('omits speakerLabel when absent or empty', async () => {
    const { docClient } = await import('../utils/dynamodb-client.js');
    vi.mocked(docClient.send).mockResolvedValueOnce({
      Items: [
        { segmentId: 'seg1', startTime: 0, originalText: 'no speaker' },
        { segmentId: 'seg2', startTime: 1, originalText: 'empty speaker', speakerLabel: '' },
      ],
    } as never);

    const result = await getSessionSegments('session-1');

    expect(result[0]).not.toHaveProperty('speakerLabel');
    expect(result[1]).not.toHaveProperty('speakerLabel');
  });

  it('returns an empty array when there are no segments', async () => {
    const { docClient } = await import('../utils/dynamodb-client.js');
    vi.mocked(docClient.send).mockResolvedValueOnce({ Items: [] } as never);

    const result = await getSessionSegments('session-1');

    expect(result).toEqual([]);
  });

  it('returns an empty array when Items is undefined', async () => {
    const { docClient } = await import('../utils/dynamodb-client.js');
    vi.mocked(docClient.send).mockResolvedValueOnce({} as never);

    const result = await getSessionSegments('session-1');

    expect(result).toEqual([]);
  });

  it('queries with the SESSION#/SEGMENT# access pattern in ascending order', async () => {
    const { docClient } = await import('../utils/dynamodb-client.js');
    vi.mocked(docClient.send).mockResolvedValueOnce({ Items: [] } as never);

    await getSessionSegments('session-xyz');

    const sentCommand = vi.mocked(docClient.send).mock.calls[0][0] as unknown as {
      input: {
        KeyConditionExpression: string;
        ExpressionAttributeValues: Record<string, unknown>;
        ScanIndexForward: boolean;
      };
    };
    expect(sentCommand.input.ExpressionAttributeValues[':pk']).toBe('SESSION#session-xyz');
    expect(sentCommand.input.ExpressionAttributeValues[':prefix']).toBe('SEGMENT#');
    expect(sentCommand.input.ScanIndexForward).toBe(true);
  });
});

describe('getSessionSegments - deleted flag', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('includes deleted: true only for segments whose deletion was confirmed', async () => {
    const { docClient } = await import('../utils/dynamodb-client.js');
    vi.mocked(docClient.send).mockResolvedValueOnce({
      Items: [
        { segmentId: 'a', startTime: 0, originalText: 'えーと', deleted: true },
        { segmentId: 'b', startTime: 1, originalText: '本文' },
      ],
    } as never);

    const result = await getSessionSegments('s1');

    expect(result[0]).toMatchObject({ segmentId: 'a', deleted: true });
    expect(result[1]).not.toHaveProperty('deleted');
  });

  it('includes the consensus status only when the segment has one', async () => {
    const { docClient } = await import('../utils/dynamodb-client.js');
    vi.mocked(docClient.send).mockResolvedValueOnce({
      Items: [
        { segmentId: 'a', startTime: 0, originalText: 'x', consensusStatus: 'CONFIRMED' },
        { segmentId: 'b', startTime: 1, originalText: 'y' },
      ],
    } as never);

    const result = await getSessionSegments('s1');

    expect(result[0]).toMatchObject({ consensusStatus: 'CONFIRMED' });
    expect(result[1]).not.toHaveProperty('consensusStatus');
  });
});

describe('getSegmentRecord', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns the segment keys, text, status and deleted flag', async () => {
    const { docClient } = await import('../utils/dynamodb-client.js');
    vi.mocked(docClient.send).mockResolvedValueOnce({
      Items: [
        {
          PK: 'SESSION#s1',
          SK: 'SEGMENT#00001.000#seg-1',
          segmentId: 'seg-1',
          originalText: 'えーと',
          consensusStatus: 'CONFIRMED',
          deleted: true,
        },
      ],
    } as never);

    const result = await getSegmentRecord('s1', 'seg-1');

    expect(result).toEqual({
      pk: 'SESSION#s1',
      sk: 'SEGMENT#00001.000#seg-1',
      segmentId: 'seg-1',
      originalText: 'えーと',
      consensusStatus: 'CONFIRMED',
      deleted: true,
    });
    const sent = vi.mocked(docClient.send).mock.calls[0][0] as unknown as {
      input: { ExpressionAttributeValues: Record<string, unknown> };
    };
    expect(sent.input.ExpressionAttributeValues[':segmentId']).toBe('seg-1');
  });

  it('defaults to UNDECIDED and not deleted, and returns null when absent', async () => {
    const { docClient } = await import('../utils/dynamodb-client.js');
    vi.mocked(docClient.send)
      .mockResolvedValueOnce({
        Items: [{ PK: 'p', SK: 'k', segmentId: 'x' }],
      } as never)
      .mockResolvedValueOnce({ Items: [] } as never);

    await expect(getSegmentRecord('s1', 'x')).resolves.toMatchObject({
      consensusStatus: 'UNDECIDED',
      deleted: false,
      originalText: '',
    });
    await expect(getSegmentRecord('s1', 'missing')).resolves.toBeNull();
  });
});
