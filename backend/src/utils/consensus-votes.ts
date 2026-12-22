import { DELETED_SENTINEL } from './deleted-sentinel.js';

/**
 * Correction types that take part in the consensus vote.
 * SPEAKER / SPEAKER_RENAME corrections are personal and carry `afterText: ''`,
 * so they must never be counted as a vote for the empty text.
 */
const VOTING_CORRECTION_TYPES: ReadonlySet<string> = new Set(['TEXT', 'DELETE']);

export interface Vote {
  userId: string;
  afterText: string;
}

/**
 * Reduce raw Correction items (ascending by createdAt) to one vote per reviewer.
 *
 * - Only TEXT and DELETE corrections vote. Items without a correctionType are
 *   legacy TEXT corrections and still vote.
 * - The latest voting correction per reviewer wins, so a later TEXT edit
 *   supersedes an earlier DELETE (and vice versa).
 */
export function latestVotesByUser(items: ReadonlyArray<Record<string, unknown>>): Vote[] {
  const latestByUser = new Map<string, Vote>();
  for (const item of items) {
    const correctionType = (item['correctionType'] as string | undefined) ?? 'TEXT';
    if (!VOTING_CORRECTION_TYPES.has(correctionType)) {
      continue;
    }
    const userId = item['userId'] as string;
    const afterText = item['afterText'] as string;
    latestByUser.set(userId, { userId, afterText });
  }
  return Array.from(latestByUser.values());
}

/** True when the confirmed text means the segment is deleted. */
export function isDeletionConsensus(consensusText: string | undefined): boolean {
  return consensusText === DELETED_SENTINEL;
}
