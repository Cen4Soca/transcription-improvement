import type { CorrectionRecord } from '../repositories/correction-repository.js';

/**
 * Decide whether the corrections on a segment carry reviewer work that a split
 * (or the undo of a split) would discard.
 *
 * Corrections that leave the text as it is do not count: confirming a segment
 * without changing it, or reverting it to the original text. They only record
 * that the reviewer looked at it, so the reviewer can confirm the new segments
 * again. A speaker change (SPEAKER) does not count either: it is personal to the
 * reviewer, takes no part in consensus and is only applied to that reviewer's
 * own download, so the split does not discard shared work.
 *
 * Blocking corrections:
 * - DELETE corrections (a deletion vote).
 * - A reviewer's latest TEXT correction when it differs from the segment's
 *   original text.
 *
 * @param corrections - All corrections for the segment, any order.
 * @param originalText - The segment's original (uncorrected) text.
 */
export function hasContentCorrections(
  corrections: Pick<CorrectionRecord, 'userId' | 'correctionType' | 'afterText' | 'createdAt'>[],
  originalText: string
): boolean {
  const latestTextByUser = new Map<string, { afterText: string; createdAt: string }>();
  for (const correction of corrections) {
    if (correction.correctionType === 'DELETE') {
      return true;
    }
    if (correction.correctionType !== 'TEXT') continue;
    const latest = latestTextByUser.get(correction.userId);
    if (!latest || correction.createdAt >= latest.createdAt) {
      latestTextByUser.set(correction.userId, {
        afterText: correction.afterText,
        createdAt: correction.createdAt,
      });
    }
  }
  for (const { afterText } of latestTextByUser.values()) {
    if (afterText !== originalText) return true;
  }
  return false;
}
