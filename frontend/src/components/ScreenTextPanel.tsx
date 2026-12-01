import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AppError } from '../types/api';
import type { ScreenTextView } from '../types/screen-text';
import { translateError } from '../utils/translateError';
import { activeLinesAt, extractionActionFor, isExtractionRunning } from '../utils/screenText';

export interface ScreenTextPanelProps {
  /** 取得済みの画面内テキスト。未取得のときは null。 */
  view: ScreenTextView | null;
  isLoading: boolean;
  error: AppError | null;
  /** 現在の再生位置（秒）。 */
  currentTime: number;
  /** 抽出を開始する操作。指定がなければ、操作のボタンは出さない。 */
  onStartExtraction?: () => void;
  isStarting?: boolean;
  startError?: AppError | null;
}

/** コピー操作の aria-label に入れる、テキストの最大文字数。 */
const ARIA_TEXT_MAX = 40;

function shorten(text: string): string {
  const chars = Array.from(text);
  return chars.length > ARIA_TEXT_MAX ? `${chars.slice(0, ARIA_TEXT_MAX).join('')}…` : text;
}

/**
 * ScreenTextPanel - 校閲画面で、再生位置に表示されている画面内テキストを見せる補助パネル。
 *
 * - 再生位置を含む表示区間の行を、表示開始の早い順に並べる。
 * - 各行にコピー操作を付け、正しい表記をそのまま修正欄に貼れるようにする。
 * - 抽出の状態（未処理、無効、実行中、失敗）に応じて、案内と操作を出す。
 */
export function ScreenTextPanel({
  view,
  isLoading,
  error,
  currentTime,
  onStartExtraction,
  isStarting = false,
  startError = null,
}: ScreenTextPanelProps) {
  const { t } = useTranslation(['screenText', 'errors']);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimer.current) clearTimeout(resetTimer.current);
    };
  }, []);

  const lines = useMemo(
    () => (view ? activeLinesAt(view.lines, currentTime) : []),
    [view, currentTime]
  );

  const copy = useCallback(async (id: string, text: string) => {
    if (resetTimer.current) clearTimeout(resetTimer.current);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setCopyFailed(false);
    } catch {
      setCopiedId(null);
      setCopyFailed(true);
    }
    resetTimer.current = setTimeout(() => {
      setCopiedId(null);
      setCopyFailed(false);
    }, 2000);
  }, []);

  const status = view?.status;
  const action = extractionActionFor(status);
  const running = isExtractionRunning(status);
  const errorCodeMessage = view?.errorCode
    ? t(`errors:${view.errorCode}`, { defaultValue: t('panel.failed') })
    : t('panel.failed');

  function renderBody() {
    if (isLoading) {
      return (
        <p className="text-sm text-gray-500" role="status">
          {t('panel.loading')}
        </p>
      );
    }
    if (error) {
      return (
        <p className="text-sm text-red-700" role="alert">
          {t('panel.loadFailed', { message: translateError(error) })}
        </p>
      );
    }
    if (!view) return null;

    return (
      <>
        {running && (
          <p className="text-sm text-gray-600" role="status">
            {t('panel.processing')}
          </p>
        )}
        {status === undefined && (
          <p className="text-sm text-gray-600">{t('panel.notProcessed')}</p>
        )}
        {status === 'DISABLED' && (
          <div className="text-sm text-gray-600 space-y-1">
            <p>{t('panel.disabled')}</p>
            <p className="text-xs text-gray-500">{t('panel.disabledHint')}</p>
          </div>
        )}
        {status === 'FAILED' && (
          <p className="text-sm text-red-700" role="alert">
            {errorCodeMessage}
          </p>
        )}

        {lines.length > 0 && (
          <ul className="space-y-1" aria-label={t('panel.listAriaLabel')}>
            {lines.map((line) => (
              <li
                key={line.id}
                className="flex items-start justify-between gap-2 rounded px-2 py-1 hover:bg-gray-50"
              >
                <span className="text-sm text-gray-900 break-words min-w-0">{line.text}</span>
                <button
                  type="button"
                  onClick={() => copy(line.id, line.text)}
                  className="shrink-0 text-xs text-blue-700 hover:text-blue-900 focus:outline-none focus:ring-2 focus:ring-blue-500 rounded px-2 py-0.5"
                  aria-label={t('panel.copyAriaLabel', { text: shorten(line.text) })}
                >
                  {copiedId === line.id ? t('panel.copied') : t('panel.copy')}
                </button>
              </li>
            ))}
          </ul>
        )}

        {lines.length === 0 && (status === 'COMPLETED' || (status === 'FAILED' && view.lines.length > 0)) && (
          <p className="text-sm text-gray-500">{t('panel.empty')}</p>
        )}

        {action && onStartExtraction && (
          <div className="pt-1">
            <button
              type="button"
              onClick={onStartExtraction}
              disabled={isStarting}
              className="text-sm px-3 py-1 rounded border border-blue-600 text-blue-700 hover:bg-blue-50 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isStarting ? t('action.starting') : t(`action.${action}`)}
            </button>
          </div>
        )}
        {startError && (
          <p className="text-sm text-red-700" role="alert">
            {t('action.startFailed', { message: translateError(startError) })}
          </p>
        )}
        {copyFailed && (
          <p className="text-xs text-red-700" role="alert">
            {t('panel.copyFailed')}
          </p>
        )}
      </>
    );
  }

  return (
    <section
      className="border border-gray-200 rounded-lg bg-white p-3 space-y-2"
      aria-label={t('panel.ariaLabel')}
    >
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-gray-900">{t('panel.title')}</h2>
        {view && view.lines.length > 0 && (
          <span className="text-xs text-gray-500">{t('panel.lineCount', { count: view.lines.length })}</span>
        )}
      </div>
      {renderBody()}
    </section>
  );
}
