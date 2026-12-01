import {
  extractFrames,
  type ExtractFramesInput,
  type ExtractFramesOutput,
} from '../services/screen-text-pipeline-service.js';

/**
 * Step Functions task: extract and thin the candidate frames of a video.
 *
 * Input:  { mediaFileId, jobId, mediaBucket, mediaKey }
 * Output: { mediaFileId, jobId, durationSec, frames[], candidateFrames, thinned }
 *
 * Failures are thrown as errors named after the detailed error code
 * (e.g. SCREEN_TEXT_VIDEO_TOO_LONG) so the state machine can pass it to the failure handler.
 */
export async function handler(event: ExtractFramesInput): Promise<ExtractFramesOutput> {
  return extractFrames(event);
}
