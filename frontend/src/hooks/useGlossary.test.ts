import { describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useGlossary } from './useGlossary';
import type { GlossaryApi } from '../services/glossary-api';
import type { GlossaryTerm } from '../types/glossary';

const term = (teamId: string, name: string): GlossaryTerm => ({
  teamId,
  termKey: `${teamId}-${name}`,
  term: name,
  source: 'MANUAL',
  approvedBy: 'u',
  createdAt: '',
  updatedAt: '',
});

function makeApi() {
  const teams = [
    { teamId: 'a', name: 'A', createdBy: '', createdAt: '' },
    { teamId: 'b', name: 'B', createdBy: '', createdAt: '' },
  ];
  const api = {
    getMyTeams: vi.fn().mockResolvedValue({ ok: true, value: { data: teams } }),
    listGlossary: vi.fn(async (teamId: string) => ({
      ok: true,
      value: { data: { teams: [], terms: [term(teamId, `用語${teamId}`)] } },
    })),
    createTerm: vi.fn().mockResolvedValue({ ok: true, value: { data: {} } }),
    updateTerm: vi.fn().mockResolvedValue({ ok: true, value: { data: {} } }),
    deleteTerm: vi.fn().mockResolvedValue({ ok: true, value: { data: { deleted: true } } }),
    importCsv: vi.fn().mockResolvedValue({
      ok: true,
      value: { data: { created: 1, duplicates: 0, failed: 0, rows: [{ rowNumber: 2, status: 'CREATED' }] } },
    }),
    exportCsv: vi.fn().mockResolvedValue({ ok: true, value: { data: { filename: 'g.csv', csv: 'term' } } }),
  };
  return api;
}

describe('useGlossary', () => {
  it('最初のチームを選び、そのチームの用語を取得する', async () => {
    const api = makeApi();
    const { result } = renderHook(() => useGlossary(api as unknown as GlossaryApi));
    expect(result.current.isLoadingTeams).toBe(true);
    await waitFor(() => expect(result.current.terms).toHaveLength(1));
    expect(result.current.teamId).toBe('a');
    expect(result.current.terms[0].term).toBe('用語a');
    expect(api.listGlossary).toHaveBeenCalledWith('a');
  });

  it('チームを切り替えると、そのチームの用語を取り直し、取得中は前のチームの用語を見せない', async () => {
    const api = makeApi();
    const { result } = renderHook(() => useGlossary(api as unknown as GlossaryApi));
    await waitFor(() => expect(result.current.terms).toHaveLength(1));
    act(() => result.current.selectTeam('b'));
    expect(result.current.isLoading).toBe(true);
    expect(result.current.terms).toEqual([]);
    await waitFor(() => expect(result.current.terms[0]?.term).toBe('用語b'));
  });

  it('所属チームがなければ何も取得しない', async () => {
    const api = makeApi();
    api.getMyTeams.mockResolvedValue({ ok: true, value: { data: [] } });
    const { result } = renderHook(() => useGlossary(api as unknown as GlossaryApi));
    await waitFor(() => expect(result.current.isLoadingTeams).toBe(false));
    expect(result.current.teamId).toBeNull();
    expect(api.listGlossary).not.toHaveBeenCalled();
  });

  it('チームの取得に失敗するとエラーを返す', async () => {
    const api = makeApi();
    api.getMyTeams.mockResolvedValue({ ok: false, error: { code: 'X', message: 'boom' } });
    const { result } = renderHook(() => useGlossary(api as unknown as GlossaryApi));
    await waitFor(() => expect(result.current.error).not.toBeNull());
  });

  it('追加に成功すると用語集を取り直す', async () => {
    const api = makeApi();
    const { result } = renderHook(() => useGlossary(api as unknown as GlossaryApi));
    await waitFor(() => expect(result.current.terms).toHaveLength(1));
    let ok = false;
    await act(async () => {
      ok = await result.current.createTerm({ term: '新用語' });
    });
    expect(ok).toBe(true);
    expect(api.createTerm).toHaveBeenCalledWith('a', { term: '新用語' });
    await waitFor(() => expect(api.listGlossary).toHaveBeenCalledTimes(2));
  });

  it('失敗したときは actionError に入り、取り直さない', async () => {
    const api = makeApi();
    api.createTerm.mockResolvedValue({ ok: false, error: { code: 'CONFLICT', message: 'dup', errorCode: 'GLOSSARY_TERM_DUPLICATE' } });
    const { result } = renderHook(() => useGlossary(api as unknown as GlossaryApi));
    await waitFor(() => expect(result.current.terms).toHaveLength(1));
    let ok = true;
    await act(async () => {
      ok = await result.current.createTerm({ term: '新用語' });
    });
    expect(ok).toBe(false);
    expect(result.current.actionError?.errorCode).toBe('GLOSSARY_TERM_DUPLICATE');
    expect(api.listGlossary).toHaveBeenCalledTimes(1);
    act(() => result.current.clearActionError());
    expect(result.current.actionError).toBeNull();
  });

  it('編集・削除・取り込みを現在のチームに対して行う', async () => {
    const api = makeApi();
    const { result } = renderHook(() => useGlossary(api as unknown as GlossaryApi));
    await waitFor(() => expect(result.current.terms).toHaveLength(1));
    await act(async () => {
      await result.current.updateTerm('k1', { term: '改' });
      await result.current.deleteTerm('k2');
    });
    let imported = null as Awaited<ReturnType<typeof result.current.importCsv>>;
    await act(async () => {
      imported = await result.current.importCsv('term\r\nx');
    });
    expect(api.updateTerm).toHaveBeenCalledWith('a', 'k1', { term: '改' });
    expect(api.deleteTerm).toHaveBeenCalledWith('a', 'k2');
    expect(api.importCsv).toHaveBeenCalledWith('a', 'term\r\nx');
    expect(imported?.created).toBe(1);
  });

  it('書き出しは CSV を返し、用語集を取り直さない', async () => {
    const api = makeApi();
    const { result } = renderHook(() => useGlossary(api as unknown as GlossaryApi));
    await waitFor(() => expect(result.current.terms).toHaveLength(1));
    let exported = null as Awaited<ReturnType<typeof result.current.exportCsv>>;
    await act(async () => {
      exported = await result.current.exportCsv();
    });
    expect(exported).toEqual({ filename: 'g.csv', csv: 'term' });
    expect(api.listGlossary).toHaveBeenCalledTimes(1);
  });
});
