import { useCallback, useEffect, useRef, useState } from 'react';
import type { ScreenTextApi } from '../services/screen-text-api';
import type { AppError } from '../types/api';
import type { ScreenTextView } from '../types/screen-text';
import { isExtractionRunning } from '../utils/screenText';

/** 抽出中のあいだ、状態を取り直す間隔（ミリ秒）。 */
export const SCREEN_TEXT_POLL_INTERVAL_MS = 10_000;

export interface UseScreenTextReturn {
  /** 取得済みの画面内テキスト。未取得・無効時は null。 */
  view: ScreenTextView | null;
  isLoading: boolean;
  error: AppError | null;
  /** 抽出の開始リクエスト中か。 */
  isStarting: boolean;
  /** 抽出の開始に失敗したときのエラー。 */
  startError: AppError | null;
  reload: () => void;
  /** 抽出を開始して、状態を取り直す。成功したら true。 */
  startExtraction: (mediaFileId: string) => Promise<boolean>;
}

/**
 * useScreenText - セッションの動画の画面内テキストを取得して保持する。
 *
 * - `enabled` が false（音声メディア、API 未指定など）のときは何も取得しない。
 * - 抽出が進行中（待機中・実行中）のあいだは、一定間隔で自動的に取り直す。
 * - 校閲画面は1回の取得結果を保持し、再生位置による絞り込みはクライアントで行う。
 */
export function useScreenText(
  api: ScreenTextApi | undefined,
  sessionId: string | undefined,
  enabled: boolean
): UseScreenTextReturn {
  const [view, setView] = useState<ScreenTextView | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const [isStarting, setIsStarting] = useState(false);
  const [startError, setStartError] = useState<AppError | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const loadedOnceRef = useRef(false);

  // 無効時（音声メディア、API 未指定など）は、保持している値を返さない（effect 内で state を初期化しない）。
  const active = enabled && api !== undefined && !!sessionId;

  const reload = useCallback(() => setReloadKey((key) => key + 1), []);

  useEffect(() => {
    if (!active) {
      loadedOnceRef.current = false;
      return;
    }

    let cancelled = false;
    // 初回だけ読み込み表示にする（自動更新でちらつかせない）。
    if (!loadedOnceRef.current) setIsLoading(true);

    api.getSessionScreenText(sessionId).then((result) => {
      if (cancelled) return;
      loadedOnceRef.current = true;
      setIsLoading(false);
      if (result.ok) {
        setView(result.value.data);
        setError(null);
      } else {
        setError(result.error);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [api, sessionId, active, reloadKey]);

  // 抽出が進行中のあいだは、一定間隔で取り直す。
  useEffect(() => {
    if (!active || !isExtractionRunning(view?.status)) return;
    const timer = setTimeout(reload, SCREEN_TEXT_POLL_INTERVAL_MS);
    return () => clearTimeout(timer);
  }, [active, view, reload]);

  const startExtraction = useCallback(
    async (mediaFileId: string): Promise<boolean> => {
      if (!api) return false;
      setIsStarting(true);
      setStartError(null);
      const result = await api.startExtraction(mediaFileId);
      setIsStarting(false);
      if (!result.ok) {
        setStartError(result.error);
        return false;
      }
      reload();
      return true;
    },
    [api, reload]
  );

  return {
    view: active ? view : null,
    isLoading: active && isLoading,
    error: active ? error : null,
    isStarting,
    startError,
    reload,
    startExtraction,
  };
}
