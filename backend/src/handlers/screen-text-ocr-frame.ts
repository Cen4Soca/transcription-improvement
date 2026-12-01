import { ocrFrame, type OcrFrameInput, type OcrFrameOutput } from '../services/screen-text-pipeline-service.js';

/**
 * Step Functions task (one iteration of the OCR Map): read one frame with Textract.
 *
 * Input:  { mediaFileId, jobId, frame: { index, timeSec, key } }
 * Output: { index, ok, reason? }
 *
 * Throttling and other transient errors propagate so the state machine retries with backoff;
 * unreadable frames are reported as `ok: false` and skipped.
 */
export async function handler(event: OcrFrameInput): Promise<OcrFrameOutput> {
  return ocrFrame(event);
}
