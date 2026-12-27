import { useTranslation } from 'react-i18next';

export interface DemonstrativeBadgeProps {
  segmentId: string;
  /** クリックで、そのセグメントの修正候補（指示語の補完を含む）を開く。 */
  onClick: (segmentId: string) => void;
}

/**
 * DemonstrativeBadge - 指示語（これ・それ・ここ など）を含むセグメントの目印
 *
 * 画面内テキストの抽出が完了している動画で、指示語を画面上の語で補う候補が
 * 出せそうなセグメントに表示する。クリックすると修正候補ポップアップを開く。
 * Requirements (demonstrative-resolution): R6.2
 */
export function DemonstrativeBadge({ segmentId, onClick }: DemonstrativeBadgeProps) {
  const { t } = useTranslation('review');
  return (
    <button
      type="button"
      data-testid="demonstrative-badge"
      aria-label={t('demonstrative.badgeAriaLabel')}
      onClick={(e) => {
        e.stopPropagation();
        onClick(segmentId);
      }}
      className="self-start text-xs font-medium text-blue-700 bg-blue-50 px-2 py-0.5 rounded whitespace-nowrap hover:bg-blue-100 focus:outline-none focus:ring-2 focus:ring-blue-400 transition-colors"
    >
      {t('demonstrative.badge')}
    </button>
  );
}
