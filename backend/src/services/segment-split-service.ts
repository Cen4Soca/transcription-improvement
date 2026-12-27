import type { AuthUser } from '../utils/auth-middleware.js';
import { notFoundError, validationError } from '../utils/error-handler.js';
import { ERROR_CODES } from '../utils/error-codes.js';
import { assertSessionEditable } from '../utils/session-guard.js';
import { getSessionById } from '../repositories/session-repository.js';
import {
  getSegmentRecord,
  splitSegmentRecord,
  unsplitSegmentRecord,
  type SegmentRecord,
} from '../repositories/segment-repository.js';
import { getCorrectionsForSegment } from '../repositories/correction-repository.js';
import { hasContentCorrections } from '../utils/split-corrections.js';
import { checkSessionAccess } from './access-control-service.js';

/** Maximum length of a speaker label. */
const MAX_SPEAKER_LABEL_LENGTH = 100;

export interface SplitSegmentInput {
  /** Character offset in the segment text where the second half starts. */
  splitIndex: number;
  /** Playback time (seconds) of the split. Estimated from the text when unusable. */
  splitTime?: number;
  /** Speaker of the second half. */
  secondSpeakerLabel: string;
}

export interface SplitSegmentResult {
  sessionId: string;
  sessionName: string;
  originalSegmentId: string;
  segments: Array<{
    segmentId: string;
    startTime: number;
    endTime: number;
    originalText: string;
    speakerLabel?: string;
  }>;
}

/** True when the segment carries reviewer work (see hasContentCorrections). */
async function hasBlockingCorrections(segment: SegmentRecord): Promise<boolean> {
  const corrections = await getCorrectionsForSegment(segment.segmentId);
  return hasContentCorrections(corrections, segment.originalText);
}

/** Round to whole milliseconds, matching the sort-key precision. */
function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Split one segment into two at a text position, so a reviewer who notices that
 * several speakers are mixed in a segment can separate them.
 *
 * Business rules:
 * - Any reviewer with access to the session may split (TEAM_LEADER and ADMIN included).
 * - COMPLETED sessions are read-only.
 * - A segment can be split only while no consensus is confirmed for it and no
 *   reviewer has submitted a correction that changes it (a text change or a deletion
 *   vote). Confirming it unchanged, reverting it or changing its speaker does not count. A split replaces the segment
 *   for everyone in the session, so corrections already made must not be lost.
 * - The first half keeps the original speaker; the second half takes
 *   `secondSpeakerLabel`.
 * - The split time is the given playback time when it lies strictly inside the
 *   segment; otherwise it is estimated from the text position.
 *
 * @throws notFoundError when the session or segment does not exist
 * @throws validationError when the input or the segment state does not allow a split
 */
export async function splitSegment(
  user: AuthUser,
  sessionId: string,
  segmentId: string,
  input: SplitSegmentInput
): Promise<SplitSegmentResult> {
  const session = await getSessionById(sessionId);
  if (!session) {
    throw notFoundError('Session not found', undefined, ERROR_CODES.SESSION_NOT_FOUND);
  }
  await checkSessionAccess(user, sessionId);
  assertSessionEditable(session);

  const segment = await getSegmentRecord(sessionId, segmentId);
  if (!segment) {
    throw notFoundError('Segment not found', undefined, ERROR_CODES.SEGMENT_NOT_FOUND);
  }
  if (segment.deleted || segment.splitInto || segment.consensusStatus === 'CONFIRMED') {
    throw validationError(
      'This segment can no longer be split because it is deleted, already split, or confirmed.',
      undefined,
      ERROR_CODES.SEGMENT_SPLIT_NOT_ALLOWED
    );
  }

  const text = segment.originalText;
  const { splitIndex } = input;
  if (!Number.isInteger(splitIndex) || splitIndex <= 0 || splitIndex >= text.length) {
    throw validationError(
      'The split position must be inside the segment text.',
      undefined,
      ERROR_CODES.SEGMENT_SPLIT_POSITION_INVALID
    );
  }
  const firstText = text.slice(0, splitIndex).trim();
  const secondText = text.slice(splitIndex).trim();
  if (!firstText || !secondText) {
    throw validationError(
      'Both parts of the split must contain text.',
      undefined,
      ERROR_CODES.SEGMENT_SPLIT_POSITION_INVALID
    );
  }

  const secondSpeaker =
    typeof input.secondSpeakerLabel === 'string' ? input.secondSpeakerLabel.trim() : '';
  if (!secondSpeaker || secondSpeaker.length > MAX_SPEAKER_LABEL_LENGTH) {
    throw validationError(
      'A speaker label for the second part is required.',
      undefined,
      ERROR_CODES.SEGMENT_SPLIT_SPEAKER_REQUIRED
    );
  }

  if (await hasBlockingCorrections(segment)) {
    throw validationError(
      'This segment already has corrections and cannot be split.',
      undefined,
      ERROR_CODES.SEGMENT_SPLIT_HAS_CORRECTIONS
    );
  }

  const { startTime, endTime } = segment;
  const usablePlaybackTime =
    typeof input.splitTime === 'number' &&
    Number.isFinite(input.splitTime) &&
    input.splitTime > startTime &&
    input.splitTime < endTime;
  const splitTime = roundMs(
    usablePlaybackTime
      ? (input.splitTime as number)
      : startTime + ((endTime - startTime) * splitIndex) / text.length
  );

  const firstId = crypto.randomUUID();
  const secondId = crypto.randomUUID();
  const first = {
    segmentId: firstId,
    startTime,
    endTime: splitTime,
    originalText: firstText,
    ...(segment.speakerLabel ? { speakerLabel: segment.speakerLabel } : {}),
  };
  const second = {
    segmentId: secondId,
    startTime: splitTime,
    endTime,
    originalText: secondText,
    speakerLabel: secondSpeaker,
  };

  const done = await splitSegmentRecord({ sessionId, original: segment, first, second });
  if (!done) {
    // Lost a race with a confirmation or another split.
    throw validationError(
      'This segment can no longer be split because it is deleted, already split, or confirmed.',
      undefined,
      ERROR_CODES.SEGMENT_SPLIT_NOT_ALLOWED
    );
  }

  // A correction can reach the segment between the check above and the split (the
  // correction index is eventually consistent). Re-check now that the split is
  // committed and roll it back rather than leave the correction on a hidden segment.
  if (await hasBlockingCorrections(segment)) {
    const halves = await Promise.all(
      [firstId, secondId].map((id) => getSegmentRecord(sessionId, id, { consistent: true }))
    );
    if (halves[0] && halves[1]) {
      await unsplitSegmentRecord({ original: segment, firstHalf: halves[0], secondHalf: halves[1] });
    }
    throw validationError(
      'This segment already has corrections and cannot be split.',
      undefined,
      ERROR_CODES.SEGMENT_SPLIT_HAS_CORRECTIONS
    );
  }

  return {
    sessionId,
    sessionName: session.name,
    originalSegmentId: segmentId,
    segments: [first, second],
  };
}

export interface UnsplitSegmentResult {
  sessionId: string;
  sessionName: string;
  /** The two halves that were removed. */
  removedSegmentIds: [string, string];
  /** The original segment that is live again. */
  segment: {
    segmentId: string;
    startTime: number;
    endTime: number;
    originalText: string;
    speakerLabel?: string;
  };
}

/**
 * Undo a split: the original segment comes back and the two halves are removed.
 *
 * Business rules:
 * - Any reviewer with access to the session may undo (same as splitting).
 * - COMPLETED sessions are read-only.
 * - `segmentId` is either half of the split.
 * - Both halves must still be untouched: no corrections, not confirmed, not
 *   deleted and not split again. Otherwise undoing would discard reviewer work.
 *
 * @throws notFoundError when the session or segment does not exist
 * @throws validationError when the segment is not a half of a split or a half was changed
 */
export async function unsplitSegment(
  user: AuthUser,
  sessionId: string,
  segmentId: string
): Promise<UnsplitSegmentResult> {
  const session = await getSessionById(sessionId);
  if (!session) {
    throw notFoundError('Session not found', undefined, ERROR_CODES.SESSION_NOT_FOUND);
  }
  await checkSessionAccess(user, sessionId);
  assertSessionEditable(session);

  const half = await getSegmentRecord(sessionId, segmentId, { consistent: true });
  if (!half) {
    throw notFoundError('Segment not found', undefined, ERROR_CODES.SEGMENT_NOT_FOUND);
  }
  const notSplit = () =>
    validationError(
      'This segment is not a part of a split.',
      undefined,
      ERROR_CODES.SEGMENT_NOT_SPLIT
    );
  if (!half.splitFrom) {
    throw notSplit();
  }
  const original = await getSegmentRecord(sessionId, half.splitFrom, { consistent: true });
  if (!original?.splitInto || !original.splitInto.includes(segmentId)) {
    throw notSplit();
  }
  const otherId = original.splitInto[0] === segmentId ? original.splitInto[1] : original.splitInto[0];
  const other = await getSegmentRecord(sessionId, otherId, { consistent: true });
  if (!other) {
    throw notSplit();
  }
  const [firstHalf, secondHalf]: [SegmentRecord, SegmentRecord] =
    original.splitInto[0] === segmentId ? [half, other] : [other, half];

  const notAllowed = () =>
    validationError(
      'The split cannot be undone because a part of it was already changed.',
      undefined,
      ERROR_CODES.SEGMENT_UNSPLIT_NOT_ALLOWED
    );
  for (const part of [firstHalf, secondHalf]) {
    if (part.deleted || part.splitInto || part.consensusStatus !== 'UNDECIDED') {
      throw notAllowed();
    }
  }
  const corrected = await Promise.all([firstHalf, secondHalf].map(hasBlockingCorrections));
  if (corrected.some(Boolean)) {
    throw notAllowed();
  }

  const done = await unsplitSegmentRecord({ original, firstHalf, secondHalf });
  if (!done) {
    // Lost a race with a correction-driven change or another undo.
    throw notAllowed();
  }

  return {
    sessionId,
    sessionName: session.name,
    removedSegmentIds: [firstHalf.segmentId, secondHalf.segmentId],
    segment: {
      segmentId: original.segmentId,
      startTime: original.startTime,
      endTime: original.endTime,
      originalText: original.originalText,
      ...(original.speakerLabel ? { speakerLabel: original.speakerLabel } : {}),
    },
  };
}
