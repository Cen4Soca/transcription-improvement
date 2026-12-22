import { useTranslation } from 'react-i18next';
import type { Segment } from '../types/segment';
import type { FillerDetectionStatus } from '../hooks/useFillerDetection';
import { formatTimestamp } from '../utils/segments';

export interface FillerCandidatesPanelProps {
  status: Exclude<FillerDetectionStatus, 'idle'>;
  /** Candidate segments to list, in display order. */
  candidates: Segment[];
  /** Candidates currently checked for deletion. */
  checkedIds: ReadonlySet<string>;
  /** Judged chunks / total chunks, shown while running. */
  progress: { resolved: number; total: number } | null;
  /** The run ended before every part was judged. */
  incomplete?: boolean;
  /** Translated error message (status 'error'). */
  errorMessage?: string | null;
  isDeleting?: boolean;
  /** Number of candidates whose deletion failed in the last attempt. */
  failedCount?: number;
  onToggle: (segmentId: string) => void;
  onSelectAll: () => void;
  onClearAll: () => void;
  onDeleteChecked: () => void;
  /** Move to the segment (seek the media) so the reviewer can check it. */
  onJump: (segmentId: string) => void;
  onRerun: () => void;
  onClose: () => void;
}

/**
 * FillerCandidatesPanel - proposes segments that contain only filler words for deletion.
 *
 * Candidates start checked; the reviewer can uncheck any of them, jump to a segment to
 * listen to it, and delete the checked ones. Nothing is deleted without this explicit
 * confirmation, because the detection can misjudge short acknowledgements.
 */
export function FillerCandidatesPanel({
  status,
  candidates,
  checkedIds,
  progress,
  incomplete = false,
  errorMessage,
  isDeleting = false,
  failedCount = 0,
  onToggle,
  onSelectAll,
  onClearAll,
  onDeleteChecked,
  onJump,
  onRerun,
  onClose,
}: FillerCandidatesPanelProps) {
  const { t } = useTranslation('review');
  const checkedCount = candidates.filter((s) => checkedIds.has(s.segmentId)).length;
  const isRunning = status === 'running';

  return (
    <section
      aria-label={t('filler.panelAriaLabel')}
      className="px-4 py-3 border-b border-amber-200 bg-amber-50"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-amber-900">{t('filler.heading')}</h2>
        <button
          type="button"
          onClick={onClose}
          aria-label={t('filler.closeAriaLabel')}
          className="px-2 py-1 text-xs font-medium text-gray-700 bg-white border border-gray-300 rounded hover:bg-gray-100 focus:outline-none focus:ring-2 focus:ring-gray-400 transition-colors"
        >
          {t('filler.close')}
        </button>
      </div>

      {isRunning && (
        <p role="status" className="mt-2 text-sm text-amber-900">
          {progress && progress.total > 0
            ? t('filler.detecting', { resolved: progress.resolved, total: progress.total })
            : t('filler.detectingNoProgress')}
        </p>
      )}

      {status === 'error' && errorMessage && (
        <div role="alert" className="mt-2 flex items-center gap-3 text-sm text-red-700">
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={onRerun}
            className="px-2 py-1 text-xs font-medium text-red-700 bg-white border border-red-300 rounded hover:bg-red-50 focus:outline-none focus:ring-2 focus:ring-red-400 transition-colors"
          >
            {t('filler.rerun')}
          </button>
        </div>
      )}

      {status === 'done' && incomplete && (
        <div role="status" className="mt-2 flex items-center gap-3 text-sm text-amber-900">
          <span>{t('filler.incompleteNotice')}</span>
          <button
            type="button"
            onClick={onRerun}
            className="px-2 py-1 text-xs font-medium text-amber-900 bg-white border border-amber-300 rounded hover:bg-amber-100 focus:outline-none focus:ring-2 focus:ring-amber-400 transition-colors"
          >
            {t('filler.rerun')}
          </button>
        </div>
      )}

      {status === 'done' && candidates.length === 0 && (
        <p role="status" className="mt-2 text-sm text-gray-700">
          {t('filler.noCandidates')}
        </p>
      )}

      {candidates.length > 0 && (
        <>
          <p className="mt-2 text-xs text-gray-700">{t('filler.hint')}</p>

          <ul
            aria-label={t('filler.candidateListAriaLabel')}
            className="mt-2 max-h-56 overflow-auto divide-y divide-amber-100 rounded border border-amber-100 bg-white"
          >
            {candidates.map((segment) => (
              <li key={segment.segmentId} className="flex items-center gap-3 px-3 py-1.5">
                <input
                  type="checkbox"
                  checked={checkedIds.has(segment.segmentId)}
                  onChange={() => onToggle(segment.segmentId)}
                  disabled={isDeleting}
                  aria-label={t('filler.selectCandidateAriaLabel')}
                  className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-2 focus:ring-blue-400"
                />
                <span className="text-xs text-gray-500 font-mono whitespace-nowrap">
                  {formatTimestamp(segment.startTime)}
                </span>
                <span className="flex-1 text-sm text-gray-900 break-words">
                  {segment.originalText}
                </span>
                <button
                  type="button"
                  onClick={() => onJump(segment.segmentId)}
                  aria-label={t('filler.jumpAriaLabel')}
                  className="px-2 py-0.5 text-xs font-medium text-blue-700 bg-blue-50 rounded hover:bg-blue-100 focus:outline-none focus:ring-2 focus:ring-blue-400 transition-colors"
                >
                  {t('filler.jump')}
                </button>
              </li>
            ))}
          </ul>

          <div className="mt-2 flex flex-wrap items-center gap-3">
            <span role="status" className="text-sm font-medium text-amber-900">
              {t('filler.checkedCount', { count: checkedCount })}
            </span>
            <button
              type="button"
              onClick={onDeleteChecked}
              disabled={isDeleting || checkedCount === 0}
              aria-label={t('filler.deleteCheckedAriaLabel')}
              className="px-3 py-1 text-sm font-medium text-white bg-red-600 rounded hover:bg-red-700 focus:outline-none focus:ring-2 focus:ring-red-400 disabled:opacity-60 transition-colors"
            >
              {isDeleting ? t('filler.deleting') : t('filler.deleteChecked')}
            </button>
            <button
              type="button"
              onClick={onSelectAll}
              disabled={isDeleting || checkedCount === candidates.length}
              className="px-2 py-1 text-xs font-medium text-gray-700 bg-white border border-gray-300 rounded hover:bg-gray-100 focus:outline-none focus:ring-2 focus:ring-gray-400 disabled:opacity-60 transition-colors"
            >
              {t('filler.selectAll')}
            </button>
            <button
              type="button"
              onClick={onClearAll}
              disabled={isDeleting || checkedCount === 0}
              className="px-2 py-1 text-xs font-medium text-gray-700 bg-white border border-gray-300 rounded hover:bg-gray-100 focus:outline-none focus:ring-2 focus:ring-gray-400 disabled:opacity-60 transition-colors"
            >
              {t('filler.clearAll')}
            </button>
            {failedCount > 0 && (
              <span role="alert" className="text-sm text-red-700">
                {t('filler.partialFailure', { count: failedCount })}
              </span>
            )}
          </div>
        </>
      )}
    </section>
  );
}
