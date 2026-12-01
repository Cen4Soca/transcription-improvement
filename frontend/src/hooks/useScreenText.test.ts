import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { SCREEN_TEXT_POLL_INTERVAL_MS, useScreenText } from './useScreenText';
import type { ScreenTextApi } from '../services/screen-text-api';
import type { ScreenTextView } from '../types/screen-text';

const view = (status: ScreenTextView['status']): ScreenTextView => ({ status, ocrEnabled: true, lines: [] });

function makeApi(initial: ScreenTextView) {
  const getSessionScreenText = vi.fn().mockResolvedValue({ ok: true, value: { data: initial } });
  const startExtraction = vi.fn().mockResolvedValue({ ok: true, value: { data: { jobId: 'j' } } });
  return {
    api: { getSessionScreenText, startExtraction } as unknown as ScreenTextApi,
    getSessionScreenText,
    startExtraction,
  };
}

describe('useScreenText', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('enabled=false のときは取得しない', () => {
    const { api, getSessionScreenText } = makeApi(view('COMPLETED'));
    const { result } = renderHook(() => useScreenText(api, 's1', false));
    expect(result.current.view).toBeNull();
    expect(getSessionScreenText).not.toHaveBeenCalled();
  });

  it('取得した結果を保持する', async () => {
    const { api } = makeApi(view('COMPLETED'));
    const { result } = renderHook(() => useScreenText(api, 's1', true));
    await waitFor(() => expect(result.current.view?.status).toBe('COMPLETED'));
    expect(result.current.isLoading).toBe(false);
  });

  it('取得に失敗するとエラーを保持する', async () => {
    const getSessionScreenText = vi
      .fn()
      .mockResolvedValue({ ok: false, error: { type: 'server', message: 'boom' } });
    const api = { getSessionScreenText } as unknown as ScreenTextApi;
    const { result } = renderHook(() => useScreenText(api, 's1', true));
    await waitFor(() => expect(result.current.error).not.toBeNull());
  });

  it('抽出中は一定間隔で取り直す', async () => {
    vi.useFakeTimers();
    const { api, getSessionScreenText } = makeApi(view('IN_PROGRESS'));
    renderHook(() => useScreenText(api, 's1', true));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(getSessionScreenText).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SCREEN_TEXT_POLL_INTERVAL_MS + 100);
    });
    expect(getSessionScreenText.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('完了後は取り直さない', async () => {
    vi.useFakeTimers();
    const { api, getSessionScreenText } = makeApi(view('COMPLETED'));
    renderHook(() => useScreenText(api, 's1', true));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SCREEN_TEXT_POLL_INTERVAL_MS * 2);
    });
    expect(getSessionScreenText).toHaveBeenCalledTimes(1);
  });

  it('startExtraction は成功で true を返し、取り直す', async () => {
    const { api, getSessionScreenText, startExtraction } = makeApi(view('DISABLED'));
    const { result } = renderHook(() => useScreenText(api, 's1', true));
    await waitFor(() => expect(result.current.view).not.toBeNull());
    let ok = false;
    await act(async () => {
      ok = await result.current.startExtraction('m1');
    });
    expect(ok).toBe(true);
    expect(startExtraction).toHaveBeenCalledWith('m1');
    await waitFor(() => expect(getSessionScreenText).toHaveBeenCalledTimes(2));
  });

  it('startExtraction の失敗は startError に入り false を返す', async () => {
    const { api, startExtraction } = makeApi(view('FAILED'));
    startExtraction.mockResolvedValue({ ok: false, error: { type: 'conflict', message: 'x' } });
    const { result } = renderHook(() => useScreenText(api, 's1', true));
    await waitFor(() => expect(result.current.view).not.toBeNull());
    let ok = true;
    await act(async () => {
      ok = await result.current.startExtraction('m1');
    });
    expect(ok).toBe(false);
    expect(result.current.startError).not.toBeNull();
  });
});
