import { describe, expect, it, vi } from 'vitest';
import { ScreenTextApi } from './screen-text-api';
import type { ApiClient } from './api-client';

function makeClient() {
  const get = vi.fn().mockResolvedValue({ ok: true, value: { data: { ocrEnabled: true, lines: [] } } });
  const post = vi.fn().mockResolvedValue({ ok: true, value: { data: { jobId: 'j1' } } });
  return { client: { get, post } as unknown as ApiClient, get, post };
}

describe('ScreenTextApi', () => {
  it('getSessionScreenText は sessionId をエンコードして GET する', async () => {
    const { client, get } = makeClient();
    await new ScreenTextApi(client).getSessionScreenText('s/1');
    expect(get).toHaveBeenCalledWith('/sessions/s%2F1/screen-text');
  });

  it('startExtraction は mediaFileId をエンコードして POST する', async () => {
    const { client, post } = makeClient();
    const result = await new ScreenTextApi(client).startExtraction('m 1');
    expect(post).toHaveBeenCalledWith('/media-files/m%201/screen-text/extract', {});
    expect(result.ok).toBe(true);
  });
});
