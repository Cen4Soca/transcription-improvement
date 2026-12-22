/**
 * Marker sent as `afterText` of a DELETE correction.
 * Keep in sync with backend/src/utils/deleted-sentinel.ts (types and constants
 * are duplicated between packages by design).
 */
export const DELETED_SENTINEL = '__DELETED__';

/** True when a consensus/reviewer answer text means "delete this segment". */
export function isDeletedText(text: string | undefined | null): boolean {
  return text === DELETED_SENTINEL;
}
