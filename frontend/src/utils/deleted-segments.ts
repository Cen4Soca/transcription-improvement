import type { Segment } from '../types/segment';

/**
 * How a deleted segment is treated on screen.
 * - 'confirmed': a consensus confirmed the deletion (segment.deleted)
 * - 'pending':   only the current reviewer's own vote deletes it so far
 */
export type DeletedState = 'confirmed' | 'pending';

/** Deleted state of a segment, or null when it is not deleted. */
export function getDeletedState(
  segment: Pick<Segment, 'segmentId' | 'deleted'>,
  pendingDeletedIds?: ReadonlySet<string>
): DeletedState | null {
  if (segment.deleted === true) {
    return 'confirmed';
  }
  if (pendingDeletedIds?.has(segment.segmentId)) {
    return 'pending';
  }
  return null;
}

/** Segments that are not deleted (neither confirmed nor by the reviewer's own vote). */
export function filterActiveSegments(
  segments: Segment[],
  pendingDeletedIds?: ReadonlySet<string>
): Segment[] {
  return segments.filter((s) => getDeletedState(s, pendingDeletedIds) === null);
}
