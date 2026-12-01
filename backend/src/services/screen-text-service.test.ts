import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { S3Client } from '@aws-sdk/client-s3';
import type { SFNClient } from '@aws-sdk/client-sfn';

vi.mock('../repositories/media-file-repository.js', () => ({
  getById: vi.fn(),
  getBySessionId: vi.fn(),
  markScreenTextDisabled: vi.fn(),
  tryStartScreenTextJob: vi.fn(),
  markScreenTextInProgress: vi.fn(),
  failScreenTextJob: vi.fn(),
}));
vi.mock('../repositories/session-repository.js', () => ({
  getSessionById: vi.fn(),
  setSessionMediaFileId: vi.fn(),
}));
vi.mock('../repositories/transcription-job-repository.js', () => ({
  getById: vi.fn(),
}));
vi.mock('../repositories/screen-text-repository.js', () => ({
  listScreenLines: vi.fn(),
  computeLineHash: vi.fn((key: string, start: number) => `h-${key}-${start}`),
}));
vi.mock('./access-control-service.js', () => ({
  canAccessMediaFile: vi.fn(),
  checkSessionAccess: vi.fn(),
}));
vi.mock('./audit-service.js', () => ({
  recordAuditLog: vi.fn().mockResolvedValue(undefined),
}));

import * as mediaFileRepository from '../repositories/media-file-repository.js';
import * as sessionRepository from '../repositories/session-repository.js';
import * as transcriptionJobRepository from '../repositories/transcription-job-repository.js';
import * as screenTextRepository from '../repositories/screen-text-repository.js';
import { canAccessMediaFile, checkSessionAccess } from './access-control-service.js';
import { recordAuditLog } from './audit-service.js';
import {
  getScreenTextForSession,
  getTrainingLines,
  requestExtraction,
  resolveMediaFileIdForSession,
  setS3Client,
  setSfnClient,
  startJobAfterScan,
  staleBeforeIso,
  stopExecutionQuietly,
} from './screen-text-service.js';
import type { AuthUser } from '../utils/auth-middleware.js';

const sfnSend = vi.fn();
const s3Send = vi.fn();

const user: AuthUser = {
  userId: 'user-1',
  email: 'u@example.com',
  displayName: 'U',
  role: 'REVIEWER',
} as AuthUser;

const videoMedia = {
  mediaFileId: 'media-1',
  filename: 'meeting.mp4',
  s3Key: 'media/media-1/meeting.mp4',
  contentType: 'video/mp4',
  fileSize: 100,
  uploadedBy: 'user-1',
  status: 'UPLOADED' as const,
  scanStatus: 'CLEAN' as const,
  createdAt: 'c',
  updatedAt: 'u',
};

const getById = vi.mocked(mediaFileRepository.getById);
const tryStart = vi.mocked(mediaFileRepository.tryStartScreenTextJob);
const markInProgress = vi.mocked(mediaFileRepository.markScreenTextInProgress);
const failJob = vi.mocked(mediaFileRepository.failScreenTextJob);
const markDisabled = vi.mocked(mediaFileRepository.markScreenTextDisabled);

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(recordAuditLog).mockResolvedValue(undefined as never);
  vi.mocked(screenTextRepository.computeLineHash).mockImplementation((key, start) => `h-${key}-${start}`);
  sfnSend.mockReset();
  s3Send.mockReset();
  setSfnClient({ send: sfnSend } as unknown as SFNClient);
  setS3Client({ send: s3Send } as unknown as S3Client);
  process.env.SCREEN_TEXT_STATE_MACHINE_ARN = 'arn:aws:states:ap-northeast-1:111:stateMachine:screen-text';
  process.env.MEDIA_BUCKET_NAME = 'media-bucket';
  tryStart.mockResolvedValue(true);
  markInProgress.mockResolvedValue(true);
  sfnSend.mockResolvedValue({ executionArn: 'arn:exec:1' });
  s3Send.mockResolvedValue({});
});

describe('staleBeforeIso', () => {
  it('is the pipeline timeout plus a 30 minute margin before now', () => {
    const now = new Date('2026-11-28T12:00:00.000Z');
    expect(staleBeforeIso(now, 3600)).toBe('2026-11-28T10:30:00.000Z');
  });
});

describe('startJobAfterScan', () => {
  it('skips media that does not exist', async () => {
    getById.mockResolvedValue(null);
    expect(await startJobAfterScan('media-1')).toEqual({ action: 'SKIPPED', reason: 'MEDIA_NOT_FOUND' });
    expect(sfnSend).not.toHaveBeenCalled();
  });

  it('never starts for audio files', async () => {
    getById.mockResolvedValue({ ...videoMedia, contentType: 'audio/mpeg' });
    expect(await startJobAfterScan('media-1')).toEqual({ action: 'SKIPPED', reason: 'NOT_VIDEO' });
    expect(tryStart).not.toHaveBeenCalled();
  });

  it('never starts for infected or unscanned media', async () => {
    getById.mockResolvedValue({ ...videoMedia, scanStatus: 'INFECTED' });
    expect(await startJobAfterScan('media-1')).toEqual({ action: 'SKIPPED', reason: 'NOT_CLEAN' });
    getById.mockResolvedValue({ ...videoMedia, scanStatus: 'PENDING' });
    expect(await startJobAfterScan('media-1')).toEqual({ action: 'SKIPPED', reason: 'NOT_CLEAN' });
    expect(sfnSend).not.toHaveBeenCalled();
  });

  it('records DISABLED (and runs nothing) when OCR is off', async () => {
    getById.mockResolvedValue({ ...videoMedia, ocrEnabled: false });
    expect(await startJobAfterScan('media-1')).toEqual({ action: 'DISABLED' });
    expect(markDisabled).toHaveBeenCalledWith('media-1');
    expect(tryStart).not.toHaveBeenCalled();
    expect(sfnSend).not.toHaveBeenCalled();
  });

  it('treats a missing ocrEnabled as enabled and starts the pipeline', async () => {
    getById.mockResolvedValue({ ...videoMedia });
    const outcome = await startJobAfterScan('media-1');
    expect(outcome.action).toBe('STARTED');

    const start = sfnSend.mock.calls[0][0].input;
    const input = JSON.parse(start.input);
    expect(start.stateMachineArn).toContain('stateMachine:screen-text');
    expect(start.name).toBe(input.jobId); // idempotent execution name
    expect(input).toMatchObject({
      mediaFileId: 'media-1',
      mediaBucket: 'media-bucket',
      mediaKey: 'media/media-1/meeting.mp4',
    });
    expect(tryStart).toHaveBeenCalledWith('media-1', input.jobId, expect.any(String));
    expect(markInProgress).toHaveBeenCalledWith('media-1', input.jobId, 'arn:exec:1');
  });

  it('does not start again when a state already exists (duplicate event)', async () => {
    getById.mockResolvedValue({ ...videoMedia, screenTextStatus: 'COMPLETED' });
    expect(await startJobAfterScan('media-1')).toEqual({ action: 'SKIPPED', reason: 'ALREADY_PROCESSED' });
    expect(sfnSend).not.toHaveBeenCalled();
  });

  it('skips when another request claimed the job slot first', async () => {
    getById.mockResolvedValue({ ...videoMedia });
    tryStart.mockResolvedValue(false);
    expect(await startJobAfterScan('media-1')).toEqual({ action: 'SKIPPED', reason: 'ALREADY_RUNNING' });
    expect(sfnSend).not.toHaveBeenCalled();
  });

  it('records the run as FAILED when the execution cannot be started', async () => {
    getById.mockResolvedValue({ ...videoMedia });
    sfnSend.mockRejectedValue(new Error('StateMachineDoesNotExist'));
    await expect(startJobAfterScan('media-1')).rejects.toThrow('StateMachineDoesNotExist');
    expect(failJob).toHaveBeenCalledWith('media-1', expect.any(String), 'SCREEN_TEXT_EXTRACTION_FAILED');
  });

  it('fails the run (not leaves it PENDING) when the state machine is not configured', async () => {
    delete process.env.SCREEN_TEXT_STATE_MACHINE_ARN;
    getById.mockResolvedValue({ ...videoMedia });
    await expect(startJobAfterScan('media-1')).rejects.toMatchObject({ statusCode: 500 });
    expect(failJob).toHaveBeenCalled();
    expect(sfnSend).not.toHaveBeenCalled();
  });
});

describe('requestExtraction', () => {
  beforeEach(() => {
    getById.mockResolvedValue({ ...videoMedia, ocrEnabled: false, screenTextStatus: 'DISABLED' });
    vi.mocked(canAccessMediaFile).mockResolvedValue(true);
  });

  it('starts a job for the uploader, audits it and returns the jobId', async () => {
    const result = await requestExtraction(user, 'media-1');
    expect(result.jobId).toMatch(/[0-9a-f-]{36}/);
    expect(s3Send.mock.calls[0][0].input).toEqual({ Bucket: 'media-bucket', Key: 'media/media-1/meeting.mp4' });
    expect(recordAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        operationType: 'SCREEN_TEXT_EXTRACTION_STARTED',
        resourceId: 'media-1',
        resourceType: 'MediaFile',
        actorUserId: 'user-1',
      })
    );
  });

  it('hides media that does not exist with 404', async () => {
    getById.mockResolvedValue(null);
    await expect(requestExtraction(user, 'media-1')).rejects.toMatchObject({
      statusCode: 404,
      errorCode: 'MEDIA_FILE_NOT_FOUND',
    });
  });

  it('hides media the caller cannot access with 404 and touches nothing else', async () => {
    vi.mocked(canAccessMediaFile).mockResolvedValue(false);
    await expect(requestExtraction(user, 'media-1')).rejects.toMatchObject({
      statusCode: 404,
      errorCode: 'MEDIA_FILE_NOT_FOUND',
    });
    expect(s3Send).not.toHaveBeenCalled();
    expect(tryStart).not.toHaveBeenCalled();
  });

  it('rejects audio files', async () => {
    getById.mockResolvedValue({ ...videoMedia, contentType: 'audio/mpeg' });
    await expect(requestExtraction(user, 'media-1')).rejects.toMatchObject({
      statusCode: 400,
      errorCode: 'SCREEN_TEXT_MEDIA_NOT_VIDEO',
    });
  });

  it('rejects when the media object is gone from S3', async () => {
    const notFound = Object.assign(new Error('NotFound'), { name: 'NotFound' });
    s3Send.mockRejectedValue(notFound);
    await expect(requestExtraction(user, 'media-1')).rejects.toMatchObject({
      statusCode: 400,
      errorCode: 'SCREEN_TEXT_MEDIA_OBJECT_MISSING',
    });
    expect(tryStart).not.toHaveBeenCalled();
  });

  it('rethrows unexpected S3 errors', async () => {
    s3Send.mockRejectedValue(new Error('AccessDenied'));
    await expect(requestExtraction(user, 'media-1')).rejects.toThrow('AccessDenied');
  });

  it('rejects infected media and media whose scan is not finished', async () => {
    getById.mockResolvedValue({ ...videoMedia, scanStatus: 'INFECTED' });
    await expect(requestExtraction(user, 'media-1')).rejects.toMatchObject({
      statusCode: 403,
      errorCode: 'MEDIA_MALWARE_DETECTED',
    });
    getById.mockResolvedValue({ ...videoMedia, scanStatus: 'PENDING' });
    await expect(requestExtraction(user, 'media-1')).rejects.toMatchObject({
      statusCode: 403,
      errorCode: 'MEDIA_SCAN_PENDING',
    });
  });

  it('answers 409 while a job is already running, without auditing', async () => {
    tryStart.mockResolvedValue(false);
    await expect(requestExtraction(user, 'media-1')).rejects.toMatchObject({
      statusCode: 409,
      errorCode: 'SCREEN_TEXT_JOB_IN_PROGRESS',
    });
    expect(recordAuditLog).not.toHaveBeenCalled();
    expect(sfnSend).not.toHaveBeenCalled();
  });
});

describe('stopExecutionQuietly', () => {
  it('stops the execution', async () => {
    sfnSend.mockResolvedValue({});
    await stopExecutionQuietly('arn:exec:1');
    expect(sfnSend.mock.calls[0][0].input.executionArn).toBe('arn:exec:1');
  });

  it('never throws, and does nothing without an ARN', async () => {
    sfnSend.mockRejectedValue(new Error('ExecutionDoesNotExist'));
    await expect(stopExecutionQuietly('arn:exec:1')).resolves.toBeUndefined();
    sfnSend.mockClear();
    await stopExecutionQuietly(undefined);
    expect(sfnSend).not.toHaveBeenCalled();
  });
});

describe('resolveMediaFileIdForSession', () => {
  const getSession = vi.mocked(sessionRepository.getSessionById);

  it('uses the denormalised link when present', async () => {
    getSession.mockResolvedValue({ sessionId: 's1', mediaFileId: 'media-1' } as never);
    expect(await resolveMediaFileIdForSession('s1')).toBe('media-1');
    expect(transcriptionJobRepository.getById).not.toHaveBeenCalled();
  });

  it('walks session -> job -> media and writes the link back (self-heal)', async () => {
    getSession.mockResolvedValue({ sessionId: 's1', transcriptionJobId: 'job-1' } as never);
    vi.mocked(transcriptionJobRepository.getById).mockResolvedValue({ mediaFileId: 'media-9' } as never);
    expect(await resolveMediaFileIdForSession('s1')).toBe('media-9');
    expect(sessionRepository.setSessionMediaFileId).toHaveBeenCalledWith('s1', 'media-9');
  });

  it('does not use the table Scan unless allowed', async () => {
    getSession.mockResolvedValue({ sessionId: 's1' } as never);
    expect(await resolveMediaFileIdForSession('s1')).toBeNull();
    expect(mediaFileRepository.getBySessionId).not.toHaveBeenCalled();

    vi.mocked(mediaFileRepository.getBySessionId).mockResolvedValue({ mediaFileId: 'media-3' } as never);
    expect(await resolveMediaFileIdForSession('s1', { allowScan: true })).toBe('media-3');
    expect(sessionRepository.setSessionMediaFileId).toHaveBeenCalledWith('s1', 'media-3');
  });

  it('returns null for an unknown session', async () => {
    getSession.mockResolvedValue(null);
    expect(await resolveMediaFileIdForSession('s1')).toBeNull();
  });
});

describe('getScreenTextForSession', () => {
  const getSession = vi.mocked(sessionRepository.getSessionById);

  it('checks session access first (a denied user never reaches the data)', async () => {
    vi.mocked(checkSessionAccess).mockRejectedValue(Object.assign(new Error('nope'), { statusCode: 404 }));
    await expect(getScreenTextForSession(user, 's1')).rejects.toThrow('nope');
    expect(getSession).not.toHaveBeenCalled();
  });

  it('returns an empty, enabled view when the session has no media', async () => {
    getSession.mockResolvedValue({ sessionId: 's1' } as never);
    vi.mocked(mediaFileRepository.getBySessionId).mockResolvedValue(null);
    expect(await getScreenTextForSession(user, 's1')).toEqual({ ocrEnabled: true, lines: [] });
  });

  it('returns the published generation with stable line ids', async () => {
    getSession.mockResolvedValue({ sessionId: 's1', mediaFileId: 'media-1' } as never);
    getById.mockResolvedValue({
      ...videoMedia,
      screenTextStatus: 'COMPLETED',
      screenTextActiveJobId: 'job-2',
    });
    vi.mocked(screenTextRepository.listScreenLines).mockResolvedValue([
      { mediaFileId: 'media-1', jobId: 'job-2', text: '導入効果', textKey: '導入効果', startSec: 10, endSec: 70, confidence: 99 },
    ]);

    const view = await getScreenTextForSession(user, 's1');

    expect(screenTextRepository.listScreenLines).toHaveBeenCalledWith('media-1', 'job-2');
    expect(view.status).toBe('COMPLETED');
    expect(view.ocrEnabled).toBe(true);
    expect(view.lines).toEqual([{ id: 'h-導入効果-10', text: '導入効果', startSec: 10, endSec: 70 }]);
  });

  it('reports the disabled setting and no lines before anything was extracted', async () => {
    getSession.mockResolvedValue({ sessionId: 's1', mediaFileId: 'media-1' } as never);
    getById.mockResolvedValue({ ...videoMedia, ocrEnabled: false, screenTextStatus: 'DISABLED' });
    const view = await getScreenTextForSession(user, 's1');
    expect(view).toEqual({ status: 'DISABLED', errorCode: undefined, ocrEnabled: false, lines: [] });
    expect(screenTextRepository.listScreenLines).not.toHaveBeenCalled();
  });

  it('surfaces a failure code while still serving the previous generation', async () => {
    getSession.mockResolvedValue({ sessionId: 's1', mediaFileId: 'media-1' } as never);
    getById.mockResolvedValue({
      ...videoMedia,
      screenTextStatus: 'FAILED',
      screenTextErrorCode: 'SCREEN_TEXT_VIDEO_TOO_LONG',
      screenTextActiveJobId: 'job-1',
    });
    vi.mocked(screenTextRepository.listScreenLines).mockResolvedValue([]);
    const view = await getScreenTextForSession(user, 's1');
    expect(view.status).toBe('FAILED');
    expect(view.errorCode).toBe('SCREEN_TEXT_VIDEO_TOO_LONG');
  });

  it('reports an abandoned run (no progress long after the pipeline budget) as FAILED so it can be restarted', async () => {
    getSession.mockResolvedValue({ sessionId: 's1', mediaFileId: 'media-1' } as never);
    getById.mockResolvedValue({
      ...videoMedia,
      screenTextStatus: 'IN_PROGRESS',
      screenTextUpdatedAt: new Date(Date.now() - 3 * 3600 * 1000).toISOString(),
    });
    const view = await getScreenTextForSession(user, 's1');
    expect(view.status).toBe('FAILED');
    expect(view.errorCode).toBe('SCREEN_TEXT_EXTRACTION_FAILED');
  });

  it('keeps a recent run IN_PROGRESS', async () => {
    getSession.mockResolvedValue({ sessionId: 's1', mediaFileId: 'media-1' } as never);
    getById.mockResolvedValue({
      ...videoMedia,
      screenTextStatus: 'IN_PROGRESS',
      screenTextUpdatedAt: new Date(Date.now() - 60 * 1000).toISOString(),
    });
    expect((await getScreenTextForSession(user, 's1')).status).toBe('IN_PROGRESS');
  });

});

describe('getTrainingLines', () => {
  const getSession = vi.mocked(sessionRepository.getSessionById);
  const lineOf = (text: string, startSec: number) => ({
    mediaFileId: 'm',
    jobId: 'job-1',
    text,
    textKey: text.replace(/\s/g, ''),
    startSec,
    endSec: startSec + 5,
    confidence: 99,
  });

  it('各セッションの動画の、公開中の ScreenLine を、重複なしで返す', async () => {
    getSession.mockImplementation(async (id: string) => ({ sessionId: id, mediaFileId: `media-${id}` }) as never);
    getById.mockImplementation(
      async (id: string) => ({ ...videoMedia, mediaFileId: id, screenTextActiveJobId: 'job-1' }) as never
    );
    vi.mocked(screenTextRepository.listScreenLines).mockImplementation(async (mediaFileId: string) =>
      mediaFileId === 'media-a'
        ? [lineOf('導入効果', 1), lineOf('売上予測', 9)]
        : [lineOf('導入効果', 2), lineOf('次期計画', 4)]
    );
    expect(await getTrainingLines(['a', 'b'])).toEqual(['導入効果', '売上予測', '次期計画']);
  });

  it('同じ動画を使う複数のセッションでも、動画は1回だけ読む', async () => {
    getSession.mockResolvedValue({ sessionId: 's', mediaFileId: 'media-x' } as never);
    getById.mockResolvedValue({ ...videoMedia, mediaFileId: 'media-x', screenTextActiveJobId: 'job-1' } as never);
    vi.mocked(screenTextRepository.listScreenLines).mockResolvedValue([lineOf('導入効果', 1)]);
    await getTrainingLines(['s1', 's2']);
    expect(screenTextRepository.listScreenLines).toHaveBeenCalledTimes(1);
  });

  it('動画がない、公開済みの世代がないセッションは、何も加えない', async () => {
    getSession.mockResolvedValueOnce({ sessionId: 'a' } as never); // no media link at all
    vi.mocked(mediaFileRepository.getBySessionId).mockResolvedValue(null);
    getSession.mockResolvedValueOnce({ sessionId: 'b', mediaFileId: 'media-b' } as never);
    getById.mockResolvedValue({ ...videoMedia, mediaFileId: 'media-b' } as never); // never published
    expect(await getTrainingLines(['a', 'b'])).toEqual([]);
    expect(screenTextRepository.listScreenLines).not.toHaveBeenCalled();
  });

  it('OCR の行から制御文字やタグを取り除く', async () => {
    getSession.mockResolvedValue({ sessionId: 's', mediaFileId: 'media-x' } as never);
    getById.mockResolvedValue({ ...videoMedia, mediaFileId: 'media-x', screenTextActiveJobId: 'job-1' } as never);
    vi.mocked(screenTextRepository.listScreenLines).mockResolvedValue([lineOf('<b>導入</b>\t効果', 1)]);
    expect(await getTrainingLines(['s'])).toEqual(['導入 効果']);
  });
});
