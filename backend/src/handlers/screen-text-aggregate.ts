import { aggregate, type AggregateInput, type AggregateOutput } from '../services/screen-text-pipeline-service.js';

/**
 * Step Functions task: turn the OCR results into ScreenLine display intervals.
 *
 * Input:  { mediaFileId, jobId, durationSec, frames[] }
 * Output: { lineCount, ocrFailedFrames }
 */
export async function handler(event: AggregateInput): Promise<AggregateOutput> {
  return aggregate(event);
}
