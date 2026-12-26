import type { AuthUser } from '../utils/auth-middleware.js';
import { isAdmin } from '../utils/auth-middleware.js';
import { forbiddenError, notFoundError, validationError } from '../utils/error-handler.js';
import { ERROR_CODES } from '../utils/error-codes.js';
import { assertSessionEditable } from '../utils/session-guard.js';
import { getSessionById } from '../repositories/session-repository.js';
import { getSegmentRecord } from '../repositories/segment-repository.js';
import { restoreDeletedSegment } from '../repositories/consensus-repository.js';
import { isTeamMember } from './access-control-service.js';

export interface RestoreSegmentResult {
  sessionId: string;
  segmentId: string;
  sessionName: string;
  restoredText: string;
}

/**
 * Restore a segment whose deletion was confirmed by consensus.
 *
 * Business rules:
 * - Callers must be TEAM_LEADER or above (enforced by the handler). A
 *   TEAM_LEADER may only restore segments of sessions assigned to their team;
 *   ADMIN has no such limit.
 * - COMPLETED sessions are read-only and cannot be modified.
 * - Only a segment that is currently deleted can be restored.
 * - The segment's confirmed text becomes its original transcription text, and
 *   the confirming user is recorded as the restorer.
 *
 * @throws notFoundError when the session or segment does not exist
 * @throws forbiddenError when a TEAM_LEADER is outside the session's team
 * @throws validationError when the session is COMPLETED or the segment is not deleted
 */
export async function restoreSegment(
  user: AuthUser,
  sessionId: string,
  segmentId: string
): Promise<RestoreSegmentResult> {
  const session = await getSessionById(sessionId);
  if (!session) {
    throw notFoundError('Session not found', undefined, ERROR_CODES.SESSION_NOT_FOUND);
  }

  if (!isAdmin(user)) {
    if (!session.assignedTeamId) {
      throw forbiddenError(
        'You do not have permission to restore segments in this session.',
        undefined,
        ERROR_CODES.SEGMENT_RESTORE_FORBIDDEN
      );
    }
    const member = await isTeamMember(user.userId, session.assignedTeamId);
    if (!member) {
      throw forbiddenError(
        'You can only restore segments in sessions of your own team.',
        undefined,
        ERROR_CODES.SEGMENT_RESTORE_FORBIDDEN
      );
    }
  }

  assertSessionEditable(session);

  const segment = await getSegmentRecord(sessionId, segmentId);
  if (!segment) {
    throw notFoundError('Segment not found', undefined, ERROR_CODES.SEGMENT_NOT_FOUND);
  }

  if (segment.splitInto) {
    throw validationError(
      'A segment that was split cannot be restored.',
      undefined,
      ERROR_CODES.SEGMENT_ALREADY_SPLIT
    );
  }
  if (!segment.deleted) {
    throw validationError(
      'Only a deleted segment can be restored.',
      undefined,
      ERROR_CODES.SEGMENT_NOT_DELETED
    );
  }

  const restored = await restoreDeletedSegment({
    sessionId,
    segmentId,
    segmentPk: segment.pk,
    segmentSk: segment.sk,
    restoredText: segment.originalText,
    actorUserId: user.userId,
  });

  if (!restored) {
    // Lost a race with another restore (or a reopen): the segment is no longer deleted.
    throw validationError(
      'Only a deleted segment can be restored.',
      undefined,
      ERROR_CODES.SEGMENT_NOT_DELETED
    );
  }

  return {
    sessionId,
    segmentId,
    sessionName: session.name,
    restoredText: segment.originalText,
  };
}
