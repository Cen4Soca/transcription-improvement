import { describe, it, expect, vi, beforeEach } from 'vitest';
import { validateCorrectionInput, createCorrection } from './correction-service.js';
import type { AuthUser } from '../utils/auth-middleware.js';

vi.mock('../repositories/session-repository.js', () => ({
  addParticipant: vi.fn().mockResolvedValue(true),
  getSessionById: vi.fn(),
}));

vi.mock('../repositories/correction-repository.js', () => ({
  saveCorrection: vi.fn(),
  updateSessionStatusToInProgress: vi.fn(),
}));

vi.mock('../repositories/segment-repository.js', () => ({
  getSegmentRecord: vi.fn(),
}));
import { getSegmentRecord } from '../repositories/segment-repository.js';
import {
  saveCorrection,
  updateSessionStatusToInProgress,
} from '../repositories/correction-repository.js';
import { getSessionById } from '../repositories/session-repository.js';
import type { SessionRecord } from '../repositories/session-repository.js';

const mockSaveCorrection = vi.mocked(saveCorrection);
const mockUpdateSessionStatus = vi.mocked(updateSessionStatusToInProgress);
const mockGetSessionById = vi.mocked(getSessionById);
const mockGetSegmentRecord = vi.mocked(getSegmentRecord);
const liveSegment = { segmentId: 'seg-001' } as never;

function makeSession(status: SessionRecord['status']): SessionRecord {
  return {
    sessionId: 'session-001',
    name: 'Sample',
    status,
    assignedReviewerCount: 0,
    consensusThreshold: 67,
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
  };
}

describe('correction-service', () => {
  describe('validateCorrectionInput', () => {
    const validInput = {
      correctionId: 'corr-001',
      segmentId: 'seg-001',
      correctionType: 'TEXT',
      beforeText: 'original text',
      afterText: 'corrected text',
    };

    it('should accept valid TEXT correction input', () => {
      const result = validateCorrectionInput(validInput);
      expect(result).toEqual({
        correctionId: 'corr-001',
        segmentId: 'seg-001',
        correctionType: 'TEXT',
        beforeText: 'original text',
        afterText: 'corrected text',
        beforeSpeaker: undefined,
        afterSpeaker: undefined,
        affectedSegmentCount: undefined,
      });
    });

    it('should accept valid SPEAKER correction input with optional fields', () => {
      const input = {
        ...validInput,
        correctionType: 'SPEAKER',
        beforeSpeaker: 'spk_0',
        afterSpeaker: 'spk_1',
      };
      const result = validateCorrectionInput(input);
      expect(result.correctionType).toBe('SPEAKER');
      expect(result.beforeSpeaker).toBe('spk_0');
      expect(result.afterSpeaker).toBe('spk_1');
    });

    it('should accept valid SPEAKER_RENAME correction input', () => {
      const input = {
        ...validInput,
        correctionType: 'SPEAKER_RENAME',
        beforeSpeaker: 'spk_0',
        afterSpeaker: 'Tanaka',
        affectedSegmentCount: 5,
      };
      const result = validateCorrectionInput(input);
      expect(result.correctionType).toBe('SPEAKER_RENAME');
      expect(result.affectedSegmentCount).toBe(5);
    });

    it('should accept SPEAKER_RENAME with an empty segmentId (bulk rename)', () => {
      // Regression (speaker-correction-save-fix): bulk speaker rename is not tied
      // to a specific segment and sends segmentId: ''. An empty string must be
      // accepted; previously `!input.segmentId` rejected it and dropped the save.
      const input = {
        correctionId: 'corr-rename',
        segmentId: '',
        correctionType: 'SPEAKER_RENAME',
        beforeText: '',
        afterText: '',
        beforeSpeaker: 'spk_0',
        afterSpeaker: 'Tanaka',
        affectedSegmentCount: 3,
      };
      const result = validateCorrectionInput(input);
      expect(result.segmentId).toBe('');
      expect(result.beforeSpeaker).toBe('spk_0');
      expect(result.afterSpeaker).toBe('Tanaka');
      expect(result.affectedSegmentCount).toBe(3);
    });

    it('should throw validation error when body is null', () => {
      expect(() => validateCorrectionInput(null)).toThrow('Request body is invalid.');
    });

    it('should throw validation error when body is not an object', () => {
      expect(() => validateCorrectionInput('string')).toThrow('Request body is invalid.');
    });

    it('should throw validation error when correctionId is missing', () => {
      const { correctionId, ...input } = validInput;
      expect(() => validateCorrectionInput(input)).toThrow('correctionId is required.');
    });

    it('should throw validation error when segmentId is missing', () => {
      const { segmentId, ...input } = validInput;
      expect(() => validateCorrectionInput(input)).toThrow('segmentId is required.');
    });

    it('should throw validation error when correctionType is invalid', () => {
      const input = { ...validInput, correctionType: 'INVALID' };
      expect(() => validateCorrectionInput(input)).toThrow(
        'correctionType must be one of TEXT, SPEAKER, SPEAKER_RENAME, or DELETE.'
      );
    });

    describe('DELETE corrections', () => {
      const deleteInput = {
        correctionId: 'corr-del-1',
        segmentId: 'seg-1',
        correctionType: 'DELETE',
        beforeText: 'えーと',
        afterText: '__DELETED__',
      };

      it('should accept a valid DELETE correction', () => {
        const result = validateCorrectionInput(deleteInput);
        expect(result.correctionType).toBe('DELETE');
        expect(result.afterText).toBe('__DELETED__');
        expect(result.segmentId).toBe('seg-1');
      });

      it('should reject a DELETE correction with an empty segmentId', () => {
        expect(() => validateCorrectionInput({ ...deleteInput, segmentId: '' })).toThrow(
          'segmentId is required for DELETE corrections.'
        );
      });

      it('should reject a DELETE correction whose afterText is not the marker', () => {
        expect(() => validateCorrectionInput({ ...deleteInput, afterText: '' })).toThrow(
          'afterText must be the deletion marker for DELETE corrections.'
        );
        expect(() => validateCorrectionInput({ ...deleteInput, afterText: 'text' })).toThrow(
          'afterText must be the deletion marker for DELETE corrections.'
        );
      });
    });

    it('should throw validation error when beforeText is missing', () => {
      const { beforeText, ...input } = validInput;
      expect(() => validateCorrectionInput(input)).toThrow('beforeText is required.');
    });

    it('should throw validation error when afterText is missing', () => {
      const { afterText, ...input } = validInput;
      expect(() => validateCorrectionInput(input)).toThrow('afterText is required.');
    });

    it('should accept empty string for beforeText and afterText', () => {
      const input = { ...validInput, beforeText: '', afterText: '' };
      const result = validateCorrectionInput(input);
      expect(result.beforeText).toBe('');
      expect(result.afterText).toBe('');
    });
  });

  describe('createCorrection', () => {
    const mockUser: AuthUser = {
      userId: 'user-001',
      email: 'test@example.com',
      displayName: 'Test User',
      role: 'REVIEWER',
    };

    const validInput = {
      correctionId: 'corr-001',
      segmentId: 'seg-001',
      correctionType: 'TEXT' as const,
      beforeText: 'original',
      afterText: 'corrected',
    };

    beforeEach(() => {
      vi.clearAllMocks();
      // Default: an editable (IN_PROGRESS) session exists.
      mockGetSessionById.mockResolvedValue(makeSession('IN_PROGRESS'));
      // Default: the target segment exists and is not split.
      mockGetSegmentRecord.mockResolvedValue(liveSegment);
    });

    it('rejects a correction on a segment that was split', async () => {
      mockGetSegmentRecord.mockResolvedValue({ splitInto: ['a', 'b'] } as never);
      await expect(createCorrection('session-001', mockUser, validInput)).rejects.toMatchObject({
        errorCode: 'SEGMENT_ALREADY_SPLIT',
      });
      expect(mockSaveCorrection).not.toHaveBeenCalled();
    });

    it('rejects a correction on a segment that no longer exists', async () => {
      mockGetSegmentRecord.mockResolvedValue(null);
      await expect(createCorrection('session-001', mockUser, validInput)).rejects.toMatchObject({
        statusCode: 404,
        errorCode: 'SEGMENT_NOT_FOUND',
      });
      expect(mockSaveCorrection).not.toHaveBeenCalled();
    });

    it('reports a split that committed while the correction was being saved', async () => {
      mockGetSegmentRecord
        .mockResolvedValueOnce(liveSegment)
        .mockResolvedValueOnce({ splitInto: ['a', 'b'] } as never);
      mockSaveCorrection.mockResolvedValue({ duplicate: false } as never);
      await expect(createCorrection('session-001', mockUser, validInput)).rejects.toMatchObject({
        errorCode: 'SEGMENT_ALREADY_SPLIT',
      });
      expect(mockGetSegmentRecord).toHaveBeenLastCalledWith('session-001', 'seg-001', {
        consistent: true,
      });
    });

    it('does not look up a segment for a session-wide SPEAKER_RENAME', async () => {
      mockSaveCorrection.mockResolvedValue({ duplicate: false } as never);
      await createCorrection('session-001', mockUser, {
        correctionId: 'corr-002',
        segmentId: '',
        correctionType: 'SPEAKER_RENAME',
        beforeText: '',
        afterText: '',
        beforeSpeaker: 'spk_0',
        afterSpeaker: 'Alice',
      });
      expect(mockGetSegmentRecord).not.toHaveBeenCalled();
    });

    it('should reject a correction on a COMPLETED session with 400 and not save', async () => {
      mockGetSessionById.mockResolvedValue(makeSession('COMPLETED'));

      await expect(
        createCorrection('session-001', mockUser, validInput)
      ).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION_ERROR' });

      expect(mockSaveCorrection).not.toHaveBeenCalled();
    });

    it('should save correction and update session status on success', async () => {
      mockSaveCorrection.mockResolvedValue({ saved: true, duplicate: false });
      mockUpdateSessionStatus.mockResolvedValue(undefined);

      const result = await createCorrection('session-001', mockUser, validInput);

      expect(result.isDuplicate).toBe(false);
      expect(result.correction.correctionId).toBe('corr-001');
      expect(result.correction.sessionId).toBe('session-001');
      expect(result.correction.userId).toBe('user-001');
      expect(result.correction.createdAt).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}.\d{3}Z$/
      );
      expect(mockSaveCorrection).toHaveBeenCalledOnce();
      expect(mockUpdateSessionStatus).toHaveBeenCalledWith('session-001');
    });

    it('should return isDuplicate true when correction already exists', async () => {
      mockSaveCorrection.mockResolvedValue({ saved: false, duplicate: true });

      const result = await createCorrection('session-001', mockUser, validInput);

      expect(result.isDuplicate).toBe(true);
      expect(mockUpdateSessionStatus).not.toHaveBeenCalled();
    });

    it('should throw internal error on DynamoDB failure', async () => {
      mockSaveCorrection.mockRejectedValue(new Error('DynamoDB timeout'));

      await expect(
        createCorrection('session-001', mockUser, validInput)
      ).rejects.toThrow('Failed to save the correction.');
    });

    it('should include optional fields in the correction record', async () => {
      mockSaveCorrection.mockResolvedValue({ saved: true, duplicate: false });
      mockUpdateSessionStatus.mockResolvedValue(undefined);

      const inputWithOptional = {
        ...validInput,
        correctionType: 'SPEAKER_RENAME' as const,
        beforeSpeaker: 'spk_0',
        afterSpeaker: 'Tanaka',
        affectedSegmentCount: 3,
      };

      const result = await createCorrection('session-001', mockUser, inputWithOptional);

      expect(result.correction.beforeSpeaker).toBe('spk_0');
      expect(result.correction.afterSpeaker).toBe('Tanaka');
      expect(result.correction.affectedSegmentCount).toBe(3);
    });
  });
});
