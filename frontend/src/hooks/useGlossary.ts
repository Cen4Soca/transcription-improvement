import { useCallback, useEffect, useState } from 'react';
import type { GlossaryApi } from '../services/glossary-api';
import type { AppError, Result } from '../types/api';
import type { Team } from '../types/team';
import type {
  GlossaryExportResult,
  GlossaryImportResult,
  GlossaryTerm,
  GlossaryTermInput,
} from '../types/glossary';

interface TeamsState {
  loaded: boolean;
  teams: Team[];
  error: AppError | null;
}

interface ListState {
  /** どの取得の結果か（チーム + 再取得の回数）。 */
  key: string;
  terms: GlossaryTerm[];
  error: AppError | null;
}

export interface UseGlossaryReturn {
  teams: Team[];
  isLoadingTeams: boolean;
  /** 現在のチーム。選べるチームがなければ null。 */
  teamId: string | null;
  selectTeam: (teamId: string) => void;
  terms: GlossaryTerm[];
  isLoading: boolean;
  /** チーム一覧または用語集の取得エラー。 */
  error: AppError | null;
  /** 追加・編集・削除・取り込みの実行中か。 */
  isSaving: boolean;
  actionError: AppError | null;
  clearActionError: () => void;
  createTerm: (input: GlossaryTermInput) => Promise<boolean>;
  updateTerm: (termKey: string, input: GlossaryTermInput) => Promise<boolean>;
  deleteTerm: (termKey: string) => Promise<boolean>;
  importCsv: (csv: string) => Promise<GlossaryImportResult | null>;
  exportCsv: () => Promise<GlossaryExportResult | null>;
  reload: () => void;
}

/**
 * useGlossary - チームの用語集の取得と管理。
 *
 * - 選べるチーム（`/me/teams`）を取得し、最初のチームを選ぶ。チームを切り替えると、そのチームの用語を取り直す。
 * - 追加・編集・削除・CSV の取り込みに成功したら、用語集を取り直す。
 * - 読み込み中かどうかは、「取得結果がいま求めているものか」で導く（effect 内で state を同期的に更新しない）。
 */
export function useGlossary(api: GlossaryApi): UseGlossaryReturn {
  const [teamsState, setTeamsState] = useState<TeamsState>({ loaded: false, teams: [], error: null });
  const [chosenTeamId, setChosenTeamId] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [listState, setListState] = useState<ListState | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [actionError, setActionError] = useState<AppError | null>(null);

  const { teams } = teamsState;
  const teamId =
    chosenTeamId && teams.some((team) => team.teamId === chosenTeamId)
      ? chosenTeamId
      : (teams[0]?.teamId ?? null);
  const requestKey = teamId ? `${teamId}:${reloadKey}` : null;

  useEffect(() => {
    let cancelled = false;
    api.getMyTeams().then((result) => {
      if (cancelled) return;
      setTeamsState(
        result.ok
          ? { loaded: true, teams: result.value.data, error: null }
          : { loaded: true, teams: [], error: result.error }
      );
    });
    return () => {
      cancelled = true;
    };
  }, [api]);

  useEffect(() => {
    if (!teamId || !requestKey) return;
    let cancelled = false;
    api.listGlossary(teamId).then((result) => {
      if (cancelled) return;
      setListState(
        result.ok
          ? { key: requestKey, terms: result.value.data.terms, error: null }
          : { key: requestKey, terms: [], error: result.error }
      );
    });
    return () => {
      cancelled = true;
    };
  }, [api, teamId, requestKey]);

  const reload = useCallback(() => setReloadKey((key) => key + 1), []);
  const selectTeam = useCallback((id: string) => {
    setChosenTeamId(id);
    setActionError(null);
  }, []);
  const clearActionError = useCallback(() => setActionError(null), []);

  /** 書き込み系の共通処理。成功したら用語集を取り直す。 */
  const mutate = useCallback(
    async <T,>(run: () => Promise<Result<T, AppError>>): Promise<T | null> => {
      setIsSaving(true);
      setActionError(null);
      const result = await run();
      setIsSaving(false);
      if (!result.ok) {
        setActionError(result.error);
        return null;
      }
      reload();
      return result.value;
    },
    [reload]
  );

  const createTerm = useCallback(
    async (input: GlossaryTermInput) => {
      if (!teamId) return false;
      return (await mutate(() => api.createTerm(teamId, input))) !== null;
    },
    [api, teamId, mutate]
  );
  const updateTerm = useCallback(
    async (termKey: string, input: GlossaryTermInput) => {
      if (!teamId) return false;
      return (await mutate(() => api.updateTerm(teamId, termKey, input))) !== null;
    },
    [api, teamId, mutate]
  );
  const deleteTerm = useCallback(
    async (termKey: string) => {
      if (!teamId) return false;
      return (await mutate(() => api.deleteTerm(teamId, termKey))) !== null;
    },
    [api, teamId, mutate]
  );
  const importCsv = useCallback(
    async (csv: string) => {
      if (!teamId) return null;
      const response = await mutate(() => api.importCsv(teamId, csv));
      return response ? response.data : null;
    },
    [api, teamId, mutate]
  );
  const exportCsv = useCallback(async () => {
    if (!teamId) return null;
    setActionError(null);
    const result = await api.exportCsv(teamId);
    if (!result.ok) {
      setActionError(result.error);
      return null;
    }
    return result.value.data;
  }, [api, teamId]);

  const listIsCurrent = requestKey !== null && listState?.key === requestKey;

  return {
    teams,
    isLoadingTeams: !teamsState.loaded,
    teamId,
    selectTeam,
    terms: listIsCurrent ? listState.terms : [],
    isLoading: requestKey !== null && !listIsCurrent,
    error: teamsState.error ?? (listIsCurrent ? listState.error : null),
    isSaving,
    actionError,
    clearActionError,
    createTerm,
    updateTerm,
    deleteTerm,
    importCsv,
    exportCsv,
    reload,
  };
}
