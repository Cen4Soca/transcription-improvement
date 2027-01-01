import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import { ERROR_CODES } from './error-codes.js';

/** Message body of the draft generation queue. */
export interface DraftGenerationMessage {
  sessionId: string;
  /** userId of the user who started the transcription job (job.startedBy). */
  startedBy: string;
}

let sqsClient: SQSClient | undefined;

function getSqsClient(): SQSClient {
  if (!sqsClient) {
    sqsClient = new SQSClient({});
  }
  return sqsClient;
}

/** Allow overriding the SQS client for testing. */
export function setSqsClient(client: SQSClient | undefined): void {
  sqsClient = client;
}

/** Generation is on only when the switch is 'true' (not 'false' / unset). */
export function isDraftGenerationEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env['DRAFT_SUGGESTIONS_ENABLED'] === 'true';
}

/**
 * Enqueue an AI draft generation request. Never throws: the caller is the
 * transcription completion flow, which must succeed even if this fails.
 * A failure is logged as a structured error so it can be found and re-sent
 * with the maintenance script (design.md §3.4).
 *
 * @returns true when a message was sent.
 */
export async function sendDraftGenerationMessage(
  message: DraftGenerationMessage
): Promise<boolean> {
  if (!isDraftGenerationEnabled()) {
    return false;
  }
  const queueUrl = process.env['DRAFT_QUEUE_URL'];
  if (!queueUrl) {
    console.error(
      JSON.stringify({
        msg: 'draft-queue-send-failed',
        errorCode: ERROR_CODES.DRAFT_QUEUE_SEND_FAILED,
        sessionId: message.sessionId,
        reason: 'DRAFT_QUEUE_URL is not set',
      })
    );
    return false;
  }
  try {
    await getSqsClient().send(
      new SendMessageCommand({ QueueUrl: queueUrl, MessageBody: JSON.stringify(message) })
    );
    return true;
  } catch (error: unknown) {
    console.error(
      JSON.stringify({
        msg: 'draft-queue-send-failed',
        errorCode: ERROR_CODES.DRAFT_QUEUE_SEND_FAILED,
        sessionId: message.sessionId,
        reason: error instanceof Error ? error.message : String(error),
      })
    );
    return false;
  }
}
