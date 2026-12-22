/**
 * Marker stored in `afterText` of a DELETE correction and in the confirmed
 * `consensusText` of a deleted segment.
 *
 * An empty string cannot be used: aggregation only persists a truthy
 * consensusText and the download falls back to originalText when it is unset.
 * Keep in sync with frontend/src/utils/deleted-sentinel.ts (types are
 * duplicated between packages by design).
 */
export const DELETED_SENTINEL = '__DELETED__';

/** True when the given consensus/answer text represents a segment deletion. */
export function isDeletedText(text: string | undefined | null): boolean {
  return text === DELETED_SENTINEL;
}
