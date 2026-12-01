import {
  extractTerms,
  type ExtractTermsInput,
  type ExtractTermsOutput,
} from '../services/screen-text-pipeline-service.js';

/**
 * Step Functions task: extract proper nouns / technical terms from the stored ScreenLines.
 *
 * Input:  { mediaFileId, jobId }
 * Output: { termCount, termExtractionFailed }
 *
 * A model failure is reported in the output and never thrown, so the run still completes.
 */
export async function handler(event: ExtractTermsInput): Promise<ExtractTermsOutput> {
  return extractTerms(event);
}
