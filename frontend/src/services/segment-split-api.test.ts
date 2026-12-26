import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SegmentSplitApi } from './segment-split-api';
import type { ApiClient } from './api-client';

describe('SegmentSplitApi', () => {
  let api: SegmentSplitApi;
  let mockClient: { post: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    mockClient = { post: vi.fn() };
    api = new SegmentSplitApi(mockClient as unknown as ApiClient);
  });

  it('posts the split request to the segment split endpoint and returns the Result unchanged', async () => {
    const result = { ok: true as const, value: { data: { sessionId: 's1', originalSegmentId: 'seg-1', segments: [] } } };
    mockClient.post.mockResolvedValue(result);
    const request = { splitIndex: 5, splitTime: 12.5, secondSpeakerLabel: 'spk_1' };
    await expect(api.splitSegment('s1', 'seg-1', request)).resolves.toBe(result);
    expect(mockClient.post).toHaveBeenCalledWith('/sessions/s1/segments/seg-1/split', request);
  });

  it('posts to the unsplit endpoint of either half', async () => {
    const result = { ok: true as const, value: { data: { sessionId: 's1', removedSegmentIds: ['a', 'b'], segment: {} } } };
    mockClient.post.mockResolvedValue(result);
    await expect(api.unsplitSegment('s1', 'a')).resolves.toBe(result);
    expect(mockClient.post).toHaveBeenCalledWith('/sessions/s1/segments/a/unsplit', {});
  });
});
