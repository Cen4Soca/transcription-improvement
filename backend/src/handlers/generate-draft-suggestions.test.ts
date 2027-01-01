import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SQSEvent } from 'aws-lambda';

vi.mock('../services/draft-suggestion-service.js', () => ({
  generateDraftSuggestions: vi.fn(),
}));

import { generateDraftSuggestions } from '../services/draft-suggestion-service.js';
import { handler } from './generate-draft-suggestions.js';

const mockedGenerate = vi.mocked(generateDraftSuggestions);

function sqsEvent(body: string): SQSEvent {
  return { Records: [{ messageId: 'm1', body }] } as unknown as SQSEvent;
}

const validBody = JSON.stringify({ sessionId: 's1', startedBy: 'u1' });
const done = { generated: 1, failed: 0, skipped: 0, discarded: 0 };

describe('generate-draft-suggestions handler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.DRAFT_SUGGESTIONS_ENABLED = 'true';
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  it('generates drafts for a valid message', async () => {
    mockedGenerate.mockResolvedValue({ status: 'COMPLETED', ...done });
    await handler(sqsEvent(validBody));
    expect(mockedGenerate).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 's1', startedBy: 'u1' })
    );
  });

  it('passes a deadline derived from the remaining Lambda time', async () => {
    mockedGenerate.mockResolvedValue({ status: 'COMPLETED', ...done });
    const before = Date.now();
    await handler(sqsEvent(validBody), { getRemainingTimeInMillis: () => 900_000 } as never);
    const { deadline } = mockedGenerate.mock.calls[0]![0];
    expect(deadline).toBeGreaterThanOrEqual(before + 900_000 - 60_000);
  });

  it('succeeds for SKIPPED (another live run or already completed)', async () => {
    mockedGenerate.mockResolvedValue({ status: 'SKIPPED', ...done, generated: 0 });
    await expect(handler(sqsEvent(validBody))).resolves.toBeUndefined();
  });

  it.each(['PARTIAL', 'FAILED'] as const)('throws on %s so SQS redelivers', async (status) => {
    mockedGenerate.mockResolvedValue({ status, ...done, failed: 2 });
    await expect(handler(sqsEvent(validBody))).rejects.toThrow('Draft generation did not complete.');
  });

  it('rethrows unexpected errors so SQS redelivers', async () => {
    mockedGenerate.mockRejectedValue(new Error('boom'));
    await expect(handler(sqsEvent(validBody))).rejects.toThrow('boom');
  });

  it.each(['not json', '{}', JSON.stringify({ sessionId: 's1' }), '[]'])(
    'drops the invalid message %s without calling the service',
    async (body) => {
      await expect(handler(sqsEvent(body))).resolves.toBeUndefined();
      expect(mockedGenerate).not.toHaveBeenCalled();
    }
  );

  it('does nothing when generation is disabled', async () => {
    process.env.DRAFT_SUGGESTIONS_ENABLED = 'false';
    await handler(sqsEvent(validBody));
    expect(mockedGenerate).not.toHaveBeenCalled();
  });
});
