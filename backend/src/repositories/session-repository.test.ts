import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  updateSessionSpeakerLabels,
  getSegmentSpeakerLabels,
  setSessionMediaFileId,
  getSessionById,
  getAllSessions,
} from './session-repository.js';

const mockSend = vi.fn();

vi.mock('../utils/dynamodb-client.js', () => ({
  docClient: { send: (...args: unknown[]) => mockSend(...args) },
  TABLE_NAME: 'TestTable',
}));

describe('session-repository speaker labels', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('updateSessionSpeakerLabels', () => {
    it('writes the labels with a SET UpdateExpression and returns the updated record', async () => {
      mockSend.mockResolvedValue({
        Attributes: {
          sessionId: 'session-001',
          name: 'Session',
          status: 'IN_PROGRESS',
          assignedReviewerCount: 2,
          consensusThreshold: 67,
          speakerLabels: ['spk_0', 'spk_1'],
          createdAt: '2024-01-01T00:00:00.000Z',
          updatedAt: '2024-01-02T00:00:00.000Z',
        },
      });

      const result = await updateSessionSpeakerLabels('session-001', [
        'spk_0',
        'spk_1',
      ]);

      expect(mockSend).toHaveBeenCalledOnce();
      const input = mockSend.mock.calls[0][0].input;
      expect(input.TableName).toBe('TestTable');
      expect(input.Key).toEqual({ PK: 'SESSION#session-001', SK: 'METADATA' });
      expect(input.UpdateExpression).toBe(
        'SET speakerLabels = :labels, updatedAt = :updatedAt'
      );
      expect(input.ExpressionAttributeValues[':labels']).toEqual([
        'spk_0',
        'spk_1',
      ]);
      expect(input.ReturnValues).toBe('ALL_NEW');
      expect(result.speakerLabels).toEqual(['spk_0', 'spk_1']);
    });

    it('persists an empty list when all labels are removed', async () => {
      mockSend.mockResolvedValue({
        Attributes: {
          sessionId: 'session-001',
          name: 'Session',
          status: 'IN_PROGRESS',
          assignedReviewerCount: 2,
          consensusThreshold: 67,
          speakerLabels: [],
          createdAt: '2024-01-01T00:00:00.000Z',
          updatedAt: '2024-01-02T00:00:00.000Z',
        },
      });

      const result = await updateSessionSpeakerLabels('session-001', []);

      const input = mockSend.mock.calls[0][0].input;
      expect(input.ExpressionAttributeValues[':labels']).toEqual([]);
      expect(result.speakerLabels).toEqual([]);
    });
  });

  describe('getSegmentSpeakerLabels', () => {
    it('queries segments and returns unique labels in first-appearance order', async () => {
      mockSend.mockResolvedValue({
        Items: [
          { speakerLabel: 'spk_0' },
          { speakerLabel: 'spk_1' },
          { speakerLabel: 'spk_0' },
          { speakerLabel: 'spk_2' },
        ],
      });

      const result = await getSegmentSpeakerLabels('session-001');

      const input = mockSend.mock.calls[0][0].input;
      expect(input.KeyConditionExpression).toBe(
        'PK = :pk AND begins_with(SK, :prefix)'
      );
      expect(input.ExpressionAttributeValues).toEqual({
        ':pk': 'SESSION#session-001',
        ':prefix': 'SEGMENT#',
      });
      expect(result).toEqual(['spk_0', 'spk_1', 'spk_2']);
    });

    it('skips segments without a speaker label', async () => {
      mockSend.mockResolvedValue({
        Items: [
          { speakerLabel: 'spk_0' },
          {},
          { speakerLabel: undefined },
          { speakerLabel: 'spk_1' },
        ],
      });

      const result = await getSegmentSpeakerLabels('session-001');

      expect(result).toEqual(['spk_0', 'spk_1']);
    });

    it('returns an empty array when there are no segments', async () => {
      mockSend.mockResolvedValue({ Items: [] });

      const result = await getSegmentSpeakerLabels('session-001');

      expect(result).toEqual([]);
    });
  });
});

describe('session-repository media link', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('setSessionMediaFileId writes the denormalised link only when the session exists', async () => {
    mockSend.mockResolvedValue({});
    await setSessionMediaFileId('session-001', 'media-001');
    const input = mockSend.mock.calls[0][0].input;
    expect(input.Key).toEqual({ PK: 'SESSION#session-001', SK: 'METADATA' });
    expect(input.UpdateExpression).toBe('SET mediaFileId = :mediaFileId');
    expect(input.ConditionExpression).toBe('attribute_exists(PK)');
    expect(input.ExpressionAttributeValues[':mediaFileId']).toBe('media-001');
  });

  it('setSessionMediaFileId ignores a session that was deleted meanwhile, and rethrows other errors', async () => {
    const gone = new Error('gone');
    gone.name = 'ConditionalCheckFailedException';
    mockSend.mockRejectedValueOnce(gone);
    await expect(setSessionMediaFileId('session-001', 'media-001')).resolves.toBeUndefined();
    mockSend.mockRejectedValueOnce(new Error('boom'));
    await expect(setSessionMediaFileId('session-001', 'media-001')).rejects.toThrow('boom');
  });

  it('getSessionById maps the denormalised mediaFileId', async () => {
    mockSend.mockResolvedValue({
      Item: {
        sessionId: 'session-001',
        name: 'Session',
        status: 'IN_PROGRESS',
        mediaFileId: 'media-001',
        assignedReviewerCount: 0,
        consensusThreshold: 67,
        createdAt: 'c',
        updatedAt: 'u',
      },
    });
    const session = await getSessionById('session-001');
    expect(session?.mediaFileId).toBe('media-001');
  });
});

describe('session-repository getAllSessions (scan fallback)', () => {
  beforeEach(() => {
    mockSend.mockReset();
  });

  const sessionItem = (id: string) => ({
    sessionId: id,
    name: id,
    status: 'PENDING',
    assignedReviewerCount: 0,
    consensusThreshold: 67,
    createdAt: 'c',
    updatedAt: 'u',
  });

  it('reads every Scan page, so sessions beyond the first 1 MB are not lost', async () => {
    mockSend
      .mockResolvedValueOnce({ Items: [] }) // GSI1 ALL_SESSIONS is empty -> fall back to a Scan
      .mockResolvedValueOnce({ Items: [sessionItem('old')], LastEvaluatedKey: { PK: 'k1', SK: 'METADATA' } })
      .mockResolvedValueOnce({ Items: [], LastEvaluatedKey: { PK: 'k2', SK: 'METADATA' } })
      .mockResolvedValueOnce({ Items: [sessionItem('new')] });

    const sessions = await getAllSessions();

    expect(sessions.map((s) => s.sessionId)).toEqual(['old', 'new']);
    expect(mockSend).toHaveBeenCalledTimes(4);
    expect(mockSend.mock.calls[2][0].input.ExclusiveStartKey).toEqual({ PK: 'k1', SK: 'METADATA' });
    expect(mockSend.mock.calls[3][0].input.ExclusiveStartKey).toEqual({ PK: 'k2', SK: 'METADATA' });
  });
});
