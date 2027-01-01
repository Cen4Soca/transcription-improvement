import { describe, it, expect, vi, beforeEach } from 'vitest';
import { tryAcquireDraftJob, finishDraftJob } from './draft-job-repository.js';

vi.mock('../utils/dynamodb-client.js', () => ({
  docClient: { send: vi.fn() },
  TABLE_NAME: 'TestTable',
}));

import { docClient } from '../utils/dynamodb-client.js';

describe('draft-job-repository', () => {
  beforeEach(() => {
    vi.mocked(docClient.send).mockReset();
  });

  it('acquires with a conditional update on the DRAFTJOB key', async () => {
    vi.mocked(docClient.send).mockResolvedValue({} as never);
    const ok = await tryAcquireDraftJob({ sessionId: 's1', now: new Date('2025-01-01T00:00:00Z'), leaseMs: 1000 });
    expect(ok).toBe(true);
    const input = (vi.mocked(docClient.send).mock.calls[0]?.[0] as { input: Record<string, any> }).input;
    expect(input.Key).toEqual({ PK: 'SESSION#s1', SK: 'DRAFTJOB' });
    expect(input.ConditionExpression).toContain('attribute_not_exists(PK)');
    expect(input.ExpressionAttributeValues[':lease']).toBe('2025-01-01T00:00:01.000Z');
  });

  it('returns false when a live or completed run exists', async () => {
    const err = Object.assign(new Error('x'), { name: 'ConditionalCheckFailedException' });
    vi.mocked(docClient.send).mockRejectedValue(err);
    expect(await tryAcquireDraftJob({ sessionId: 's1', now: new Date(), leaseMs: 1 })).toBe(false);
  });

  it('rethrows other errors', async () => {
    vi.mocked(docClient.send).mockRejectedValue(new Error('boom'));
    await expect(tryAcquireDraftJob({ sessionId: 's1', now: new Date(), leaseMs: 1 })).rejects.toThrow('boom');
  });

  it('records the final status', async () => {
    vi.mocked(docClient.send).mockResolvedValue({} as never);
    await finishDraftJob({ sessionId: 's1', status: 'PARTIAL', generatedCount: 2, failedCount: 1, skippedCount: 0, now: new Date() });
    const input = (vi.mocked(docClient.send).mock.calls[0]?.[0] as { input: Record<string, any> }).input;
    expect(input.ExpressionAttributeValues[':status']).toBe('PARTIAL');
  });
});
