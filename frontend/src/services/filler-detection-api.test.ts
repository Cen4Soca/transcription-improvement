import { describe, it, expect, vi, beforeEach } from 'vitest';
import { FillerDetectionApi } from './filler-detection-api';
import type { ApiClient } from './api-client';

describe('FillerDetectionApi', () => {
  let api: FillerDetectionApi;
  let mockClient: { post: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    mockClient = { post: vi.fn() };
    api = new FillerDetectionApi(mockClient as unknown as ApiClient);
  });

  it('posts to the session filler-detection endpoint and returns the Result unchanged', async () => {
    const result = {
      ok: true as const,
      value: {
        data: { candidates: ['seg-1'], complete: true, totalChunks: 1, resolvedChunks: 1 },
      },
    };
    mockClient.post.mockResolvedValue(result);

    await expect(api.detectFillers('s1')).resolves.toBe(result);
    expect(mockClient.post).toHaveBeenCalledWith('/sessions/s1/filler-detection', {});
  });

  it('returns API errors without throwing', async () => {
    const result = {
      ok: false as const,
      error: { code: 'INTERNAL_ERROR', message: 'x', errorCode: 'FILLER_DETECTION_FAILED' },
    };
    mockClient.post.mockResolvedValue(result);

    await expect(api.detectFillers('s1')).resolves.toBe(result);
  });
});
