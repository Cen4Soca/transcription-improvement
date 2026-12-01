import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../services/screen-text-service.js', () => ({
  startJobAfterScan: vi.fn(),
}));

import { startJobAfterScan } from '../services/screen-text-service.js';
import { handler, type MediaScanCompletedEvent } from './start-screen-text-job.js';

const mockedStart = vi.mocked(startJobAfterScan);

function event(detail: Partial<MediaScanCompletedEvent['detail']>): MediaScanCompletedEvent {
  return {
    version: '0',
    id: 'evt-1',
    'detail-type': 'MediaScanCompleted',
    source: 'transcription-review-app',
    account: '123456789012',
    time: '2026-11-28T00:00:00Z',
    region: 'ap-northeast-1',
    resources: [],
    detail: detail as MediaScanCompletedEvent['detail'],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedStart.mockResolvedValue({ action: 'STARTED', jobId: 'job-1' });
});

describe('start-screen-text-job handler', () => {
  it('starts the job for a CLEAN scan result', async () => {
    await handler(event({ mediaFileId: 'media-1', scanStatus: 'CLEAN' }));
    expect(mockedStart).toHaveBeenCalledWith('media-1');
  });

  it('never starts for an infected file', async () => {
    await handler(event({ mediaFileId: 'media-1', scanStatus: 'INFECTED' }));
    expect(mockedStart).not.toHaveBeenCalled();
  });

  it('ignores a malformed event without throwing (retrying cannot fix it)', async () => {
    await expect(handler(event({ scanStatus: 'CLEAN' }))).resolves.toBeUndefined();
    expect(mockedStart).not.toHaveBeenCalled();
  });

  it('rethrows service errors so EventBridge retries and finally uses the DLQ', async () => {
    mockedStart.mockRejectedValue(new Error('StepFunctions unavailable'));
    await expect(handler(event({ mediaFileId: 'media-1', scanStatus: 'CLEAN' }))).rejects.toThrow('StepFunctions unavailable');
  });
});
