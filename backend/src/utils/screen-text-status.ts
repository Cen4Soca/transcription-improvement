/**
 * Effective screen-text status (Requirement 15.3).
 *
 * A run that is still PENDING / IN_PROGRESS long after the pipeline's time budget has
 * been abandoned (for example the Step Functions execution timed out without reaching
 * its failure state). Readers treat such a state as FAILED, and starting a new run is
 * allowed (see tryStartScreenTextJob), so the media never stays stuck "in progress".
 */
import type { ScreenTextStatus } from '../types/screen-text.js';
import { ERROR_CODES } from './error-codes.js';

/** Slack added to the pipeline timeout before a PENDING/IN_PROGRESS state counts as abandoned. */
export const STALE_MARGIN_SECONDS = 30 * 60;

/** Timestamp before which an untouched PENDING/IN_PROGRESS state is considered abandoned. */
export function staleBeforeIso(now: Date, pipelineTimeoutSeconds: number): string {
  return new Date(now.getTime() - (pipelineTimeoutSeconds + STALE_MARGIN_SECONDS) * 1000).toISOString();
}

export interface ScreenTextStateFields {
  screenTextStatus?: ScreenTextStatus;
  screenTextUpdatedAt?: string;
  screenTextErrorCode?: string;
}

export interface EffectiveScreenTextState {
  status?: ScreenTextStatus;
  errorCode?: string;
}

/** The status to show: an abandoned PENDING/IN_PROGRESS run is reported as FAILED. */
export function effectiveScreenTextState(
  media: ScreenTextStateFields,
  now: Date,
  pipelineTimeoutSeconds: number
): EffectiveScreenTextState {
  const { screenTextStatus: status, screenTextUpdatedAt: updatedAt, screenTextErrorCode: errorCode } = media;
  const running = status === 'PENDING' || status === 'IN_PROGRESS';
  if (running && updatedAt && updatedAt < staleBeforeIso(now, pipelineTimeoutSeconds)) {
    return { status: 'FAILED', errorCode: errorCode ?? ERROR_CODES.SCREEN_TEXT_EXTRACTION_FAILED };
  }
  return { status, errorCode };
}
