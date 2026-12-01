import type { EventBridgeEvent } from 'aws-lambda';
import { startJobAfterScan } from '../services/screen-text-service.js';

/** Detail of the `MediaScanCompleted` event published by malware-scan. */
export interface MediaScanCompletedDetail {
  mediaFileId: string;
  scanStatus: 'CLEAN' | 'INFECTED';
}

export type MediaScanCompletedEvent = EventBridgeEvent<'MediaScanCompleted', MediaScanCompletedDetail>;

/**
 * start-screen-text-job (EventBridge target of `MediaScanCompleted`).
 *
 * Starts the screen-text extraction for a freshly scanned video:
 *  - infected media never starts a job;
 *  - audio files and media with OCR turned off are skipped (the latter is recorded as DISABLED);
 *  - a duplicate delivery of the event does not start a second job.
 *
 * Errors are rethrown so EventBridge retries and finally routes the event to the DLQ.
 */
export async function handler(event: MediaScanCompletedEvent): Promise<void> {
  const mediaFileId = event.detail?.mediaFileId;
  if (!mediaFileId) {
    console.error('Malformed MediaScanCompleted event: missing mediaFileId', event.detail);
    return;
  }

  if (event.detail.scanStatus !== 'CLEAN') {
    console.log(`Skipping screen text extraction for ${mediaFileId}: scanStatus=${event.detail.scanStatus}`);
    return;
  }

  const outcome = await startJobAfterScan(mediaFileId);
  console.log(`Screen text job for ${mediaFileId}: ${JSON.stringify(outcome)}`);
}
