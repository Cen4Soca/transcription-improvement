import { v4 as uuidv4 } from 'uuid';
import {
  validationError,
  notFoundError,
  forbiddenError,
} from '../utils/error-handler.js';
import { ERROR_CODES } from '../utils/error-codes.js';
import { isAdmin, requireRole, type AuthUser } from '../utils/auth-middleware.js';
import { assertSessionEditable } from '../utils/session-guard.js';
import {
  getUserTeamIds,
  isTeamMember,
} from './access-control-service.js';
import {
  getSessionById,
  updateSessionStatus,
  updateSessionName,
  updateSessionAssignment,
  updateSessionSpeakerLabels,
  getSegmentSpeakerLabels,
  addParticipant,
  getSessionsByParticipantUserId,
  getSessionsByTeamId,
  getAllSessions,
  getSessionIdsByParticipantUserId,
  sortByCreatedAtDesc,
  createSession,
  type SessionRecord,
  type CreateSessionInput,
} from '../repositories/session-repository.js';
import {
  createReviewAssignment,
  createReviewAssignmentIfAbsent,
  createTeamAssignmentIfAbsent,
  deleteReviewAssignment,
  deleteTeamAssignment,
  getReviewAssignment,
  getTeamAssignment,
} from '../repositories/team-repository.js';
import { clearSessionConsensus } from '../repositories/consensus-repository.js';

const VALID_STATUSES = ['PENDING', 'IN_PROGRESS', 'COMPLETED'] as const;
type SessionStatus = (typeof VALID_STATUSES)[number];

const VALID_STATUS_TRANSITIONS: Record<string, string[]> = {
  PENDING: ['IN_PROGRESS', 'COMPLETED'],
  IN_PROGRESS: ['COMPLETED'],
  COMPLETED: [],
};

/**
 * Validate that a status value is one of the allowed session statuses.
 */
export function isValidStatus(status: string): status is SessionStatus {
  return (VALID_STATUSES as readonly string[]).includes(status);
}

/**
 * Update the status of a ReviewSession.
 * Validates the status transition and updates the session in DynamoDB.
 *
 * @throws validationError if the status is invalid or the transition is not allowed
 */
export async function changeSessionStatus(
  sessionId: string,
  newStatus: string
): Promise<SessionRecord> {
  if (!isValidStatus(newStatus)) {
    throw validationError(
      'status must be one of PENDING, IN_PROGRESS, or COMPLETED.',
      undefined,
      ERROR_CODES.SESSION_STATUS_INVALID
    );
  }

  const session = await getSessionById(sessionId);
  if (!session) {
    throw validationError(
      'Session not found',
      undefined,
      ERROR_CODES.SESSION_NOT_FOUND
    );
  }

  const allowedTransitions = VALID_STATUS_TRANSITIONS[session.status] ?? [];
  if (!allowedTransitions.includes(newStatus)) {
    throw validationError(
      `Cannot change status from "${session.status}" to "${newStatus}".`,
      undefined,
      ERROR_CODES.SESSION_STATUS_TRANSITION_INVALID
    );
  }

  return updateSessionStatus(sessionId, newStatus as SessionRecord['status']);
}

/**
 * Rename a ReviewSession.
 * Trims the raw name and enforces a 1–100 character length constraint, then
 * updates the session in DynamoDB.
 *
 * @throws validationError if the trimmed name is empty or out of the 1–100 range
 * @throws validationError if the session does not exist
 */
export async function renameSession(
  sessionId: string,
  rawName: string
): Promise<SessionRecord> {
  const name = rawName.trim();

  if (name.length === 0) {
    throw validationError('Session name is required.');
  }

  if (name.length < 1 || name.length > 100) {
    throw validationError('Session name must be between 1 and 100 characters.');
  }

  const session = await getSessionById(sessionId);
  if (!session) {
    throw validationError(
      'Session not found',
      undefined,
      ERROR_CODES.SESSION_NOT_FOUND
    );
  }

  return updateSessionName(sessionId, name);
}

/**
 * Compute the full set of speaker labels for a session: the union of the
 * session's master list and the labels derived from its segments.
 */
function unionLabels(masterLabels: string[], segmentLabels: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const label of [...masterLabels, ...segmentLabels]) {
    if (!seen.has(label)) {
      seen.add(label);
      result.push(label);
    }
  }
  return result;
}

/**
 * Add a speaker label to a session's master list.
 * Trims the raw label, rejects an empty value, and rejects a label that already
 * exists in the union of the master list and the segment-derived labels.
 * Returns the updated session record.
 *
 * @throws validationError if the trimmed label is empty or already exists
 * @throws notFoundError if the session does not exist
 */
export async function addSpeakerLabel(
  sessionId: string,
  rawLabel: string
): Promise<SessionRecord> {
  const label = rawLabel.trim();

  if (label.length === 0) {
    throw validationError('Speaker label is required.');
  }

  const session = await getSessionById(sessionId);
  if (!session) {
    throw notFoundError(
      'Session not found',
      undefined,
      ERROR_CODES.SESSION_NOT_FOUND
    );
  }
  assertSessionEditable(session);

  const masterLabels = session.speakerLabels ?? [];
  const segmentLabels = await getSegmentSpeakerLabels(sessionId);
  const existing = unionLabels(masterLabels, segmentLabels);

  if (existing.includes(label)) {
    throw validationError('Speaker label already exists.');
  }

  return updateSessionSpeakerLabels(sessionId, [...masterLabels, label]);
}

/**
 * Delete a speaker label from a session's master list.
 * Before deleting, verifies that the label is not assigned to any segment in
 * the session; a label still in use cannot be deleted. A label that exists on
 * segments but not in the master list is therefore always rejected as in use.
 * Returns the updated session record.
 *
 * @throws notFoundError if the session or the master label does not exist
 * @throws validationError if the label is still used by a segment
 */
export async function deleteSpeakerLabel(
  sessionId: string,
  label: string
): Promise<SessionRecord> {
  const session = await getSessionById(sessionId);
  if (!session) {
    throw notFoundError(
      'Session not found',
      undefined,
      ERROR_CODES.SESSION_NOT_FOUND
    );
  }
  assertSessionEditable(session);

  const segmentLabels = await getSegmentSpeakerLabels(sessionId);
  if (segmentLabels.includes(label)) {
    throw validationError('Speaker label is in use and cannot be deleted.');
  }

  const masterLabels = session.speakerLabels ?? [];
  if (!masterLabels.includes(label)) {
    throw notFoundError(
      'Speaker label not found',
      undefined,
      ERROR_CODES.SPEAKER_LABEL_NOT_FOUND
    );
  }

  const remaining = masterLabels.filter((l) => l !== label);
  return updateSessionSpeakerLabels(sessionId, remaining);
}

/**
 * Auto-create a ReviewSession when a new TranscriptionJob is registered.
 * Creates the session with PENDING status (Requirement 5.6).
 *
 * @param transcriptionJobId - The ID of the TranscriptionJob
 * @param name - The name for the ReviewSession (typically the job name)
 * @param teamId - Optional team ID for team-based access
 * @param assignedUserId - Optional userId to auto-assign the session to (the uploader)
 *
 * When an uploader (assignedUserId) is provided, a ReviewAssignment is also
 * created so the session reaches getAccessibleSessionIds' direct-assignment
 * path (PK=USER#{userId}, SK begins_with ASSIGNMENT#) and appears in the
 * session list. This is role-independent: REVIEWER / TEAM_LEADER uploaders
 * become visible, while ADMIN's "null means all" behavior is unaffected.
 * createReviewAssignment is a fixed-key PUT, so re-transcription is idempotent.
 */
export async function createSessionForJob(
  transcriptionJobId: string,
  name: string,
  teamId?: string,
  assignedUserId?: string
): Promise<SessionRecord> {
  const sessionId = uuidv4();

  const input: CreateSessionInput = {
    sessionId,
    transcriptionJobId,
    name,
    teamId,
    assignedUserId,
  };

  const session = await createSession(input);

  // Give the uploader a direct ReviewAssignment so the upload-generated session
  // reaches the direct-assignment path of getAccessibleSessionIds and shows up
  // in GET /sessions. Idempotent (fixed-key PUT), safe on re-transcription.
  if (assignedUserId) {
    await createReviewAssignment({
      userId: assignedUserId,
      sessionId,
      createdBy: assignedUserId,
    });
  }

  return session;
}

/**
 * List the sessions a reviewer participates in.
 * Used by GET /sessions/assigned so a reviewer can see their own workload.
 * A reviewer may participate in many sessions, and a session may have many
 * reviewers, so this reflects every session the user has joined.
 */
export async function getAssignedSessions(
  userId: string
): Promise<SessionRecord[]> {
  const sessions = await getSessionsByParticipantUserId(userId);
  return [...sessions].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
}

export interface AssignSessionInput {
  /**
   * Assign the session directly to a reviewer (userId). The reviewer gets access through a
   * ReviewAssignment (the same record the team management screen writes).
   */
  assignedUserId?: string;
  /**
   * Assign the session to a team. The team's reviewers can claim (join) it, and its members
   * get access through a TeamAssignment (the same record the team management screen writes).
   */
  assignedTeamId?: string;
}

/**
 * (Re)assign a session to a user and/or a team.
 *
 * Assigning a team also makes sure a TeamAssignment exists for it, so "assigned to a team"
 * means the same thing everywhere (access control, glossary, language models). Assigning a user
 * likewise makes sure a ReviewAssignment exists, so the user can open the session. When the
 * team or user changes, the record this flow created for the previous one is removed; records
 * created elsewhere (team management, the uploader's own assignment) are never removed here.
 *
 * Only ADMIN and TEAM_LEADER may assign. A TEAM_LEADER may only assign within
 * their own team: the target team (assignedTeamId) and/or the target user's
 * team must be one of the leader's teams. ADMIN may assign to anyone.
 *
 * @throws forbiddenError when the caller lacks permission or scope
 * @throws notFoundError when the session does not exist
 * @throws validationError when neither target is provided
 */
export async function assignSession(
  user: AuthUser,
  sessionId: string,
  input: AssignSessionInput
): Promise<SessionRecord> {
  requireRole(user, 'TEAM_LEADER');

  if (!input.assignedUserId && !input.assignedTeamId) {
    throw validationError(
      'Either assignedUserId or assignedTeamId must be provided.',
      undefined,
      ERROR_CODES.SESSION_ASSIGN_TARGET_REQUIRED
    );
  }

  const session = await getSessionById(sessionId);
  if (!session) {
    throw notFoundError(
      'Session not found',
      undefined,
      ERROR_CODES.SESSION_NOT_FOUND
    );
  }

  // TEAM_LEADER is limited to their own team's scope; ADMIN has no scope limit.
  if (!isAdmin(user)) {
    const leaderTeamIds = new Set(await getUserTeamIds(user.userId));
    if (leaderTeamIds.size === 0) {
      throw forbiddenError(
        'You cannot assign because you do not belong to any team.',
        undefined,
        ERROR_CODES.SESSION_ASSIGN_NO_TEAM
      );
    }

    if (input.assignedTeamId && !leaderTeamIds.has(input.assignedTeamId)) {
      throw forbiddenError(
        'You can only assign to your own team.',
        undefined,
        ERROR_CODES.SESSION_ASSIGN_TEAM_FORBIDDEN
      );
    }

    if (input.assignedUserId) {
      const targetInLeaderTeam = await isUserInAnyTeam(
        input.assignedUserId,
        leaderTeamIds
      );
      if (!targetInLeaderTeam) {
        throw forbiddenError(
          'You can only assign to members of your own team.',
          undefined,
          ERROR_CODES.SESSION_ASSIGN_MEMBER_FORBIDDEN
        );
      }
    }

    // The session itself must belong to the leader's team scope.
    if (session.assignedTeamId && !leaderTeamIds.has(session.assignedTeamId)) {
      throw forbiddenError(
        'You do not have permission to assign this session.',
        undefined,
        ERROR_CODES.SESSION_ASSIGN_FORBIDDEN
      );
    }
  }

  const updated = await updateSessionAssignment(sessionId, {
    assignedUserId: input.assignedUserId,
    assignedTeamId: input.assignedTeamId,
  });

  if (input.assignedTeamId) {
    await syncTeamAssignment(sessionId, session.assignedTeamId, input.assignedTeamId, user.userId);
  }
  if (input.assignedUserId) {
    await syncReviewAssignment(sessionId, session.assignedUserId, input.assignedUserId, user.userId);
  }
  return updated;
}

/**
 * Keep the ReviewAssignment in line with a user assignment made from the session list.
 * Idempotent: re-running after a partial failure converges to the same state.
 */
async function syncReviewAssignment(
  sessionId: string,
  previousUserId: string | undefined,
  newUserId: string,
  actorUserId: string
): Promise<void> {
  await createReviewAssignmentIfAbsent({
    userId: newUserId,
    sessionId,
    createdBy: actorUserId,
    source: 'SESSION_ASSIGNMENT',
  });

  if (previousUserId && previousUserId !== newUserId) {
    const previous = await getReviewAssignment(previousUserId, sessionId);
    // Only undo what this flow created; the uploader's own assignment and team management ones stay.
    if (previous?.source === 'SESSION_ASSIGNMENT') {
      await deleteReviewAssignment(previousUserId, sessionId);
    }
  }
}

/**
 * Keep the TeamAssignment in line with a team assignment made from the session list.
 * Idempotent: re-running after a partial failure converges to the same state.
 */
async function syncTeamAssignment(
  sessionId: string,
  previousTeamId: string | undefined,
  newTeamId: string,
  actorUserId: string
): Promise<void> {
  await createTeamAssignmentIfAbsent({
    teamId: newTeamId,
    sessionId,
    createdBy: actorUserId,
    source: 'SESSION_ASSIGNMENT',
  });

  if (previousTeamId && previousTeamId !== newTeamId) {
    const previous = await getTeamAssignment(previousTeamId, sessionId);
    // Only undo what this flow created; a team management assignment stays.
    if (previous?.source === 'SESSION_ASSIGNMENT') {
      await deleteTeamAssignment(previousTeamId, sessionId);
    }
  }
}

/**
 * Join a session as a reviewer.
 *
 * Sessions are shared: multiple reviewers can join the same session so their
 * corrections can be aggregated by consensus. Joining is NOT exclusive and is
 * idempotent — a reviewer who already joined simply gets the session back
 * without changing the participant count.
 *
 * A reviewer may only join a session assigned to one of their teams. ADMIN may
 * join any session.
 *
 * @throws notFoundError when the session does not exist
 * @throws forbiddenError when the session is not in one of the user's teams
 */
export async function joinSession(
  user: AuthUser,
  sessionId: string
): Promise<SessionRecord> {
  const session = await getSessionById(sessionId);
  if (!session) {
    throw notFoundError(
      'Session not found',
      undefined,
      ERROR_CODES.SESSION_NOT_FOUND
    );
  }

  // ADMIN may join anything; others must be a member of the session's team.
  if (!isAdmin(user)) {
    if (!session.assignedTeamId) {
      throw forbiddenError(
        'This session is not assigned to a team.',
        undefined,
        ERROR_CODES.SESSION_NOT_TEAM_ASSIGNED
      );
    }
    const member = await isTeamMember(user.userId, session.assignedTeamId);
    if (!member) {
      throw forbiddenError(
        'You can only join sessions assigned to your own team.',
        undefined,
        ERROR_CODES.SESSION_TEAM_ACCESS_DENIED
      );
    }
  }

  // Register the reviewer as a participant. Idempotent: re-joining is a no-op
  // and does not double-count the reviewer.
  const added = await addParticipant(sessionId, user.userId);

  // Return the up-to-date session record (reviewer count may have changed).
  if (added) {
    const refreshed = await getSessionById(sessionId);
    return refreshed ?? session;
  }
  return session;
}

/**
 * List the sessions a user can self-assign (join) to.
 *
 * Candidates are PENDING sessions assigned (via assignedTeamId) to one of the
 * caller's DB teams that the caller has not yet joined. The scope is derived
 * strictly from DynamoDB team membership (getUserTeamIds) — never from JWT
 * claims — so this cannot be used to escalate privileges.
 *
 * - Non-ADMIN: the union of their teams' sessions (getSessionsByTeamId).
 * - ADMIN: all sessions (getAllSessions), matching the existing list APIs.
 *
 * The already-joined filter uses a single getSessionIdsByParticipantUserId
 * query turned into a Set, so no per-candidate participant lookups are issued.
 *
 * @returns PENDING, not-yet-joined candidate sessions, sorted by createdAt desc.
 */
export async function listJoinableSessions(
  user: AuthUser
): Promise<SessionRecord[]> {
  // 1. Gather the candidate population.
  const candidates = new Map<string, SessionRecord>();
  if (isAdmin(user)) {
    for (const session of await getAllSessions()) {
      candidates.set(session.sessionId, session);
    }
  } else {
    const teamIds = await getUserTeamIds(user.userId);
    for (const teamId of teamIds) {
      const teamSessions = await getSessionsByTeamId(teamId);
      for (const session of teamSessions) {
        // De-dup across teams (defensive against future multi-team indexing).
        candidates.set(session.sessionId, session);
      }
    }
  }

  // 2. Keep only PENDING sessions.
  const pending = [...candidates.values()].filter(
    (session) => session.status === 'PENDING'
  );

  // 3. Drop sessions the caller already participates in (single query + Set diff).
  const joinedIds = new Set(await getSessionIdsByParticipantUserId(user.userId));
  const notJoined = pending.filter(
    (session) => !joinedIds.has(session.sessionId)
  );

  // 4. Sort by createdAt descending (consistent with the other list APIs).
  return sortByCreatedAtDesc(notJoined);
}

/**
 * Self-assign (join) a session as the authenticated reviewer.
 *
 * Same authorization logic as joinSession, exposed as a distinct function so
 * the "reviewer self-assigns without waiting for a TEAM_LEADER/ADMIN" use case
 * is explicit and can be audited with reason: 'self-assign'.
 *
 * - ADMIN may join any session unconditionally.
 * - Others may only join a session whose assignedTeamId is one of their DB
 *   teams (verified by isTeamMember, DynamoDB-backed — NFR-1). requireRole is
 *   deliberately NOT used so REVIEWER is allowed through.
 * - Idempotent: re-joining is a no-op and does not double-count the reviewer.
 *
 * @throws notFoundError when the session does not exist
 * @throws forbiddenError when the session is not in one of the user's teams
 */
export async function selfAssignSession(
  user: AuthUser,
  sessionId: string
): Promise<SessionRecord> {
  const session = await getSessionById(sessionId);
  if (!session) {
    throw notFoundError(
      'Session not found',
      undefined,
      ERROR_CODES.SESSION_NOT_FOUND
    );
  }

  // ADMIN may join anything; others must be a member of the session's team.
  if (!isAdmin(user)) {
    if (!session.assignedTeamId) {
      throw forbiddenError(
        'This session is not assigned to a team.',
        undefined,
        ERROR_CODES.SESSION_NOT_TEAM_ASSIGNED
      );
    }
    const member = await isTeamMember(user.userId, session.assignedTeamId);
    if (!member) {
      throw forbiddenError(
        'You can only join sessions assigned to your own team.',
        undefined,
        ERROR_CODES.SESSION_TEAM_ACCESS_DENIED
      );
    }
  }

  // Register the reviewer as a participant. Idempotent: re-joining is a no-op
  // and does not double-count the reviewer.
  const added = await addParticipant(sessionId, user.userId);
  if (added) {
    const refreshed = await getSessionById(sessionId);
    return refreshed ?? session;
  }
  return session;
}

/**
 * Reopen a COMPLETED session back to IN_PROGRESS (進行中に戻す).
 *
 * Only ADMIN and TEAM_LEADER may reopen. A TEAM_LEADER may only reopen a
 * session in their own team; ADMIN may reopen any session. Only COMPLETED
 * sessions can be reopened — a non-COMPLETED session is rejected with 400.
 *
 * Reopening clears the confirmation: ConsensusResult records are deleted and
 * CONFIRMED segments are reset to UNDECIDED (consensusText removed) via
 * clearSessionConsensus, so every segment can be reviewed again. CONFLICT /
 * UNDECIDED segments and Corrections are left untouched. The status change
 * routes directly through updateSessionStatus, NOT changeSessionStatus — the
 * COMPLETED → IN_PROGRESS transition is intentionally disallowed by
 * VALID_STATUS_TRANSITIONS.
 *
 * @throws forbiddenError when the caller lacks permission or scope
 * @throws notFoundError when the session does not exist
 * @throws validationError when the session is not COMPLETED
 */
export async function reopenSession(
  user: AuthUser,
  sessionId: string
): Promise<SessionRecord> {
  requireRole(user, 'TEAM_LEADER');

  const session = await getSessionById(sessionId);
  if (!session) {
    throw notFoundError(
      'Session not found',
      undefined,
      ERROR_CODES.SESSION_NOT_FOUND
    );
  }

  // TEAM_LEADER is limited to their own team's sessions; ADMIN has no limit.
  if (!isAdmin(user)) {
    if (!session.assignedTeamId) {
      throw forbiddenError(
        'You do not have permission to operate on this session.',
        undefined,
        ERROR_CODES.SESSION_OPERATION_FORBIDDEN
      );
    }
    const member = await isTeamMember(user.userId, session.assignedTeamId);
    if (!member) {
      throw forbiddenError(
        'You can only operate on sessions in your own team.',
        undefined,
        ERROR_CODES.SESSION_OPERATION_FORBIDDEN
      );
    }
  }

  if (session.status !== 'COMPLETED') {
    throw validationError(
      'A session that is not completed cannot be reopened.',
      undefined,
      ERROR_CODES.SESSION_NOT_COMPLETED
    );
  }

  // Clear confirmation only after all validation has passed.
  await clearSessionConsensus(sessionId);
  return updateSessionStatus(sessionId, 'IN_PROGRESS');
}

/**
 * Internal helper: is the user a member of any team in the given set?
 */
async function isUserInAnyTeam(
  userId: string,
  teamIds: Set<string>
): Promise<boolean> {
  const userTeamIds = await getUserTeamIds(userId);
  return userTeamIds.some((teamId) => teamIds.has(teamId));
}
