import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { sendDraftGenerationMessage, setSqsClient } from './draft-queue.js';

describe('sendDraftGenerationMessage', () => {
  const send = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    setSqsClient({ send } as never);
    process.env.DRAFT_SUGGESTIONS_ENABLED = 'true';
    process.env.DRAFT_QUEUE_URL = 'https://sqs.example/queue';
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    setSqsClient(undefined);
    delete process.env.DRAFT_SUGGESTIONS_ENABLED;
    delete process.env.DRAFT_QUEUE_URL;
  });

  it('sends the message body as JSON', async () => {
    send.mockResolvedValue({});
    await expect(sendDraftGenerationMessage({ sessionId: 's1', startedBy: 'u1' })).resolves.toBe(true);
    const command = send.mock.calls[0]![0];
    expect(command.input).toEqual({
      QueueUrl: 'https://sqs.example/queue',
      MessageBody: JSON.stringify({ sessionId: 's1', startedBy: 'u1' }),
    });
  });

  it('does not send when disabled', async () => {
    process.env.DRAFT_SUGGESTIONS_ENABLED = 'false';
    await expect(sendDraftGenerationMessage({ sessionId: 's1', startedBy: 'u1' })).resolves.toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('never throws when the send fails, and logs the error code', async () => {
    send.mockRejectedValue(new Error('sqs down'));
    await expect(sendDraftGenerationMessage({ sessionId: 's1', startedBy: 'u1' })).resolves.toBe(false);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('DRAFT_QUEUE_SEND_FAILED'));
  });

  it('logs and returns false when the queue URL is missing', async () => {
    delete process.env.DRAFT_QUEUE_URL;
    await expect(sendDraftGenerationMessage({ sessionId: 's1', startedBy: 'u1' })).resolves.toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalled();
  });
});
