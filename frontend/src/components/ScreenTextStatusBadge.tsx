import { useTranslation } from 'react-i18next';
import type { ScreenTextStatus } from '../types/screen-text';

export interface ScreenTextStatusBadgeProps {
  /** 抽出の状態。未処理のメディアは undefined。 */
  status?: ScreenTextStatus;
}

const STATUS_STYLES: Record<ScreenTextStatus | 'NOT_PROCESSED', string> = {
  NOT_PROCESSED: 'bg-gray-100 text-gray-700',
  DISABLED: 'bg-gray-100 text-gray-700',
  PENDING: 'bg-yellow-100 text-yellow-800',
  IN_PROGRESS: 'bg-purple-100 text-purple-800',
  COMPLETED: 'bg-green-100 text-green-800',
  FAILED: 'bg-red-100 text-red-800',
};

/**
 * ScreenTextStatusBadge - 動画の画面内テキストの抽出状態を表示するバッジ。
 * 色だけに頼らず、状態をテキストでも示す（アクセシビリティ）。
 */
export function ScreenTextStatusBadge({ status }: ScreenTextStatusBadgeProps) {
  const { t } = useTranslation('screenText');
  const key = status ?? 'NOT_PROCESSED';
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${STATUS_STYLES[key]}`}
      data-testid="screen-text-status"
      data-status={key}
    >
      {t(`status.${key}`)}
    </span>
  );
}
