import { describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useScreenTerms } from './useScreenTerms';
import type { GlossaryApi } from '../services/glossary-api';
import type { ScreenTermListData } from '../types/glossary';

const list: ScreenTermListData = {
  eligibleTeams: [{ teamId: 'a', name: 'A' }],
  terms: [
    {
      termKey: 'k1',
      term: 'ゼロトラスト',
      status: 'CANDIDATE',
      priority: 'HIGH',
      lineCount: 2,
      intervals: [],
      approvedTeamIds: [],
    },
  ],
};

function makeApi() {
  return {
    listScreenTerms: vi.fn().mockResolvedValue({ ok: true, value: { data: list } }),
    actOnScreenTerm: vi.fn().mockResolvedValue({
      ok: true,
      value: { data: { term: list.terms[0], glossaryTermCreated: true } },
    }),
  };
}

describe('useScreenTerms', () => {
  it('無効のときは取得しない', () => {
    const api = makeApi();
    const { result } = renderHook(() => useScreenTerms(api as unknown as GlossaryApi, 's1', false));
    expect(result.current.data).toBeNull();
    expect(result.current.isLoading).toBe(false);
    expect(api.listScreenTerms).not.toHaveBeenCalled();
  });

  it('有効になると取得する', async () => {
    const api = makeApi();
    const { result } = renderHook(() => useScreenTerms(api as unknown as GlossaryApi, 's1', true));
    expect(result.current.isLoading).toBe(true);
    await waitFor(() => expect(result.current.data).toEqual(list));
    expect(result.current.isLoading).toBe(false);
  });

  it('取得に失敗するとエラーを返す', async () => {
    const api = makeApi();
    api.listScreenTerms.mockResolvedValue({ ok: false, error: { code: 'FORBIDDEN', message: 'no' } });
    const { result } = renderHook(() => useScreenTerms(api as unknown as GlossaryApi, 's1', true));
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.data).toBeNull();
  });

  it('承認すると結果を返し、一覧を取り直す（取り直し中も前の一覧を出し続ける）', async () => {
    const api = makeApi();
    const { result } = renderHook(() => useScreenTerms(api as unknown as GlossaryApi, 's1', true));
    await waitFor(() => expect(result.current.data).toEqual(list));
    let outcome = null as Awaited<ReturnType<typeof result.current.act>>;
    await act(async () => {
      outcome = await result.current.act('k1', { action: 'approve', teamId: 'a' });
    });
    expect(outcome?.glossaryTermCreated).toBe(true);
    expect(api.actOnScreenTerm).toHaveBeenCalledWith('s1', 'k1', { action: 'approve', teamId: 'a' });
    expect(result.current.data).toEqual(list);
    await waitFor(() => expect(api.listScreenTerms).toHaveBeenCalledTimes(2));
  });

  it('失敗したら null を返し、actionError に入れる', async () => {
    const api = makeApi();
    api.actOnScreenTerm.mockResolvedValue({
      ok: false,
      error: { code: 'FORBIDDEN', message: 'x', errorCode: 'SCREEN_TERM_TEAM_NOT_ELIGIBLE' },
    });
    const { result } = renderHook(() => useScreenTerms(api as unknown as GlossaryApi, 's1', true));
    await waitFor(() => expect(result.current.data).not.toBeNull());
    let outcome = {} as Awaited<ReturnType<typeof result.current.act>>;
    await act(async () => {
      outcome = await result.current.act('k1', { action: 'approve', teamId: 'zzz' });
    });
    expect(outcome).toBeNull();
    expect(result.current.actionError?.errorCode).toBe('SCREEN_TERM_TEAM_NOT_ELIGIBLE');
    expect(api.listScreenTerms).toHaveBeenCalledTimes(1);
  });
});
