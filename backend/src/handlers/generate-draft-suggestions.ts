import type { Context, SQSEvent } from 'aws-lambda';
import { generateDraftSuggestions } from '../services/draft-suggestion-service.js';
import { isDraftGenerationEnabled, type DraftGenerationMessage } from '../utils/draft-queue.js';
import { internalError } from '../utils/error-handler.js';
import { ERROR_CODES } from '../utils/error-codes.js';

/** Time kept free at the end of the invocation so the run can record its result. */
const DEADLINE_MARGIN_MS = 60 * 1000;

function parseMessage(body: string): DraftGenerationMessage | null {
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const { sessionId, startedBy } = parsed as Record<string, unknown>;
    if (typeof sessionId !== 'string' || sessionId === '') return null;
    if (typeof startedBy !== 'string' || startedBy === '') return null;
    return { sessionId, startedBy };
  } catch {
    return null;
  }
}

/**
 * SQS trigger (draft generation queue, batch size 1).
 * Generates AI drafts for every segment of a session that has none yet.
 * A PARTIAL / FAILED run, a live run by another invocation (BUSY; SQS retries
 * after the lease expires) or an unexpected error throws, so SQS redelivers the
 * message; the redelivery only processes segments without a draft. After
 * maxReceiveCount the message goes to the DLQ. Invalid messages are dropped
 * (redelivery cannot fix them). Drafts are never Corrections.
 */
export async function handler(event: SQSEvent, context?: Context): Promise<void> {
  if (!isDraftGenerationEnabled()) {
    console.log(JSON.stringify({ msg: 'draft-generation-disabled' }));
    return;
  }
  for (const record of event.Records) {
    const message = parseMessage(record.body);
    if (!message) {
      console.error(
        JSON.stringify({
          msg: 'draft-message-invalid',
          errorCode: ERROR_CODES.DRAFT_MESSAGE_INVALID,
          messageId: record.messageId,
        })
      );
      continue;
    }
    const deadline = context
      ? Date.now() + context.getRemainingTimeInMillis() - DEADLINE_MARGIN_MS
      : undefined;
    let result;
    try {
      result = await generateDraftSuggestions({ ...message, deadline });
    } catch (error: unknown) {
      console.error(
        JSON.stringify({
          msg: 'draft-generation-failed',
          errorCode: ERROR_CODES.DRAFT_GENERATION_FAILED,
          sessionId: message.sessionId,
          reason: error instanceof Error ? error.message : String(error),
        })
      );
      throw error;
    }
    if (result.status === 'PARTIAL' || result.status === 'FAILED' || result.status === 'BUSY') {
      console.error(
        JSON.stringify({
          msg: 'draft-generation-incomplete',
          errorCode: ERROR_CODES.DRAFT_GENERATION_INCOMPLETE,
          sessionId: message.sessionId,
          status: result.status,
          generated: result.generated,
          failed: result.failed,
        })
      );
      throw internalError(
        'Draft generation did not complete.',
        `sessionId=${message.sessionId} status=${result.status}`,
        ERROR_CODES.DRAFT_GENERATION_INCOMPLETE
      );
    }
  }
}
