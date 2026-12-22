import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SegmentRestoreApi } from './segment-restore-api';
import type { ApiClient } from './api-client';

describe('SegmentRestoreApi', () => {
  let api: SegmentRestoreApi;
  let mockClient: { post: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    mockClient = { post: vi.fn() };
    api = new SegmentRestoreApi(mockClient as unknown as ApiClient);
  });

  it('posts to the restore endpoint of the segment and returns the Result unchanged', async () => {
    const result = {
      ok: true as const,
      value: { data: { sessionId: 's1', segmentId: 'seg-1', consensusText: 'えーと' } },
    };
    mockClient.post.mockResolvedValue(result);

    await expect(api.restoreSegment('s1', 'seg-1')).resolves.toBe(result);
    expect(mockClient.post).toHaveBeenCalledWith('/sessions/s1/segments/seg-1/restore', {});
  });

  it('returns API errors (e.g. forbidden) without throwing', async () => {
    const result = {
      ok: false as const,
      error: { code: 'FORBIDDEN', message: 'nope', errorCode: 'SEGMENT_RESTORE_FORBIDDEN' },
    };
    mockClient.post.mockResolvedValue(result);

    await expect(api.restoreSegment('s1', 'seg-1')).resolves.toBe(result);
  });
});
