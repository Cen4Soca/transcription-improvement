import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  save,
  getById,
  getBySessionId,
  deleteById,
  listByTeam,
  markScreenTextDisabled,
  tryStartScreenTextJob,
  markScreenTextInProgress,
  publishScreenTextGeneration,
  failScreenTextJob,
} from './media-file-repository.js';
import type { MediaFile } from '../types/media-file.js';

const mockSend = vi.fn();

vi.mock('../utils/dynamodb-client.js', () => ({
  docClient: { send: (...args: unknown[]) => mockSend(...args) },
  TABLE_NAME: 'TestTable',
}));

describe('media-file-repository', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const sampleMediaFile: MediaFile = {
    mediaFileId: 'media-001',
    filename: 'meeting.mp3',
    s3Key: 'media/media-001/meeting.mp3',
    contentType: 'audio/mpeg',
    fileSize: 1024000,
    uploadedBy: 'user-001',
    teamId: 'team-001',
    status: 'UPLOADED',
    sessionId: 'session-001',
    createdAt: '2024-01-15T10:30:00.000Z',
    updatedAt: '2024-01-15T10:30:00.000Z',
  };

  describe('save', () => {
    it('should correctly construct PK/SK/GSI keys and call PutCommand', async () => {
      mockSend.mockResolvedValue({});

      await save(sampleMediaFile);

      expect(mockSend).toHaveBeenCalledOnce();

      const command = mockSend.mock.calls[0][0];
      const input = command.input;

      expect(input.TableName).toBe('TestTable');
      expect(input.Item.PK).toBe('MEDIA#media-001');
      expect(input.Item.SK).toBe('METADATA');
      expect(input.Item.GSI1PK).toBe('TEAM#team-001');
      expect(input.Item.GSI1SK).toBe('MEDIA#2024-01-15T10:30:00.000Z#media-001');
      expect(input.Item.GSI2PK).toBe('USER#user-001');
      expect(input.Item.GSI2SK).toBe('MEDIA#2024-01-15T10:30:00.000Z#media-001');
      expect(input.Item.entityType).toBe('MediaFile');
      expect(input.Item.mediaFileId).toBe('media-001');
      expect(input.Item.filename).toBe('meeting.mp3');
      expect(input.Item.s3Key).toBe('media/media-001/meeting.mp3');
      expect(input.Item.contentType).toBe('audio/mpeg');
      expect(input.Item.fileSize).toBe(1024000);
      expect(input.Item.uploadedBy).toBe('user-001');
      expect(input.Item.status).toBe('UPLOADED');
    });

    it('should not set GSI1 keys when teamId is undefined', async () => {
      mockSend.mockResolvedValue({});

      const recordWithoutTeam: MediaFile = {
        ...sampleMediaFile,
        teamId: undefined,
      };

      await save(recordWithoutTeam);

      const command = mockSend.mock.calls[0][0];
      const input = command.input;

      expect(input.Item.GSI1PK).toBeUndefined();
      expect(input.Item.GSI1SK).toBeUndefined();
      // GSI2 should still be set
      expect(input.Item.GSI2PK).toBe('USER#user-001');
      expect(input.Item.GSI2SK).toBe('MEDIA#2024-01-15T10:30:00.000Z#media-001');
    });
  });

  describe('getById', () => {
    it('should return MediaFile when found', async () => {
      mockSend.mockResolvedValue({
        Item: {
          PK: 'MEDIA#media-001',
          SK: 'METADATA',
          mediaFileId: 'media-001',
          filename: 'meeting.mp3',
          s3Key: 'media/media-001/meeting.mp3',
          contentType: 'audio/mpeg',
          fileSize: 1024000,
          uploadedBy: 'user-001',
          teamId: 'team-001',
          status: 'UPLOADED',
          sessionId: 'session-001',
          createdAt: '2024-01-15T10:30:00.000Z',
          updatedAt: '2024-01-15T10:30:00.000Z',
        },
      });

      const result = await getById('media-001');

      expect(result).not.toBeNull();
      expect(result!.mediaFileId).toBe('media-001');
      expect(result!.filename).toBe('meeting.mp3');
      expect(result!.status).toBe('UPLOADED');

      const command = mockSend.mock.calls[0][0];
      const input = command.input;

      expect(input.TableName).toBe('TestTable');
      expect(input.Key).toEqual({
        PK: 'MEDIA#media-001',
        SK: 'METADATA',
      });
    });

    it('should return null when not found', async () => {
      mockSend.mockResolvedValue({ Item: undefined });

      const result = await getById('non-existent');

      expect(result).toBeNull();
    });
  });

  describe('getBySessionId', () => {
    it('should return MediaFile matching sessionId via Scan', async () => {
      mockSend.mockResolvedValue({
        Items: [
          {
            mediaFileId: 'media-001',
            filename: 'meeting.mp3',
            s3Key: 'media/media-001/meeting.mp3',
            contentType: 'audio/mpeg',
            fileSize: 1024000,
            uploadedBy: 'user-001',
            teamId: 'team-001',
            status: 'COMPLETED',
            sessionId: 'session-001',
            createdAt: '2024-01-15T10:30:00.000Z',
            updatedAt: '2024-01-15T10:30:00.000Z',
          },
        ],
      });

      const result = await getBySessionId('session-001');

      expect(result).not.toBeNull();
      expect(result!.mediaFileId).toBe('media-001');
      expect(result!.sessionId).toBe('session-001');

      const command = mockSend.mock.calls[0][0];
      const input = command.input;

      expect(input.TableName).toBe('TestTable');
      expect(input.FilterExpression).toBe('entityType = :entityType AND sessionId = :sessionId');
      expect(input.ExpressionAttributeValues[':entityType']).toBe('MediaFile');
      expect(input.ExpressionAttributeValues[':sessionId']).toBe('session-001');
    });

    it('should return null when no items match', async () => {
      mockSend.mockResolvedValue({ Items: [] });

      const result = await getBySessionId('non-existent');

      expect(result).toBeNull();
    });

    it('should return null when Items is undefined', async () => {
      mockSend.mockResolvedValue({});

      const result = await getBySessionId('non-existent');

      expect(result).toBeNull();
    });

    it('should follow LastEvaluatedKey and find a MediaFile on a later Scan page', async () => {
      // A Scan returns at most 1 MB per page and filters afterwards, so the match can be on page 3.
      mockSend
        .mockResolvedValueOnce({ Items: [], LastEvaluatedKey: { PK: 'k1', SK: 'METADATA' } })
        .mockResolvedValueOnce({ Items: [], LastEvaluatedKey: { PK: 'k2', SK: 'METADATA' } })
        .mockResolvedValueOnce({
          Items: [
            {
              mediaFileId: 'media-late',
              filename: 'late.mp4',
              s3Key: 'media/media-late/late.mp4',
              contentType: 'video/mp4',
              fileSize: 1,
              uploadedBy: 'user-001',
              status: 'COMPLETED',
              sessionId: 'session-late',
              createdAt: '2024-01-15T10:30:00.000Z',
              updatedAt: '2024-01-15T10:30:00.000Z',
            },
          ],
        });

      const result = await getBySessionId('session-late');

      expect(result?.mediaFileId).toBe('media-late');
      expect(mockSend).toHaveBeenCalledTimes(3);
      expect(mockSend.mock.calls[1][0].input.ExclusiveStartKey).toEqual({ PK: 'k1', SK: 'METADATA' });
      expect(mockSend.mock.calls[2][0].input.ExclusiveStartKey).toEqual({ PK: 'k2', SK: 'METADATA' });
    });

    it('should return null after reading every page without a match', async () => {
      mockSend
        .mockResolvedValueOnce({ Items: [], LastEvaluatedKey: { PK: 'k1', SK: 'METADATA' } })
        .mockResolvedValueOnce({ Items: [] });

      expect(await getBySessionId('none')).toBeNull();
      expect(mockSend).toHaveBeenCalledTimes(2);
    });
  });

  describe('deleteById', () => {
    it('should call DeleteCommand with correct key', async () => {
      mockSend.mockResolvedValue({});

      await deleteById('media-001');

      expect(mockSend).toHaveBeenCalledOnce();

      const command = mockSend.mock.calls[0][0];
      const input = command.input;

      expect(input.TableName).toBe('TestTable');
      expect(input.Key).toEqual({
        PK: 'MEDIA#media-001',
        SK: 'METADATA',
      });
    });
  });

  describe('listByTeam', () => {
    it('should query GSI1 with correct key condition', async () => {
      mockSend.mockResolvedValue({
        Items: [
          {
            mediaFileId: 'media-001',
            filename: 'meeting.mp3',
            s3Key: 'media/media-001/meeting.mp3',
            contentType: 'audio/mpeg',
            fileSize: 1024000,
            uploadedBy: 'user-001',
            teamId: 'team-001',
            status: 'UPLOADED',
            createdAt: '2024-01-15T10:30:00.000Z',
            updatedAt: '2024-01-15T10:30:00.000Z',
          },
          {
            mediaFileId: 'media-002',
            filename: 'interview.wav',
            s3Key: 'media/media-002/interview.wav',
            contentType: 'audio/wav',
            fileSize: 2048000,
            uploadedBy: 'user-002',
            teamId: 'team-001',
            status: 'COMPLETED',
            createdAt: '2024-01-16T10:30:00.000Z',
            updatedAt: '2024-01-16T10:30:00.000Z',
          },
        ],
      });

      const result = await listByTeam('team-001');

      expect(result).toHaveLength(2);
      expect(result[0].mediaFileId).toBe('media-001');
      expect(result[1].mediaFileId).toBe('media-002');

      const command = mockSend.mock.calls[0][0];
      const input = command.input;

      expect(input.TableName).toBe('TestTable');
      expect(input.IndexName).toBe('GSI1');
      expect(input.KeyConditionExpression).toBe('GSI1PK = :gsi1pk AND begins_with(GSI1SK, :prefix)');
      expect(input.ExpressionAttributeValues[':gsi1pk']).toBe('TEAM#team-001');
      expect(input.ExpressionAttributeValues[':prefix']).toBe('MEDIA#');
      expect(input.ScanIndexForward).toBe(false);
    });

    it('should return empty array when no items found', async () => {
      mockSend.mockResolvedValue({ Items: [] });

      const result = await listByTeam('team-empty');

      expect(result).toEqual([]);
    });

    it('should return empty array when Items is undefined', async () => {
      mockSend.mockResolvedValue({});

      const result = await listByTeam('team-empty');

      expect(result).toEqual([]);
    });
  });
});

describe('media-file-repository: screen-text state', () => {
  function conditionalFailure(): Error {
    const error = new Error('ConditionalCheckFailedException');
    error.name = 'ConditionalCheckFailedException';
    return error;
  }
  const stats = {
    candidateFrames: 40,
    selectedFrames: 30,
    thinned: true,
    ocrFailedFrames: 0,
    lineCount: 120,
    termCount: 15,
    termExtractionFailed: false,
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('save persists ocrEnabled', async () => {
    mockSend.mockResolvedValue({});
    await save({
      mediaFileId: 'media-9',
      filename: 'a.mp4',
      s3Key: 'media/media-9/a.mp4',
      contentType: 'video/mp4',
      fileSize: 1,
      uploadedBy: 'user-1',
      status: 'UPLOADING',
      ocrEnabled: false,
      createdAt: '2026-11-28T00:00:00.000Z',
      updatedAt: '2026-11-28T00:00:00.000Z',
    });
    expect(mockSend.mock.calls[0][0].input.Item.ocrEnabled).toBe(false);
  });

  it('getById maps the screen-text attributes', async () => {
    mockSend.mockResolvedValue({
      Item: {
        mediaFileId: 'media-9',
        filename: 'a.mp4',
        s3Key: 'k',
        contentType: 'video/mp4',
        fileSize: 1,
        uploadedBy: 'user-1',
        status: 'UPLOADED',
        ocrEnabled: true,
        screenTextStatus: 'COMPLETED',
        screenTextJobId: 'job-2',
        screenTextActiveJobId: 'job-2',
        screenTextStats: stats,
        createdAt: 'c',
        updatedAt: 'u',
      },
    });
    const media = await getById('media-9');
    expect(media?.ocrEnabled).toBe(true);
    expect(media?.screenTextStatus).toBe('COMPLETED');
    expect(media?.screenTextActiveJobId).toBe('job-2');
    expect(media?.screenTextStats).toEqual(stats);
  });

  describe('markScreenTextDisabled', () => {
    it('only writes when no state exists yet', async () => {
      mockSend.mockResolvedValue({});
      expect(await markScreenTextDisabled('media-9')).toBe(true);
      const input = mockSend.mock.calls[0][0].input;
      expect(input.ConditionExpression).toBe('attribute_exists(PK) AND attribute_not_exists(screenTextStatus)');
      expect(input.ExpressionAttributeValues[':disabled']).toBe('DISABLED');
      expect(input.ExpressionAttributeValues[':false']).toBe(false);
    });

    it('returns false (and never overwrites) when a state already exists', async () => {
      mockSend.mockRejectedValue(conditionalFailure());
      expect(await markScreenTextDisabled('media-9')).toBe(false);
    });
  });

  describe('tryStartScreenTextJob', () => {
    it('claims the job: PENDING, new jobId, OCR enabled, previous error cleared', async () => {
      mockSend.mockResolvedValue({});
      expect(await tryStartScreenTextJob('media-9', 'job-3', '2026-11-28T00:00:00.000Z')).toBe(true);
      const input = mockSend.mock.calls[0][0].input;
      expect(input.UpdateExpression).toContain('screenTextStatus = :pending');
      expect(input.UpdateExpression).toContain('ocrEnabled = :true');
      expect(input.UpdateExpression).toContain('REMOVE screenTextErrorCode, screenTextExecutionArn');
      expect(input.ExpressionAttributeValues[':jobId']).toBe('job-3');
    });

    it('refuses a second start while a job is PENDING/IN_PROGRESS, unless it is stale', async () => {
      mockSend.mockResolvedValue({});
      await tryStartScreenTextJob('media-9', 'job-3', '2026-11-28T00:00:00.000Z');
      const input = mockSend.mock.calls[0][0].input;
      expect(input.ConditionExpression).toContain('NOT (screenTextStatus IN (:pending, :inProgress))');
      expect(input.ConditionExpression).toContain('screenTextUpdatedAt < :staleBefore');
      expect(input.ExpressionAttributeValues[':staleBefore']).toBe('2026-11-28T00:00:00.000Z');

      mockSend.mockRejectedValue(conditionalFailure());
      expect(await tryStartScreenTextJob('media-9', 'job-4', '2026-11-28T00:00:00.000Z')).toBe(false);
    });
  });

  describe('markScreenTextInProgress', () => {
    it('only updates the run that matches the current jobId', async () => {
      mockSend.mockResolvedValue({});
      expect(await markScreenTextInProgress('media-9', 'job-3', 'arn:exec')).toBe(true);
      expect(mockSend.mock.calls[0][0].input.ConditionExpression).toContain('screenTextJobId = :jobId');
      mockSend.mockRejectedValue(conditionalFailure());
      expect(await markScreenTextInProgress('media-9', 'job-old', 'arn:exec')).toBe(false);
    });
  });

  describe('publishScreenTextGeneration', () => {
    it('publishes the generation and returns the superseded one for cleanup', async () => {
      mockSend.mockResolvedValue({ Attributes: { screenTextActiveJobId: 'job-2' } });
      const result = await publishScreenTextGeneration('media-9', 'job-3', stats);
      expect(result).toEqual({ published: true, previousActiveJobId: 'job-2' });
      const input = mockSend.mock.calls[0][0].input;
      expect(input.UpdateExpression).toContain('screenTextActiveJobId = :jobId');
      expect(input.ConditionExpression).toContain('screenTextJobId = :jobId');
      expect(input.ReturnValues).toBe('UPDATED_OLD');
    });

    it('reports no previous generation on a first run or when re-publishing the same one', async () => {
      mockSend.mockResolvedValueOnce({ Attributes: undefined });
      expect(await publishScreenTextGeneration('media-9', 'job-3', stats)).toEqual({ published: true, previousActiveJobId: undefined });
      mockSend.mockResolvedValueOnce({ Attributes: { screenTextActiveJobId: 'job-3' } });
      expect(await publishScreenTextGeneration('media-9', 'job-3', stats)).toEqual({ published: true, previousActiveJobId: undefined });
    });

    it('does not publish a stale run or a deleted media', async () => {
      mockSend.mockRejectedValue(conditionalFailure());
      expect(await publishScreenTextGeneration('media-9', 'job-old', stats)).toEqual({ published: false });
    });
  });

  describe('failScreenTextJob', () => {
    it('records FAILED with the error code for the current run, optionally with stats', async () => {
      mockSend.mockResolvedValue({});
      expect(await failScreenTextJob('media-9', 'job-3', 'SCREEN_TEXT_EXTRACTION_FAILED', stats)).toBe(true);
      const input = mockSend.mock.calls[0][0].input;
      expect(input.UpdateExpression).toContain('screenTextStatus = :failed');
      expect(input.UpdateExpression).toContain('screenTextStats = :stats');
      expect(input.ExpressionAttributeValues[':errorCode']).toBe('SCREEN_TEXT_EXTRACTION_FAILED');
    });

    it('omits stats when not provided, and ignores stale runs', async () => {
      mockSend.mockResolvedValueOnce({});
      await failScreenTextJob('media-9', 'job-3', 'SCREEN_TEXT_VIDEO_TOO_LONG');
      expect(mockSend.mock.calls[0][0].input.UpdateExpression).not.toContain('screenTextStats');
      mockSend.mockRejectedValueOnce(conditionalFailure());
      expect(await failScreenTextJob('media-9', 'job-old', 'X')).toBe(false);
    });
  });
});
