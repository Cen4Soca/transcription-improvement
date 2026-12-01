/**
 * Screen Text Service
 *
 * Business logic for the screen-text (slide OCR) feature:
 *  - starting an extraction job (automatically after the malware scan, or on request),
 *  - resolving a session's media and reading its ScreenLines,
 *
 * See `.kiro/specs/slide-ocr-glossary/design.md` §2, §3 and §13.
 */
import { auditDetails, withResourceName } from '../utils/audit-metadata.js';
import { randomUUID } from 'node:crypto';
import { HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { SFNClient, StartExecutionCommand, StopExecutionCommand } from '@aws-sdk/client-sfn';
import * as mediaFileRepository from '../repositories/media-file-repository.js';
import * as sessionRepository from '../repositories/session-repository.js';
import * as transcriptionJobRepository from '../repositories/transcription-job-repository.js';
import * as screenTextRepository from '../repositories/screen-text-repository.js';
import { AppError, notFoundError, validationError, forbiddenError } from '../utils/error-handler.js';
import { ERROR_CODES } from '../utils/error-codes.js';
import { getScreenTextConfig } from '../utils/screen-text-config.js';
import { isVideoContentType } from '../utils/media-type.js';
import { uniqueTrainingLines } from '../utils/training-text.js';
import { effectiveScreenTextState, staleBeforeIso } from '../utils/screen-text-status.js';
import { canAccessMediaFile, checkSessionAccess } from './access-control-service.js';
import { recordAuditLog } from './audit-service.js';
import type { AuthUser } from '../utils/auth-middleware.js';
import type { MediaFile } from '../types/media-file.js';
import type { ScreenLine, ScreenTextStatus } from '../types/screen-text.js';
import { computeLineHash } from '../repositories/screen-text-repository.js';

// --- Clients (lazy singletons, overridable in tests) ---

let sfnClient: SFNClient | undefined;
let s3Client: S3Client | undefined;

function getSfnClient(): SFNClient {
  if (!sfnClient) sfnClient = new SFNClient({});
  return sfnClient;
}

function getS3Client(): S3Client {
  if (!s3Client) s3Client = new S3Client({});
  return s3Client;
}

/** Allow overriding the Step Functions client for testing. */
export function setSfnClient(client: SFNClient): void {
  sfnClient = client;
}

/** Allow overriding the S3 client for testing. */
export function setS3Client(client: S3Client): void {
  s3Client = client;
}

// --- Environment ---

function getStateMachineArn(): string {
  return process.env.SCREEN_TEXT_STATE_MACHINE_ARN ?? '';
}

function getMediaBucketName(): string {
  return process.env.MEDIA_BUCKET_NAME ?? '';
}

// --- Pure helpers ---

export { staleBeforeIso };

/** Input of the Step Functions execution. */
export interface ScreenTextPipelineInput {
  mediaFileId: string;
  jobId: string;
  mediaBucket: string;
  mediaKey: string;
}

// --- Starting a run ---

export type BeginRunOutcome =
  | { started: true; jobId: string; executionArn: string }
  | { started: false; reason: 'ALREADY_RUNNING' };

/**
 * Claim the job slot and start the Step Functions execution.
 *
 * The slot is claimed with a conditional update first, so two concurrent requests
 * cannot both start (Requirement 1.6). When the execution cannot be started, the
 * run is recorded as FAILED instead of being left PENDING.
 */
async function beginRun(media: MediaFile): Promise<BeginRunOutcome> {
  const config = getScreenTextConfig();
  const jobId = randomUUID();

  const claimed = await mediaFileRepository.tryStartScreenTextJob(
    media.mediaFileId,
    jobId,
    staleBeforeIso(new Date(), config.pipelineTimeoutSeconds)
  );
  if (!claimed) {
    return { started: false, reason: 'ALREADY_RUNNING' };
  }

  const stateMachineArn = getStateMachineArn();
  const mediaBucket = getMediaBucketName();
  if (!stateMachineArn || !mediaBucket) {
    await mediaFileRepository.failScreenTextJob(media.mediaFileId, jobId, ERROR_CODES.SCREEN_TEXT_EXTRACTION_FAILED);
    throw new AppError({
      code: 'CONFIGURATION_ERROR',
      message: 'Screen text pipeline configuration is missing.',
      statusCode: 500,
      details: 'SCREEN_TEXT_STATE_MACHINE_ARN or MEDIA_BUCKET_NAME is not set',
      errorCode: ERROR_CODES.SCREEN_TEXT_EXTRACTION_FAILED,
    });
  }

  const input: ScreenTextPipelineInput = {
    mediaFileId: media.mediaFileId,
    jobId,
    mediaBucket,
    mediaKey: media.s3Key,
  };

  try {
    const response = await getSfnClient().send(
      new StartExecutionCommand({
        stateMachineArn,
        name: jobId, // idempotent: the same jobId can never start twice
        input: JSON.stringify(input),
      })
    );
    const executionArn = response.executionArn ?? '';
    await mediaFileRepository.markScreenTextInProgress(media.mediaFileId, jobId, executionArn);
    return { started: true, jobId, executionArn };
  } catch (error: unknown) {
    await mediaFileRepository.failScreenTextJob(media.mediaFileId, jobId, ERROR_CODES.SCREEN_TEXT_EXTRACTION_FAILED);
    throw error;
  }
}

export type AutoStartOutcome =
  | { action: 'STARTED'; jobId: string }
  | { action: 'DISABLED' }
  | {
      action: 'SKIPPED';
      reason: 'MEDIA_NOT_FOUND' | 'NOT_VIDEO' | 'NOT_CLEAN' | 'ALREADY_PROCESSED' | 'ALREADY_RUNNING';
    };

/**
 * Handle `MediaScanCompleted` (Requirement 1.1 - 1.3, 16.3).
 *
 * - infected or unscanned media, audio files and missing media never start a job;
 * - a video whose OCR setting is off is recorded as DISABLED (nothing runs);
 * - otherwise a job is started.
 */
export async function startJobAfterScan(mediaFileId: string): Promise<AutoStartOutcome> {
  const media = await mediaFileRepository.getById(mediaFileId);
  if (!media) return { action: 'SKIPPED', reason: 'MEDIA_NOT_FOUND' };
  if (!isVideoContentType(media.contentType)) return { action: 'SKIPPED', reason: 'NOT_VIDEO' };
  if (media.scanStatus !== 'CLEAN') return { action: 'SKIPPED', reason: 'NOT_CLEAN' };

  if (media.ocrEnabled === false) {
    await mediaFileRepository.markScreenTextDisabled(mediaFileId);
    return { action: 'DISABLED' };
  }

  // A state already exists (e.g. the event was delivered twice): do not start again.
  if (media.screenTextStatus !== undefined) {
    return { action: 'SKIPPED', reason: 'ALREADY_PROCESSED' };
  }

  const outcome = await beginRun(media);
  return outcome.started
    ? { action: 'STARTED', jobId: outcome.jobId }
    : { action: 'SKIPPED', reason: 'ALREADY_RUNNING' };
}

/**
 * Start (or restart) extraction on request (Requirement 15.4, 15.5, 16.4 - 16.12).
 *
 * Validation order: access (404) -> video -> media object exists -> scan result ->
 * duplicate run (409) -> start -> audit log.
 */
export async function requestExtraction(
  user: AuthUser,
  mediaFileId: string
): Promise<{ jobId: string }> {
  const media = await mediaFileRepository.getById(mediaFileId);
  if (!media || !(await canAccessMediaFile(user, media.uploadedBy))) {
    // 404 hides the existence of media the caller cannot access.
    throw notFoundError('Media file not found', undefined, ERROR_CODES.MEDIA_FILE_NOT_FOUND);
  }

  if (!isVideoContentType(media.contentType)) {
    throw validationError(
      'On-screen text can only be extracted from video files.',
      `Media ${mediaFileId} has content type ${media.contentType}`,
      ERROR_CODES.SCREEN_TEXT_MEDIA_NOT_VIDEO
    );
  }

  await assertMediaObjectExists(media);

  if (media.scanStatus === 'INFECTED') {
    throw forbiddenError(
      'This file cannot be processed because malware was detected.',
      `Media file ${mediaFileId} is infected`,
      ERROR_CODES.MEDIA_MALWARE_DETECTED
    );
  }
  if (media.scanStatus !== 'CLEAN') {
    throw forbiddenError(
      'This file cannot be processed until the malware scan is complete.',
      `Media file ${mediaFileId} scan is pending`,
      ERROR_CODES.MEDIA_SCAN_PENDING
    );
  }

  const outcome = await beginRun(media);
  if (!outcome.started) {
    throw new AppError({
      code: 'CONFLICT',
      message: 'Screen text extraction is already in progress for this media file.',
      statusCode: 409,
      details: `Media ${mediaFileId} already has a PENDING or IN_PROGRESS job`,
      errorCode: ERROR_CODES.SCREEN_TEXT_JOB_IN_PROGRESS,
    });
  }

  await recordAuditLog({
    actorUserId: user.userId,
    actorRole: user.role,
    operationType: 'SCREEN_TEXT_EXTRACTION_STARTED',
    resourceId: mediaFileId,
    resourceType: 'MediaFile',
    metadata: withResourceName({ newValue: auditDetails({ jobId: outcome.jobId }) }, media.filename),
  });

  return { jobId: outcome.jobId };
}

/** Throw when the media object is gone from S3 (the video was deleted or never uploaded). */
async function assertMediaObjectExists(media: MediaFile): Promise<void> {
  const bucket = getMediaBucketName();
  if (!bucket || !media.s3Key) {
    throw new AppError({
      code: 'CONFIGURATION_ERROR',
      message: 'Media bucket configuration is missing.',
      statusCode: 500,
      details: 'MEDIA_BUCKET_NAME environment variable is not set',
      errorCode: ERROR_CODES.MEDIA_CONFIG_MISSING,
    });
  }
  try {
    await getS3Client().send(new HeadObjectCommand({ Bucket: bucket, Key: media.s3Key }));
  } catch (error: unknown) {
    const name = error instanceof Error ? error.name : '';
    const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
    if (name === 'NotFound' || name === 'NoSuchKey' || status === 404) {
      throw validationError(
        'The media file no longer exists, so on-screen text cannot be extracted.',
        `Object ${media.s3Key} was not found in bucket ${bucket}`,
        ERROR_CODES.SCREEN_TEXT_MEDIA_OBJECT_MISSING
      );
    }
    throw error;
  }
}

/** Stop a running execution (used when the media is deleted mid-run). Never throws. */
export async function stopExecutionQuietly(executionArn: string | undefined): Promise<void> {
  if (!executionArn) return;
  try {
    await getSfnClient().send(
      new StopExecutionCommand({ executionArn, cause: 'Media file was deleted' })
    );
  } catch (error: unknown) {
    // An execution that already finished cannot be stopped; that is fine.
    console.warn(`Could not stop execution ${executionArn}:`, error);
  }
}

// --- Reading ---

/**
 * Resolve the MediaFile ID a session reviews.
 *
 * Order: the denormalised `session.mediaFileId`; else session -> job -> mediaFileId
 * (written back to the session so the next lookup is direct). `allowScan` also
 * permits the table Scan in `getBySessionId` as a last resort; keep it off in hot paths.
 */
export async function resolveMediaFileIdForSession(
  sessionId: string,
  options: { allowScan?: boolean } = {}
): Promise<string | null> {
  const session = await sessionRepository.getSessionById(sessionId);
  if (session?.mediaFileId) return session.mediaFileId;

  if (session?.transcriptionJobId) {
    const job = await transcriptionJobRepository.getById(session.transcriptionJobId);
    if (job?.mediaFileId) {
      await sessionRepository.setSessionMediaFileId(sessionId, job.mediaFileId);
      return job.mediaFileId;
    }
  }

  if (options.allowScan) {
    const media = await mediaFileRepository.getBySessionId(sessionId);
    if (media) {
      await sessionRepository.setSessionMediaFileId(sessionId, media.mediaFileId);
      return media.mediaFileId;
    }
  }
  return null;
}

/** The ScreenLines readers see: the published generation of a media file. */
export async function listPublishedScreenLines(media: MediaFile): Promise<ScreenLine[]> {
  if (!media.screenTextActiveJobId) return [];
  return screenTextRepository.listScreenLines(media.mediaFileId, media.screenTextActiveJobId);
}

/**
 * On-screen text lines for custom language model training (Requirement 12).
 *
 * For each source session, the published ScreenLines of the session's media file, in
 * display order. Sessions that share a media file contribute it once, and a line shown
 * more than once (or in several videos) appears once. Sessions without a media file or
 * without published lines add nothing; the caller has already checked access to the sessions.
 * Glossary terms are deliberately not included (Requirement 12.3).
 */
export async function getTrainingLines(sessionIds: readonly string[]): Promise<string[]> {
  const mediaFileIds: string[] = [];
  for (const sessionId of new Set(sessionIds)) {
    const mediaFileId = await resolveMediaFileIdForSession(sessionId, { allowScan: true });
    if (mediaFileId && !mediaFileIds.includes(mediaFileId)) mediaFileIds.push(mediaFileId);
  }

  const lines: string[] = [];
  for (const mediaFileId of mediaFileIds) {
    const media = await mediaFileRepository.getById(mediaFileId);
    if (!media) continue;
    for (const line of await listPublishedScreenLines(media)) {
      lines.push(line.text);
    }
  }
  return uniqueTrainingLines(lines);
}

export interface ScreenTextLineView {
  id: string;
  text: string;
  startSec: number;
  endSec: number;
}

export interface ScreenTextView {
  /** Undefined when this media has never been processed (or the session has no media). */
  status?: ScreenTextStatus;
  errorCode?: string;
  /** True when OCR is on for the media (undefined settings count as on). */
  ocrEnabled: boolean;
  lines: ScreenTextLineView[];
}

/**
 * Screen text of a session for the review screen (Requirement 7).
 * Any user who can access the session may read it (Requirement 7.6).
 */
export async function getScreenTextForSession(
  user: AuthUser,
  sessionId: string
): Promise<ScreenTextView> {
  await checkSessionAccess(user, sessionId);

  const mediaFileId = await resolveMediaFileIdForSession(sessionId, { allowScan: true });
  const media = mediaFileId ? await mediaFileRepository.getById(mediaFileId) : null;
  if (!media) {
    return { ocrEnabled: true, lines: [] };
  }

  const lines = await listPublishedScreenLines(media);
  const state = effectiveScreenTextState(media, new Date(), getScreenTextConfig().pipelineTimeoutSeconds);
  return {
    status: state.status,
    errorCode: state.errorCode,
    ocrEnabled: media.ocrEnabled !== false,
    lines: lines.map((line) => ({
      id: computeLineHash(line.textKey, line.startSec),
      text: line.text,
      startSec: line.startSec,
      endSec: line.endSec,
    })),
  };
}
