import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getSessionSegments, getSegmentRecord, splitSegmentRecord, unsplitSegmentRecord } from './segment-repository.js';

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
      startTime: 0,
      endTime: 0,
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

describe('splitSegmentRecord', () => {
  const original = {
    pk: 'SESSION#s1',
    sk: 'SEGMENT#00010.000#seg-1',
    segmentId: 'seg-1',
    originalText: 'ab',
    consensusStatus: 'UNDECIDED' as const,
    deleted: false,
    startTime: 10,
    endTime: 20,
  };
  const first = { segmentId: 'a', startTime: 10, endTime: 15, originalText: 'a', speakerLabel: 'spk_0' };
  const second = { segmentId: 'b', startTime: 15, endTime: 20, originalText: 'b', speakerLabel: 'spk_1' };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('writes the original update and both new segments in one transaction', async () => {
    const { docClient } = await import('../utils/dynamodb-client.js');
    vi.mocked(docClient.send).mockResolvedValueOnce({} as never);
    await expect(splitSegmentRecord({ sessionId: 's1', original, first, second })).resolves.toBe(true);
    const sent = vi.mocked(docClient.send).mock.calls[0]![0] as unknown as {
      input: { TransactItems: Array<Record<string, { Item?: Record<string, unknown>; ExpressionAttributeValues?: Record<string, unknown> }>> };
    };
    const items = sent.input.TransactItems;
    expect(items).toHaveLength(3);
    expect(items[0]!['Update']!.ExpressionAttributeValues![':splitInto']).toEqual(['a', 'b']);
    expect(items[1]!['Put']!.Item).toMatchObject({
      SK: 'SEGMENT#00010.000#a',
      splitFrom: 'seg-1',
      consensusStatus: 'UNDECIDED',
    });
    expect(items[2]!['Put']!.Item).toMatchObject({ SK: 'SEGMENT#00015.000#b', speakerLabel: 'spk_1' });
  });

  it('returns false when the transaction is cancelled by a failed condition', async () => {
    const { docClient } = await import('../utils/dynamodb-client.js');
    const err = new Error('cancelled');
    err.name = 'TransactionCanceledException';
    vi.mocked(docClient.send).mockRejectedValueOnce(err);
    await expect(splitSegmentRecord({ sessionId: 's1', original, first, second })).resolves.toBe(false);
  });
});

describe('unsplitSegmentRecord', () => {
  const rec = (segmentId: string, sk: string) => ({
    pk: 'SESSION#s1',
    sk,
    segmentId,
    originalText: 't',
    consensusStatus: 'UNDECIDED' as const,
    deleted: false,
    startTime: 0,
    endTime: 1,
  });
  const original = { ...rec('orig', 'SEGMENT#00000.000#orig'), splitInto: ['a', 'b'] as [string, string] };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('restores the original and deletes both halves only while they are untouched', async () => {
    const { docClient } = await import('../utils/dynamodb-client.js');
    vi.mocked(docClient.send).mockResolvedValueOnce({} as never);
    await expect(
      unsplitSegmentRecord({
        original,
        firstHalf: rec('a', 'SEGMENT#00000.000#a'),
        secondHalf: rec('b', 'SEGMENT#00000.500#b'),
      })
    ).resolves.toBe(true);
    const sent = vi.mocked(docClient.send).mock.calls[0]![0] as unknown as {
      input: { TransactItems: Array<Record<string, Record<string, unknown>>> };
    };
    const [update, del1, del2] = sent.input.TransactItems;
    expect(update!['Update']!['UpdateExpression']).toContain('REMOVE deleted, consensusText, splitInto');
    expect(update!['Update']!['ConditionExpression']).toBe('splitInto = :halves');
    expect(del1!['Delete']!['Key']).toEqual({ PK: 'SESSION#s1', SK: 'SEGMENT#00000.000#a' });
    expect(del2!['Delete']!['ConditionExpression']).toContain('consensusStatus = :undecided');
  });

  it('returns false when a condition fails', async () => {
    const { docClient } = await import('../utils/dynamodb-client.js');
    const err = new Error('cancelled');
    err.name = 'TransactionCanceledException';
    vi.mocked(docClient.send).mockRejectedValueOnce(err);
    await expect(
      unsplitSegmentRecord({ original, firstHalf: rec('a', 'k1'), secondHalf: rec('b', 'k2') })
    ).resolves.toBe(false);
  });
});

describe('segments replaced by a split', () => {
  it('are left out of getSessionSegments', async () => {
    const { docClient } = await import('../utils/dynamodb-client.js');
    vi.mocked(docClient.send).mockResolvedValueOnce({
      Items: [
        { segmentId: 'orig', startTime: 0, originalText: 'ab', splitInto: ['a', 'b'] },
        { segmentId: 'a', startTime: 0, originalText: 'a' },
      ],
    } as never);
    const result = await getSessionSegments('s1');
    expect(result.map((s) => s.segmentId)).toEqual(['a']);
  });
});

describe('splitSegmentRecord on a segment that came from a split', () => {
  it('links the new halves to the segment being split, not to the first original', async () => {
    const { docClient } = await import('../utils/dynamodb-client.js');
    vi.mocked(docClient.send).mockResolvedValueOnce({} as never);
    const half = {
      pk: 'SESSION#s1',
      sk: 'SEGMENT#00010.000#h1',
      segmentId: 'h1',
      originalText: 'ab',
      consensusStatus: 'UNDECIDED' as const,
      deleted: false,
      startTime: 10,
      endTime: 16,
      splitFrom: 'orig',
    };
    await splitSegmentRecord({
      sessionId: 's1',
      original: half,
      first: { segmentId: 'x', startTime: 10, endTime: 13, originalText: 'a' },
      second: { segmentId: 'y', startTime: 13, endTime: 16, originalText: 'b' },
    });
    const sent = vi.mocked(docClient.send).mock.calls[0]![0] as unknown as {
      input: { TransactItems: Array<Record<string, { Item?: Record<string, unknown>; Key?: unknown }>> };
    };
    const [update, putX, putY] = sent.input.TransactItems;
    expect(update!['Update']!.Key).toEqual({ PK: 'SESSION#s1', SK: 'SEGMENT#00010.000#h1' });
    expect(putX!['Put']!.Item!['splitFrom']).toBe('h1');
    expect(putY!['Put']!.Item!['splitFrom']).toBe('h1');
  });
});

describe('saveSegmentDraft', () => {
  it('updates draft attributes conditionally and reports a missing segment as false', async () => {
    const { saveSegmentDraft } = await import('./segment-repository.js');
    const { docClient } = await import('../utils/dynamodb-client.js');
    const params = {
      sessionId: 's1', sk: 'SEGMENT#0#a', draftText: 't', draftBaseHash: 'h', draftVersion: 'v1', draftGeneratedAt: 'now',
    };
    vi.mocked(docClient.send).mockResolvedValueOnce({} as never);
    expect(await saveSegmentDraft(params)).toBe(true);
    const input = (vi.mocked(docClient.send).mock.calls.at(-1)?.[0] as { input: Record<string, any> }).input;
    expect(input.ConditionExpression).toBe('attribute_exists(PK)');
    expect(input.Key).toEqual({ PK: 'SESSION#s1', SK: 'SEGMENT#0#a' });

    vi.mocked(docClient.send).mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'ConditionalCheckFailedException' }));
    expect(await saveSegmentDraft(params)).toBe(false);
  });
});

describe('markSegmentDraftChecked', () => {
  it('sets the markers, removes a stale draftText and reports a missing segment as false', async () => {
    const { markSegmentDraftChecked } = await import('./segment-repository.js');
    const { docClient } = await import('../utils/dynamodb-client.js');
    const params = { sessionId: 's1', sk: 'SEGMENT#0#a', draftBaseHash: 'h', draftVersion: 'v1', draftGeneratedAt: 'now' };
    vi.mocked(docClient.send).mockResolvedValueOnce({} as never);
    expect(await markSegmentDraftChecked(params)).toBe(true);
    const input = (vi.mocked(docClient.send).mock.calls.at(-1)?.[0] as { input: Record<string, any> }).input;
    expect(input.UpdateExpression).toContain('REMOVE draftText');
    expect(input.UpdateExpression).not.toContain('draftText =');
    expect(input.ConditionExpression).toBe('attribute_exists(PK)');
    expect(input.Key).toEqual({ PK: 'SESSION#s1', SK: 'SEGMENT#0#a' });
    vi.mocked(docClient.send).mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'ConditionalCheckFailedException' }));
    expect(await markSegmentDraftChecked(params)).toBe(false);
  });
});
describe('getSessionSegments pagination', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('follows LastEvaluatedKey and combines the segments of every page', async () => {
    const { docClient } = await import('../utils/dynamodb-client.js');
    const lastKey = { PK: 'SESSION#s1', SK: 'SEGMENT#0001' };
    vi.mocked(docClient.send)
      .mockResolvedValueOnce({
        Items: [{ segmentId: 'seg1', startTime: 0, originalText: 'first' }],
        LastEvaluatedKey: lastKey,
      } as never)
      .mockResolvedValueOnce({
        Items: [{ segmentId: 'seg2', startTime: 1, originalText: 'second' }],
      } as never);

    const segments = await getSessionSegments('s1');

    expect(segments.map((s) => s.segmentId)).toEqual(['seg1', 'seg2']);
    expect(docClient.send).toHaveBeenCalledTimes(2);
    expect(
      (vi.mocked(docClient.send).mock.calls[1]![0] as unknown as { input: Record<string, unknown> }).input[
        'ExclusiveStartKey'
      ]
    ).toEqual(lastKey);
  });
});
