import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useGlossary } from '../hooks/useGlossary';
import type { GlossaryApi } from '../services/glossary-api';
import type { GlossaryImportResult, GlossaryTerm, GlossaryTermInput } from '../types/glossary';
import type { UserRole } from '../types/user';
import { downloadTextFile } from '../utils/downloadTextFile';
import { translateError } from '../utils/translateError';

export interface GlossaryPageProps {
  glossaryApi: GlossaryApi;
  userRole?: UserRole;
}

const EMPTY_FORM: GlossaryTermInput = { term: '', reading: '', category: '', note: '' };

const INPUT =
  'text-sm border border-gray-300 rounded px-2 py-1 focus:outline-none focus:ring-2 focus:ring-blue-500';
const BUTTON =
  'text-sm px-3 py-1 rounded border focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50 disabled:cursor-not-allowed';

/**
 * GlossaryPage - チームの用語集
 *
 * - 全ロールが、所属チームの用語集を読める（Admin は全チームから選ぶ）。
 * - 追加・編集・削除、CSV の取り込みと書き出しは、TeamLeader 以上のみ。
 * - CSV の取り込みは、行ごとの結果（登録・重複・失敗と理由）を表示する。
 */
export function GlossaryPage({ glossaryApi, userRole }: GlossaryPageProps) {
  const { t } = useTranslation(['glossary', 'errors']);
  const glossary = useGlossary(glossaryApi);
  const canManage = userRole === 'ADMIN' || userRole === 'TEAM_LEADER';

  // 追加・編集のフォーム（editingKey が null なら追加）
  const [formOpen, setFormOpen] = useState(false);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [form, setForm] = useState<GlossaryTermInput>(EMPTY_FORM);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);

  // CSV
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [importFileName, setImportFileName] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<GlossaryImportResult | null>(null);
  const [importProblemsOnly, setImportProblemsOnly] = useState(false);
  const [readError, setReadError] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [isExporting, setIsExporting] = useState(false);

  function openAdd() {
    setEditingKey(null);
    setForm(EMPTY_FORM);
    setFormOpen(true);
    glossary.clearActionError();
  }

  function openEdit(term: GlossaryTerm) {
    setEditingKey(term.termKey);
    setForm({ term: term.term, reading: term.reading ?? '', category: term.category ?? '', note: term.note ?? '' });
    setFormOpen(true);
    glossary.clearActionError();
  }

  async function submitForm(event: React.FormEvent) {
    event.preventDefault();
    const ok = editingKey ? await glossary.updateTerm(editingKey, form) : await glossary.createTerm(form);
    if (ok) setFormOpen(false);
  }

  async function confirmDelete(termKey: string) {
    const ok = await glossary.deleteTerm(termKey);
    if (ok) setDeletingKey(null);
  }

  async function runImport() {
    const file = fileInputRef.current?.files?.[0];
    if (!file) return;
    setReadError(false);
    setImportResult(null);
    setIsImporting(true);
    let text: string;
    try {
      text = await file.text();
    } catch {
      setReadError(true);
      setIsImporting(false);
      return;
    }
    const result = await glossary.importCsv(text);
    setIsImporting(false);
    if (result) {
      setImportResult(result);
      // Clear the chosen file so the same import is not run twice by accident.
      // On failure the selection is kept so the user can retry.
      if (fileInputRef.current) fileInputRef.current.value = '';
      setImportFileName(null);
    }
  }

  async function runExport() {
    setIsExporting(true);
    const result = await glossary.exportCsv();
    setIsExporting(false);
    if (result) downloadTextFile(result.filename, result.csv);
  }

  const teamName = glossary.teams.find((team) => team.teamId === glossary.teamId)?.name;
  // 「登録・更新されなかった行」だけに絞る（変更なし、重複、失敗）
  const importRows = (importResult?.rows ?? []).filter(
    (row) => !importProblemsOnly || (row.status !== 'CREATED' && row.status !== 'UPDATED')
  );

  function reasonLabel(reason: string | undefined): string {
    if (!reason) return '';
    return t(`import.reasons.${reason}`, { defaultValue: t('import.reasonUnknown') });
  }

  return (
    <main className="max-w-5xl mx-auto px-4 py-6 space-y-6" aria-label={t('page.title')}>
      <header className="space-y-1">
        <h1 className="text-xl font-semibold text-gray-900">{t('page.title')}</h1>
        <p className="text-sm text-gray-600">{t('page.description')}</p>
      </header>

      {glossary.isLoadingTeams && (
        <p className="text-sm text-gray-500" role="status">
          {t('page.loading')}
        </p>
      )}

      {!glossary.isLoadingTeams && glossary.teams.length === 0 && !glossary.error && (
        <p className="text-sm text-gray-600">{t('page.noTeams')}</p>
      )}

      {glossary.error && (
        <p className="text-sm text-red-700" role="alert">
          {t('page.loadFailed', { message: translateError(glossary.error) })}
        </p>
      )}

      {glossary.teamId && (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <label htmlFor="glossary-team" className="text-sm text-gray-700">
              {t('page.teamLabel')}
            </label>
            <select
              id="glossary-team"
              value={glossary.teamId}
              onChange={(event) => {
                glossary.selectTeam(event.target.value);
                setFormOpen(false);
                setImportResult(null);
              }}
              className={INPUT}
            >
              {glossary.teams.map((team) => (
                <option key={team.teamId} value={team.teamId}>
                  {team.name}
                </option>
              ))}
            </select>
            {!glossary.isLoading && <span className="text-sm text-gray-500">{t('page.count', { count: glossary.terms.length })}</span>}
            {canManage && (
              <div className="ml-auto flex gap-2">
                <button type="button" onClick={openAdd} className={`${BUTTON} border-blue-600 text-blue-700 hover:bg-blue-50`}>
                  {t('form.add')}
                </button>
                <button
                  type="button"
                  onClick={runExport}
                  disabled={isExporting}
                  className={`${BUTTON} border-gray-400 text-gray-700 hover:bg-gray-50`}
                >
                  {isExporting ? t('export.running') : t('export.button')}
                </button>
              </div>
            )}
          </div>

          {!canManage && <p className="text-xs text-gray-500">{t('page.readOnly')}</p>}

          {glossary.actionError && (
            <p className="text-sm text-red-700" role="alert">
              {t('page.actionFailed', { message: translateError(glossary.actionError) })}
            </p>
          )}

          {canManage && formOpen && (
            <form
              onSubmit={submitForm}
              className="border border-gray-200 rounded-lg bg-white p-4 grid gap-3 sm:grid-cols-2"
              aria-label={editingKey ? t('form.editTitle') : t('form.addTitle')}
            >
              <h2 className="sm:col-span-2 text-sm font-semibold text-gray-900">
                {editingKey ? t('form.editTitle') : t('form.addTitle')}
              </h2>
              <label className="text-sm text-gray-700 flex flex-col gap-1 sm:col-span-2">
                {t('form.term')}
                <input
                  type="text"
                  required
                  value={form.term}
                  onChange={(event) => setForm({ ...form, term: event.target.value })}
                  className={INPUT}
                />
              </label>
              <label className="text-sm text-gray-700 flex flex-col gap-1">
                {t('form.reading')}
                <input
                  type="text"
                  value={form.reading ?? ''}
                  onChange={(event) => setForm({ ...form, reading: event.target.value })}
                  className={INPUT}
                />
              </label>
              <label className="text-sm text-gray-700 flex flex-col gap-1">
                {t('form.category')}
                <input
                  type="text"
                  value={form.category ?? ''}
                  onChange={(event) => setForm({ ...form, category: event.target.value })}
                  className={INPUT}
                />
              </label>
              <label className="text-sm text-gray-700 flex flex-col gap-1 sm:col-span-2">
                {t('form.note')}
                <textarea
                  rows={2}
                  value={form.note ?? ''}
                  onChange={(event) => setForm({ ...form, note: event.target.value })}
                  className={INPUT}
                />
              </label>
              <div className="sm:col-span-2 flex gap-2">
                <button
                  type="submit"
                  disabled={glossary.isSaving}
                  className={`${BUTTON} border-blue-600 bg-blue-600 text-white hover:bg-blue-700`}
                >
                  {glossary.isSaving ? t('form.saving') : t('form.save')}
                </button>
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  className={`${BUTTON} border-gray-300 text-gray-700 hover:bg-gray-50`}
                >
                  {t('form.cancel')}
                </button>
              </div>
            </form>
          )}

          {glossary.isLoading ? (
            <p className="text-sm text-gray-500" role="status">
              {t('page.loading')}
            </p>
          ) : glossary.terms.length === 0 ? (
            !glossary.error && <p className="text-sm text-gray-500">{t('page.empty')}</p>
          ) : (
            <div className="overflow-x-auto border border-gray-200 rounded-lg bg-white">
              <table className="min-w-full text-sm" aria-label={t('page.listAriaLabel')}>
                <caption className="sr-only">{teamName}</caption>
                <thead className="bg-gray-50 text-left text-xs text-gray-600">
                  <tr>
                    <th scope="col" className="px-3 py-2">{t('columns.term')}</th>
                    <th scope="col" className="px-3 py-2">{t('columns.reading')}</th>
                    <th scope="col" className="px-3 py-2">{t('columns.category')}</th>
                    <th scope="col" className="px-3 py-2">{t('columns.note')}</th>
                    <th scope="col" className="px-3 py-2">{t('columns.source')}</th>
                    {canManage && (
                      <th scope="col" className="px-3 py-2">
                        {t('columns.actions')}
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {glossary.terms.map((term) => (
                    <tr key={term.termKey}>
                      <th scope="row" className="px-3 py-2 font-medium text-gray-900 text-left">{term.term}</th>
                      <td className="px-3 py-2 text-gray-700">{term.reading}</td>
                      <td className="px-3 py-2 text-gray-700">{term.category}</td>
                      <td className="px-3 py-2 text-gray-700 break-words max-w-xs">{term.note}</td>
                      <td className="px-3 py-2 text-gray-700">{t(`source.${term.source}`)}</td>
                      {canManage && (
                        <td className="px-3 py-2">
                          {deletingKey === term.termKey ? (
                            <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('actions.deleteConfirm', { term: term.term })}>
                              <span className="text-xs text-red-700">{t('actions.deleteConfirm', { term: term.term })}</span>
                              <button
                                type="button"
                                onClick={() => confirmDelete(term.termKey)}
                                disabled={glossary.isSaving}
                                className={`${BUTTON} border-red-600 text-red-700 hover:bg-red-50`}
                              >
                                {t('actions.confirmDelete')}
                              </button>
                              <button
                                type="button"
                                onClick={() => setDeletingKey(null)}
                                className={`${BUTTON} border-gray-300 text-gray-700 hover:bg-gray-50`}
                              >
                                {t('form.cancel')}
                              </button>
                            </div>
                          ) : (
                            <div className="flex gap-2">
                              <button
                                type="button"
                                onClick={() => openEdit(term)}
                                aria-label={t('actions.editAria', { term: term.term })}
                                className={`${BUTTON} border-blue-600 text-blue-700 hover:bg-blue-50`}
                              >
                                {t('actions.edit')}
                              </button>
                              <button
                                type="button"
                                onClick={() => setDeletingKey(term.termKey)}
                                aria-label={t('actions.deleteAria', { term: term.term })}
                                className={`${BUTTON} border-red-600 text-red-700 hover:bg-red-50`}
                              >
                                {t('actions.delete')}
                              </button>
                            </div>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {canManage && (
            <section className="border border-gray-200 rounded-lg bg-white p-4 space-y-3" aria-labelledby="glossary-import-title">
              <h2 id="glossary-import-title" className="text-sm font-semibold text-gray-900">
                {t('import.title')}
              </h2>
              <p className="text-xs text-gray-600">{t('import.description')}</p>
              <div className="flex flex-wrap items-center gap-3">
                <input
                  id="glossary-csv-file"
                  ref={fileInputRef}
                  type="file"
                  accept=".csv,text/csv"
                  onChange={(event) => {
                    setImportFileName(event.target.files?.[0]?.name ?? null);
                    setImportResult(null);
                    setReadError(false);
                  }}
                  className="peer sr-only"
                />
                <label
                  htmlFor="glossary-csv-file"
                  className={`${BUTTON} cursor-pointer border-blue-600 text-blue-700 hover:bg-blue-50 peer-focus-visible:ring-2 peer-focus-visible:ring-blue-500`}
                >
                  {t('import.chooseFile')}
                </label>
                <span className="text-sm text-gray-700 break-all">{importFileName ?? t('import.noFile')}</span>
                <button
                  type="button"
                  onClick={runImport}
                  disabled={!importFileName || isImporting}
                  className={`${BUTTON} border-blue-600 text-blue-700 hover:bg-blue-50`}
                >
                  {isImporting ? t('import.running') : t('import.run')}
                </button>
              </div>

              {readError && (
                <p className="text-sm text-red-700" role="alert">
                  {t('import.readFailed')}
                </p>
              )}

              {importResult && (
                <div className="space-y-2">
                  <p className="text-sm text-gray-900" role="status">
                    {t('import.summary', {
                      created: importResult.created,
                      updated: importResult.updated,
                      unchanged: importResult.unchanged,
                      duplicates: importResult.duplicates,
                      failed: importResult.failed,
                    })}
                  </p>
                  <label className="flex items-center gap-2 text-xs text-gray-700">
                    <input
                      type="checkbox"
                      checked={importProblemsOnly}
                      onChange={(event) => setImportProblemsOnly(event.target.checked)}
                      className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                    />
                    {t('import.showOnlyProblems')}
                  </label>
                  <div className="overflow-x-auto">
                    <table className="min-w-full text-xs" aria-label={t('import.resultsAriaLabel')}>
                      <caption className="sr-only">{t('import.resultTitle')}</caption>
                      <thead className="bg-gray-50 text-left text-gray-600">
                        <tr>
                          <th scope="col" className="px-2 py-1">{t('import.row')}</th>
                          <th scope="col" className="px-2 py-1">{t('import.term')}</th>
                          <th scope="col" className="px-2 py-1">{t('import.status')}</th>
                          <th scope="col" className="px-2 py-1">{t('import.reason')}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {importRows.map((row) => (
                          <tr key={row.rowNumber}>
                            <th scope="row" className="px-2 py-1 text-left font-normal">{row.rowNumber}</th>
                            <td className="px-2 py-1 break-all">{row.term || t('import.termEmpty')}</td>
                            <td className="px-2 py-1">{t(`import.status_${row.status}`)}</td>
                            <td className="px-2 py-1">{reasonLabel(row.reason)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </section>
          )}
        </>
      )}
    </main>
  );
}
