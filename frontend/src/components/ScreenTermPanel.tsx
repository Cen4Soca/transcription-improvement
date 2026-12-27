import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AppError } from '../types/api';
import type {
  ScreenTerm,
  ScreenTermActionData,
  ScreenTermActionInput,
  ScreenTermListData,
} from '../types/glossary';
import { translateError } from '../utils/translateError';

export interface ScreenTermPanelProps {
  data: ScreenTermListData | null;
  isLoading: boolean;
  error: AppError | null;
  /** 承認・却下・編集を実行中の用語候補のキー。 */
  busyTermKey: string | null;
  actionError: AppError | null;
  onAct: (termKey: string, input: ScreenTermActionInput) => Promise<ScreenTermActionData | null>;
}

interface EditForm {
  term: string;
  reading: string;
  category: string;
}

const PRIORITY_STYLES: Record<ScreenTerm['priority'], string> = {
  HIGH: 'bg-red-100 text-red-800',
  MEDIUM: 'bg-yellow-100 text-yellow-800',
  LOW: 'bg-gray-100 text-gray-700',
};

const STATUS_STYLES: Record<ScreenTerm['status'], string> = {
  CANDIDATE: 'bg-blue-100 text-blue-800',
  APPROVED: 'bg-green-100 text-green-800',
  REJECTED: 'bg-gray-100 text-gray-600',
};

const BUTTON =
  'text-xs px-2 py-1 rounded border focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50 disabled:cursor-not-allowed';

/**
 * ScreenTermPanel - 動画の画面内テキストから抽出した用語候補を、TeamLeader 以上が確認する。
 *
 * - 優先度の高い順（サーバーが並べた順）に表示する。却下した候補は、既定では隠す。
 * - AI がすでによく知っている用語（isGeneral）は「一般的な用語」として折りたたむ。開けば承認もできる。
 * - 承認先は、承認できるチーム（セッションの割り当てチームと自分の所属チームの共通部分）から選ぶ。
 * - 承認前に、表記・読み・カテゴリを編集できる。
 */
export function ScreenTermPanel({
  data,
  isLoading,
  error,
  busyTermKey,
  actionError,
  onAct,
}: ScreenTermPanelProps) {
  const { t } = useTranslation(['glossary', 'errors']);
  const [chosenTeamId, setChosenTeamId] = useState<string | null>(null);
  const [showRejected, setShowRejected] = useState(false);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [form, setForm] = useState<EditForm>({ term: '', reading: '', category: '' });
  const [message, setMessage] = useState<string | null>(null);

  const eligibleTeams = data?.eligibleTeams ?? [];
  const teamId =
    chosenTeamId && eligibleTeams.some((team) => team.teamId === chosenTeamId)
      ? chosenTeamId
      : (eligibleTeams[0]?.teamId ?? null);
  const teamNames = new Map(eligibleTeams.map((team) => [team.teamId, team.name]));
  const terms = (data?.terms ?? []).filter((term) => showRejected || term.status !== 'REJECTED');
  // AI がすでによく知っている用語は折りたたみ、確認が必要な候補だけを先に見せる。
  const generalTerms = terms.filter((term) => term.isGeneral);
  const visibleTerms = terms.filter((term) => !term.isGeneral);

  function startEdit(term: ScreenTerm) {
    setEditingKey(term.termKey);
    setForm({ term: term.editedTerm ?? term.term, reading: term.reading ?? '', category: term.category ?? '' });
  }

  async function approve(term: ScreenTerm) {
    if (!teamId) return;
    setMessage(null);
    const result = await onAct(term.termKey, { action: 'approve', teamId });
    if (result) {
      setMessage(result.glossaryTermCreated === false ? t('terms.alreadyExists') : t('terms.approved'));
    }
  }

  async function reject(term: ScreenTerm) {
    setMessage(null);
    await onAct(term.termKey, { action: 'reject' });
  }

  async function saveEdit(term: ScreenTerm) {
    setMessage(null);
    const result = await onAct(term.termKey, {
      action: 'edit',
      term: form.term,
      reading: form.reading,
      category: form.category,
    });
    if (result) setEditingKey(null);
  }

  function renderBody() {
    if (isLoading) {
      return (
        <p className="text-sm text-gray-500" role="status">
          {t('terms.loading')}
        </p>
      );
    }
    if (error) {
      return (
        <p className="text-sm text-red-700" role="alert">
          {t('terms.loadFailed', { message: translateError(error) })}
        </p>
      );
    }
    if (!data) return null;
    function renderList(list: ScreenTerm[], ariaLabel: string, showFamiliarity: boolean) {
      return (
              <ul className="space-y-2" aria-label={ariaLabel}>
                {list.map((term) => {
                  const label = term.editedTerm ?? term.term;
                  const busy = busyTermKey === term.termKey;
                  const approvedHere = teamId !== null && term.approvedTeamIds.includes(teamId);
                  const editing = editingKey === term.termKey;
                  return (
                    <li key={term.termKey} className="border border-gray-200 rounded p-2 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-gray-900 break-words">{label}</span>
                        <span className={`text-xs px-2 py-0.5 rounded-full ${PRIORITY_STYLES[term.priority]}`}>
                          {t(`terms.priority_${term.priority}`)}
                        </span>
                        <span className={`text-xs px-2 py-0.5 rounded-full ${STATUS_STYLES[term.status]}`}>
                          {t(`terms.status_${term.status}`)}
                        </span>
                        <span className="text-xs text-gray-500">{t('terms.appearances', { count: term.lineCount })}</span>
                        {showFamiliarity && term.familiarity !== undefined && (
                          <span className="text-xs text-gray-500">{t('terms.familiarity', { score: term.familiarity })}</span>
                        )}
                      </div>
                      {term.approvedTeamIds.length > 0 && (
                        <p className="text-xs text-green-700">
                          {t('terms.approvedFor', {
                            teams: term.approvedTeamIds.map((id) => teamNames.get(id) ?? id).join(', '),
                          })}
                        </p>
                      )}

                      {editing ? (
                        <div className="grid gap-2 sm:grid-cols-3">
                          {(
                            [
                              ['term', 'termLabel'],
                              ['reading', 'readingLabel'],
                              ['category', 'categoryLabel'],
                            ] as const
                          ).map(([field, labelKey]) => (
                            <label key={field} className="text-xs text-gray-700 flex flex-col gap-1">
                              {t(`terms.${labelKey}`)}
                              <input
                                type="text"
                                value={form[field]}
                                onChange={(event) => setForm({ ...form, [field]: event.target.value })}
                                className="text-sm border border-gray-300 rounded px-2 py-1 focus:outline-none focus:ring-2 focus:ring-blue-500"
                              />
                            </label>
                          ))}
                          <div className="sm:col-span-3 flex gap-2">
                            <button
                              type="button"
                              onClick={() => saveEdit(term)}
                              disabled={busy}
                              className={`${BUTTON} border-blue-600 text-blue-700 hover:bg-blue-50`}
                            >
                              {t('terms.save')}
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingKey(null)}
                              className={`${BUTTON} border-gray-300 text-gray-700 hover:bg-gray-50`}
                            >
                              {t('terms.cancel')}
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => approve(term)}
                            disabled={busy || teamId === null || approvedHere}
                            aria-describedby={teamId === null ? 'screen-term-no-team' : undefined}
                            aria-label={t('terms.approveAria', { term: label })}
                            className={`${BUTTON} border-green-600 text-green-700 hover:bg-green-50`}
                          >
                            {t('terms.approve')}
                          </button>
                          <button
                            type="button"
                            onClick={() => reject(term)}
                            disabled={busy || term.status === 'APPROVED' || term.status === 'REJECTED'}
                            aria-label={t('terms.rejectAria', { term: label })}
                            className={`${BUTTON} border-gray-400 text-gray-700 hover:bg-gray-50`}
                          >
                            {t('terms.reject')}
                          </button>
                          <button
                            type="button"
                            onClick={() => startEdit(term)}
                            disabled={busy}
                            aria-label={t('terms.editAria', { term: label })}
                            className={`${BUTTON} border-blue-600 text-blue-700 hover:bg-blue-50`}
                          >
                            {t('terms.edit')}
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
      );
    }


    return (
      <>
        {eligibleTeams.length === 0 ? (
          <div
            id="screen-term-no-team"
            className="rounded border border-amber-200 bg-amber-50 p-2 text-sm text-amber-800 space-y-1"
          >
            <p className="font-medium">{t('terms.noEligibleTeams')}</p>
            <p className="text-xs">{t('terms.noEligibleTeamsHint')}</p>
          </div>
        ) : (
          eligibleTeams.length > 1 && (
            <div className="flex items-center gap-2">
              <label htmlFor="screen-term-team" className="text-xs text-gray-700">
                {t('terms.teamLabel')}
              </label>
              <select
                id="screen-term-team"
                value={teamId ?? ''}
                onChange={(event) => setChosenTeamId(event.target.value)}
                className="text-sm border border-gray-300 rounded px-2 py-1 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                {eligibleTeams.map((team) => (
                  <option key={team.teamId} value={team.teamId}>
                    {team.name}
                  </option>
                ))}
              </select>
            </div>
          )
        )}

        <label className="flex items-center gap-2 text-xs text-gray-700">
          <input
            type="checkbox"
            checked={showRejected}
            onChange={(event) => setShowRejected(event.target.checked)}
            className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
          />
          {t('terms.showRejected')}
        </label>

        {visibleTerms.length === 0 ? (
          <p className="text-sm text-gray-500">
            {generalTerms.length > 0 ? t('terms.emptyExceptGeneral') : t('terms.empty')}
          </p>
        ) : (
          renderList(visibleTerms, t('terms.listAriaLabel'), false)
        )}
        {generalTerms.length > 0 && (
          <details className="border border-gray-200 rounded p-2">
            <summary className="text-sm text-gray-700 cursor-pointer focus:outline-none focus:ring-2 focus:ring-blue-500 rounded">
              {t('terms.generalSummary', { count: generalTerms.length })}
            </summary>
            <div className="mt-2 space-y-2">
              <p className="text-xs text-gray-500">{t('terms.generalHint')}</p>
              {renderList(generalTerms, t('terms.generalListAriaLabel'), true)}
            </div>
          </details>
        )}
        {message && (
          <p className="text-sm text-green-800" role="status">
            {message}
          </p>
        )}
        {actionError && (
          <p className="text-sm text-red-700" role="alert">
            {t('terms.actionFailed', { message: translateError(actionError) })}
          </p>
        )}
      </>
    );
  }

  return (
    <section
      className="border border-gray-200 rounded-lg bg-white p-3 space-y-2"
      aria-label={t('terms.ariaLabel')}
    >
      <h2 className="text-sm font-semibold text-gray-900">{t('terms.title')}</h2>
      <p className="text-xs text-gray-500">{t('terms.description')}</p>
      {renderBody()}
    </section>
  );
}
