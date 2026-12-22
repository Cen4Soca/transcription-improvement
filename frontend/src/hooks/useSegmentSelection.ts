import { useCallback, useMemo, useState } from 'react';
import { addRangeToSelection, pruneSelection } from '../utils/segment-selection';

export interface SegmentSelection {
  /** Selected segment ids that are still selectable (stale ids are dropped). */
  selectedIds: Set<string>;
  /** Toggle one segment. With `extendRange`, select everything from the last clicked row. */
  toggle: (segmentId: string, extendRange?: boolean) => void;
  /** Replace the selection (e.g. keep only the segments whose deletion failed). */
  setSelection: (segmentIds: Iterable<string>) => void;
  /** Select all selectable segments. */
  selectAll: () => void;
  clear: () => void;
}

/**
 * Multi-select state for the review list.
 *
 * @param selectableIds ids of the rows that can be selected, in display order.
 *   Ids that stop being selectable (deleted, filtered out, confirmed) drop out
 *   of the selection automatically.
 */
export function useSegmentSelection(selectableIds: readonly string[]): SegmentSelection {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [anchorId, setAnchorId] = useState<string | null>(null);

  const selectedIds = useMemo(
    () => pruneSelection(selected, selectableIds),
    [selected, selectableIds]
  );

  const toggle = useCallback(
    (segmentId: string, extendRange = false) => {
      setSelected((prev) => {
        if (extendRange && anchorId !== null && anchorId !== segmentId) {
          const ranged = addRangeToSelection(selectableIds, prev, anchorId, segmentId);
          if (ranged) {
            return ranged;
          }
        }
        const next = new Set(prev);
        if (next.has(segmentId)) {
          next.delete(segmentId);
        } else {
          next.add(segmentId);
        }
        return next;
      });
      setAnchorId(segmentId);
    },
    [anchorId, selectableIds]
  );

  const setSelection = useCallback((segmentIds: Iterable<string>) => {
    setSelected(new Set(segmentIds));
  }, []);

  const selectAll = useCallback(() => {
    setSelected(new Set(selectableIds));
  }, [selectableIds]);

  const clear = useCallback(() => {
    setSelected(new Set());
    setAnchorId(null);
  }, []);

  return { selectedIds, toggle, setSelection, selectAll, clear };
}
