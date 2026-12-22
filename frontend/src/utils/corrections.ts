import type { Correction, CorrectionType } from '../types/correction';
import type { CreateCorrectionInput } from '../services/correction-api';
import { DELETED_SENTINEL } from './deleted-sentinel';

export interface TextCorrectionParams {
  sessionId: string;
  segmentId: string;
  userId: string;
  beforeText: string;
  afterText: string;
}

export interface SpeakerCorrectionParams {
  sessionId: string;
  segmentId: string;
  userId: string;
  beforeText: string;
  afterText: string;
  beforeSpeaker: string;
  afterSpeaker: string;
}

export interface SpeakerRenameCorrectionParams {
  sessionId: string;
  segmentId: string;
  userId: string;
  beforeText: string;
  afterText: string;
  beforeSpeaker: string;
  afterSpeaker: string;
  affectedSegmentCount: number;
}

/**
 * Create a TEXT type Correction for a segment text change.
 * Returns null if beforeText === afterText (no change detected).
 */
export function createTextCorrection(params: TextCorrectionParams): Correction | null {
  if (params.beforeText === params.afterText) {
    return null;
  }

  return buildCorrection({
    ...params,
    correctionType: 'TEXT',
  });
}

/**
 * Create a SPEAKER type Correction for a single segment speaker change.
 * Returns null if beforeSpeaker === afterSpeaker (no change detected).
 */
export function createSpeakerCorrection(params: SpeakerCorrectionParams): Correction | null {
  if (params.beforeSpeaker === params.afterSpeaker) {
    return null;
  }

  return buildCorrection({
    ...params,
    correctionType: 'SPEAKER',
  });
}

/**
 * Create a SPEAKER_RENAME type Correction for a bulk speaker label rename.
 * Always creates a Correction (rename implies a change was intended).
 */
export function createSpeakerRenameCorrection(params: SpeakerRenameCorrectionParams): Correction {
  return buildCorrection({
    ...params,
    correctionType: 'SPEAKER_RENAME',
  });
}

export interface DeleteCorrectionParams {
  segmentId: string;
  /** Text the segment shows at the moment it is deleted. */
  beforeText: string;
}

/**
 * Build the request body for a DELETE correction (a vote to delete one segment).
 * The deletion marker travels as `afterText` so the vote takes part in the
 * consensus majority like any other answer.
 */
export function buildDeleteCorrectionInput(params: DeleteCorrectionParams): CreateCorrectionInput {
  return {
    correctionId: crypto.randomUUID(),
    segmentId: params.segmentId,
    correctionType: 'DELETE',
    beforeText: params.beforeText,
    afterText: DELETED_SENTINEL,
  };
}

interface BuildCorrectionParams {
  sessionId: string;
  segmentId: string;
  userId: string;
  correctionType: CorrectionType;
  beforeText: string;
  afterText: string;
  beforeSpeaker?: string;
  afterSpeaker?: string;
  affectedSegmentCount?: number;
}

function buildCorrection(params: BuildCorrectionParams): Correction {
  return {
    correctionId: crypto.randomUUID(),
    sessionId: params.sessionId,
    segmentId: params.segmentId,
    userId: params.userId,
    correctionType: params.correctionType,
    beforeText: params.beforeText,
    afterText: params.afterText,
    beforeSpeaker: params.beforeSpeaker,
    afterSpeaker: params.afterSpeaker,
    affectedSegmentCount: params.affectedSegmentCount,
    createdAt: new Date().toISOString(),
  };
}
