import { finalize, type FinalizeInput, type FinalizeOutput } from '../services/screen-text-pipeline-service.js';

/**
 * Step Functions task: close the run (publish the new generation, or record the failure)
 * and delete the frames and intermediate OCR files.
 *
 * Input:  { mediaFileId, jobId, mode: 'SUCCESS' | 'FAILURE', errorCode?, startedAt?, startedAtMs?, stats? }
 * Output: { published }
 */
export async function handler(event: FinalizeInput): Promise<FinalizeOutput> {
  return finalize(event);
}
