/**
 * Select every id between `anchorId` and `targetId` (inclusive) in display order,
 * added to the current selection. Used for Shift+click range selection.
 *
 * Returns null when either id is not part of `orderedIds`, so the caller can fall
 * back to a plain toggle.
 */
export function addRangeToSelection(
  orderedIds: readonly string[],
  selected: ReadonlySet<string>,
  anchorId: string,
  targetId: string
): Set<string> | null {
  const from = orderedIds.indexOf(anchorId);
  const to = orderedIds.indexOf(targetId);
  if (from === -1 || to === -1) {
    return null;
  }
  const [start, end] = from <= to ? [from, to] : [to, from];
  const next = new Set(selected);
  for (let i = start; i <= end; i++) {
    next.add(orderedIds[i] as string);
  }
  return next;
}

/** Keep only the selected ids that are still selectable (visible and not deleted). */
export function pruneSelection(
  selected: ReadonlySet<string>,
  selectableIds: readonly string[]
): Set<string> {
  const selectable = new Set(selectableIds);
  return new Set(Array.from(selected).filter((id) => selectable.has(id)));
}
