import { useTranslation } from 'react-i18next';

export interface SegmentBulkActionBarProps {
  /** Number of selected segments. The bar renders nothing when it is 0. */
  selectedCount: number;
  /** Number of selectable segments (enables "select all"). */
  selectableCount: number;
  /** A bulk deletion is running; actions are disabled. */
  isDeleting?: boolean;
  /** Number of segments whose deletion failed in the last attempt (0 hides the notice). */
  failedCount?: number;
  onDeleteSelected: () => void;
  onSelectAll: () => void;
  onClear: () => void;
}

/**
 * SegmentBulkActionBar - actions for the segments selected in the review list.
 *
 * Shows the selection size and offers deleting or clearing the selection. After a
 * partial failure the failed segments stay selected, so pressing "delete" again
 * retries only them.
 */
export function SegmentBulkActionBar({
  selectedCount,
  selectableCount,
  isDeleting = false,
  failedCount = 0,
  onDeleteSelected,
  onSelectAll,
  onClear,
}: SegmentBulkActionBarProps) {
  const { t } = useTranslation('review');

  if (selectedCount === 0) {
    return null;
  }

  return (
    <div
      role="toolbar"
      aria-label={t('bulk.barAriaLabel')}
      className="flex flex-wrap items-center gap-3 px-4 py-2 border-b border-blue-200 bg-blue-50"
    >
      <span className="text-sm font-medium text-blue-900" role="status">
        {t('bulk.selectedCount', { count: selectedCount })}
      </span>
      <button
        type="button"
        onClick={onDeleteSelected}
        disabled={isDeleting}
        aria-label={t('bulk.deleteSelectedAriaLabel')}
        className="px-3 py-1 text-sm font-medium text-white bg-red-600 rounded hover:bg-red-700 focus:outline-none focus:ring-2 focus:ring-red-400 disabled:opacity-60 transition-colors"
      >
        {isDeleting ? t('bulk.deleting') : t('bulk.deleteSelected')}
      </button>
      {selectedCount < selectableCount && (
        <button
          type="button"
          onClick={onSelectAll}
          disabled={isDeleting}
          className="px-3 py-1 text-sm font-medium text-blue-700 bg-white border border-blue-300 rounded hover:bg-blue-100 focus:outline-none focus:ring-2 focus:ring-blue-400 disabled:opacity-60 transition-colors"
        >
          {t('bulk.selectAll', { count: selectableCount })}
        </button>
      )}
      <button
        type="button"
        onClick={onClear}
        disabled={isDeleting}
        className="px-3 py-1 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded hover:bg-gray-100 focus:outline-none focus:ring-2 focus:ring-gray-400 disabled:opacity-60 transition-colors"
      >
        {t('bulk.clearSelection')}
      </button>
      {failedCount > 0 && (
        <span role="alert" className="text-sm text-red-700">
          {t('bulk.partialFailure', { count: failedCount })}
        </span>
      )}
    </div>
  );
}
