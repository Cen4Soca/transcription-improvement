import { describe, it, expect, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useFillerDetection, MAX_FILLER_DETECTION_ATTEMPTS } from './useFillerDetection';
import type { FillerDetectionApi, FillerDetectionData } from '../services/filler-detection-api';

const ok = (data: FillerDetectionData) => ({ ok: true as const, value: { data } });
const data = (over: Partial<FillerDetectionData>): FillerDetectionData => ({
  candidates: [],
  complete: true,
  totalChunks: 1,
  resolvedChunks: 1,
  ...over,
});

function makeApi(...responses: unknown[]) {
  const detectFillers = vi.fn();
  responses.forEach((r) => detectFillers.mockResolvedValueOnce(r));
  return { api: { detectFillers } as unknown as FillerDetectionApi, detectFillers };
}

describe('useFillerDetection', () => {
  it('stays idle until started', () => {
    const { api, detectFillers } = makeApi();
    const { result } = renderHook(() => useFillerDetection(api, 's1'));

    expect(result.current.status).toBe('idle');
    expect(detectFillers).not.toHaveBeenCalled();
  });

  it('finishes after one call when the server reports complete', async () => {
    const { api, detectFillers } = makeApi(ok(data({ candidates: ['a', 'b'] })));
    const { result } = renderHook(() => useFillerDetection(api, 's1'));

    act(() => result.current.start());

    await waitFor(() => expect(result.current.status).toBe('done'));
    expect(result.current.candidates).toEqual(['a', 'b']);
    expect(result.current.incomplete).toBe(false);
    expect(detectFillers).toHaveBeenCalledTimes(1);
    expect(detectFillers).toHaveBeenCalledWith('s1');
  });

  it('calls again while the result is incomplete and keeps the latest candidates', async () => {
    const { api, detectFillers } = makeApi(
      ok(data({ candidates: ['a'], complete: false, totalChunks: 3, resolvedChunks: 1 })),
      ok(data({ candidates: ['a', 'b'], complete: false, totalChunks: 3, resolvedChunks: 2 })),
      ok(data({ candidates: ['a', 'b', 'c'], complete: true, totalChunks: 3, resolvedChunks: 3 }))
    );
    const { result } = renderHook(() => useFillerDetection(api, 's1'));

    act(() => result.current.start());

    await waitFor(() => expect(result.current.status).toBe('done'));
    expect(detectFillers).toHaveBeenCalledTimes(3);
    expect(result.current.candidates).toEqual(['a', 'b', 'c']);
    expect(result.current.progress).toEqual({ resolved: 3, total: 3 });
    expect(result.current.incomplete).toBe(false);
  });

  it('stops as incomplete when a call makes no progress', async () => {
    const { api, detectFillers } = makeApi(
      ok(data({ candidates: ['a'], complete: false, totalChunks: 4, resolvedChunks: 2 })),
      ok(data({ candidates: ['a'], complete: false, totalChunks: 4, resolvedChunks: 2 }))
    );
    const { result } = renderHook(() => useFillerDetection(api, 's1'));

    act(() => result.current.start());

    await waitFor(() => expect(result.current.status).toBe('done'));
    expect(detectFillers).toHaveBeenCalledTimes(2);
    expect(result.current.incomplete).toBe(true);
    expect(result.current.candidates).toEqual(['a']);
  });

  it('stops at the attempt cap even while progress continues', async () => {
    const detectFillers = vi.fn();
    for (let i = 1; i <= MAX_FILLER_DETECTION_ATTEMPTS + 2; i++) {
      detectFillers.mockResolvedValueOnce(
        ok(data({ complete: false, totalChunks: 100, resolvedChunks: i }))
      );
    }
    const api = { detectFillers } as unknown as FillerDetectionApi;
    const { result } = renderHook(() => useFillerDetection(api, 's1'));

    act(() => result.current.start());

    await waitFor(() => expect(result.current.status).toBe('done'));
    expect(detectFillers).toHaveBeenCalledTimes(MAX_FILLER_DETECTION_ATTEMPTS);
    expect(result.current.incomplete).toBe(true);
  });

  it('reports an API error and keeps the candidates found before it', async () => {
    const { api } = makeApi(
      ok(data({ candidates: ['a'], complete: false, totalChunks: 2, resolvedChunks: 1 })),
      { ok: false, error: { code: 'INTERNAL_ERROR', message: 'x', errorCode: 'FILLER_DETECTION_FAILED' } }
    );
    const { result } = renderHook(() => useFillerDetection(api, 's1'));

    act(() => result.current.start());

    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.error?.errorCode).toBe('FILLER_DETECTION_FAILED');
    expect(result.current.candidates).toEqual(['a']);
  });

  it('turns a thrown exception into a translatable error', async () => {
    const detectFillers = vi.fn().mockRejectedValue(new Error('network'));
    const api = { detectFillers } as unknown as FillerDetectionApi;
    const { result } = renderHook(() => useFillerDetection(api, 's1'));

    act(() => result.current.start());

    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.error?.errorCode).toBe('FILLER_DETECTION_FAILED');
  });

  it('ignores start while a run is in progress', async () => {
    let release: (value: unknown) => void = () => undefined;
    const detectFillers = vi.fn().mockReturnValue(new Promise((resolve) => (release = resolve)));
    const api = { detectFillers } as unknown as FillerDetectionApi;
    const { result } = renderHook(() => useFillerDetection(api, 's1'));

    act(() => result.current.start());
    act(() => result.current.start());
    expect(detectFillers).toHaveBeenCalledTimes(1);

    release(ok(data({})));
    await waitFor(() => expect(result.current.status).toBe('done'));
  });

  it('reset clears the result and drops the response of an in-flight run', async () => {
    let release: (value: unknown) => void = () => undefined;
    const detectFillers = vi.fn().mockReturnValue(new Promise((resolve) => (release = resolve)));
    const api = { detectFillers } as unknown as FillerDetectionApi;
    const { result } = renderHook(() => useFillerDetection(api, 's1'));

    act(() => result.current.start());
    act(() => result.current.reset());
    expect(result.current.status).toBe('idle');

    await act(async () => {
      release(ok(data({ candidates: ['late'] })));
    });

    expect(result.current.status).toBe('idle');
    expect(result.current.candidates).toEqual([]);
  });

  it('can run again after a reset', async () => {
    const { api, detectFillers } = makeApi(ok(data({ candidates: ['a'] })), ok(data({ candidates: ['b'] })));
    const { result } = renderHook(() => useFillerDetection(api, 's1'));

    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('done'));
    act(() => result.current.reset());
    act(() => result.current.start());

    await waitFor(() => expect(result.current.candidates).toEqual(['b']));
    expect(detectFillers).toHaveBeenCalledTimes(2);
  });

  it('does nothing without an api or a session id', () => {
    const { result } = renderHook(() => useFillerDetection(undefined, 's1'));
    act(() => result.current.start());
    expect(result.current.status).toBe('idle');

    const { api } = makeApi();
    const { result: noSession } = renderHook(() => useFillerDetection(api, undefined));
    act(() => noSession.current.start());
    expect(noSession.current.status).toBe('idle');
  });
});
