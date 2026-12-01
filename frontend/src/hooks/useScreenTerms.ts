import { useCallback, useEffect, useState } from 'react';
import type { GlossaryApi } from '../services/glossary-api';
import type { AppError } from '../types/api';
import type {
  ScreenTermActionData,
  ScreenTermActionInput,
  ScreenTermListData,
} from '../types/glossary';

interface ListState {
  key: string;
  data: ScreenTermListData | null;
  error: AppError | null;
}

export interface UseScreenTermsReturn {
  data: ScreenTermListData | null;
  isLoading: boolean;
  error: AppError | null;
  /** 承認・却下・編集のいずれかを実行中の用語候補のキー。 */
  busyTermKey: string | null;
  actionError: AppError | null;
  /** 承認・却下・編集を実行する。成功したら結果（一覧は取り直す）、失敗したら null。 */
  act: (termKey: string, input: ScreenTermActionInput) => Promise<ScreenTermActionData | null>;
  reload: () => void;
}

/**
 * useScreenTerms - セッションの用語候補の取得と、承認・却下・編集。
 *
 * `enabled` が false（TeamLeader 未満、音声メディアなど）のときは何も取得しない。
 */
export function useScreenTerms(
  api: GlossaryApi | undefined,
  sessionId: string | undefined,
  enabled: boolean
): UseScreenTermsReturn {
  const [reloadKey, setReloadKey] = useState(0);
  const [listState, setListState] = useState<ListState | null>(null);
  const [busyTermKey, setBusyTermKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<AppError | null>(null);

  const active = enabled && api !== undefined && !!sessionId;
  const requestKey = active ? `${sessionId}:${reloadKey}` : null;

  useEffect(() => {
    if (!active || !api || !sessionId || !requestKey) return;
    let cancelled = false;
    api.listScreenTerms(sessionId).then((result) => {
      if (cancelled) return;
      setListState(
        result.ok
          ? { key: requestKey, data: result.value.data, error: null }
          : { key: requestKey, data: null, error: result.error }
      );
    });
    return () => {
      cancelled = true;
    };
  }, [active, api, sessionId, requestKey]);

  const reload = useCallback(() => setReloadKey((key) => key + 1), []);

  const act = useCallback(
    async (termKey: string, input: ScreenTermActionInput): Promise<ScreenTermActionData | null> => {
      if (!api || !sessionId) return null;
      setBusyTermKey(termKey);
      setActionError(null);
      const result = await api.actOnScreenTerm(sessionId, termKey, input);
      setBusyTermKey(null);
      if (!result.ok) {
        setActionError(result.error);
        return null;
      }
      reload();
      return result.value.data;
    },
    [api, sessionId, reload]
  );

  // 最新の取得結果。再取得中（承認の直後など）は、同じセッションの前の結果を出し続ける
  // （一覧がちらつかないように）。セッションが変わったら、前の結果は出さない。
  const current = requestKey !== null && listState?.key === requestKey ? listState : null;
  const previous = active && listState?.key.startsWith(`${sessionId}:`) ? listState : null;
  const shown = current ?? previous;

  return {
    data: active ? (shown?.data ?? null) : null,
    isLoading: active && shown === null,
    error: active ? (current?.error ?? null) : null,
    busyTermKey,
    actionError,
    act,
    reload,
  };
}
