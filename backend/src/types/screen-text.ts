/**
 * Screen-text (slide OCR) and glossary entity types, plus DynamoDB key design
 * constants. See `.kiro/specs/slide-ocr-glossary/design.md` §3.
 */
import { formatStartTimeForSK } from '../utils/format-start-time.js';

// --- MediaFile screen-text state ---

/**
 * State of the screen-text extraction for a MediaFile.
 * `DISABLED` means OCR was turned off at upload time and nothing has run yet.
 * A MediaFile with no state at all has never been processed (e.g. before this feature).
 */
export type ScreenTextStatus = 'DISABLED' | 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'FAILED';

/** Counters recorded on the MediaFile for observability and the UI. */
export interface ScreenTextStats {
  /** Candidate frames ffmpeg produced before thinning. */
  candidateFrames: number;
  /** Frames kept (and sent to OCR) after thinning. */
  selectedFrames: number;
  /** True when thinning dropped at least one candidate (Requirement 2.10). */
  thinned: boolean;
  /** Frames whose OCR failed permanently. */
  ocrFailedFrames: number;
  /** ScreenLine records written. */
  lineCount: number;
  /** Distinct terms extracted (0 when term extraction failed). */
  termCount: number;
  /** True when only the term extraction step failed (Requirement 5.7). */
  termExtractionFailed: boolean;
  /** Wall-clock seconds of the whole pipeline. */
  durationSeconds?: number;
}

// --- ScreenLine (one line of on-screen text with its display interval) ---

export interface ScreenLine {
  mediaFileId: string;
  /** Pipeline run (generation) that produced this line. */
  jobId: string;
  text: string;
  /** Whitespace-free text. */
  textKey: string;
  /** When the line first became visible (seconds from the start of the video). */
  startSec: number;
  /** When the line was first seen to be gone (seconds). */
  endSec: number;
  /** Highest OCR confidence (0..100). */
  confidence: number;
}

// --- Terms extracted from the screen text ---

export interface TermInterval {
  startSec: number;
  endSec: number;
}

/** Raw extraction result, stored under the media partition (before per-session state). */
export interface ScreenTermSource {
  mediaFileId: string;
  jobId: string;
  termKey: string;
  term: string;
  /** Up to 20 display intervals of the lines that contain the term. */
  intervals: TermInterval[];
  /** Number of ScreenLine records that contain the term. */
  lineCount: number;
  /**
   * How well the model says it knows the term with the meaning it has in this context
   * (1 = organisation specific ... 5 = world famous, unambiguous). Absent for terms
   * extracted before this was recorded or when the model did not answer.
   */
  familiarity?: number;
  /** The model's one-line reason for `familiarity` (kept so a wrong score can be traced). */
  familiarityReason?: string;
}

export type ScreenTermStatus = 'CANDIDATE' | 'APPROVED' | 'REJECTED';

/** Per-session candidate with its review state. */
export interface ScreenTerm {
  sessionId: string;
  mediaFileId: string;
  termKey: string;
  term: string;
  status: ScreenTermStatus;
  /** Teams that already approved this term into their glossary. */
  approvedTeamIds: string[];
  /** Spelling edited by a TeamLeader before approval (used instead of `term`). */
  editedTerm?: string;
  /** Reading / category entered before approval. */
  reading?: string;
  category?: string;
  intervals: TermInterval[];
  lineCount: number;
  updatedBy?: string;
  createdAt: string;
  updatedAt: string;
}

// --- Glossary ---

export type GlossarySource = 'SCREEN' | 'CSV' | 'MANUAL';

export interface GlossaryTerm {
  teamId: string;
  termKey: string;
  term: string;
  reading?: string;
  category?: string;
  note?: string;
  source: GlossarySource;
  /** User who approved / created the term. */
  approvedBy: string;
  createdAt: string;
  updatedAt: string;
}

// --- DynamoDB key design constants ---

export const SCREEN_LINE_ENTITY_TYPE = 'ScreenLine' as const;
export const SCREEN_TERM_SOURCE_ENTITY_TYPE = 'ScreenTermSource' as const;
export const SCREEN_TERM_ENTITY_TYPE = 'ScreenTerm' as const;
export const GLOSSARY_TERM_ENTITY_TYPE = 'GlossaryTerm' as const;

export const SCREEN_TEXT_KEYS = {
  /** PK of media-scoped items: MEDIA#{mediaFileId} (same partition as MediaFile METADATA). */
  mediaPk: (mediaFileId: string) => `MEDIA#${mediaFileId}`,
  /** Prefix that selects one generation of ScreenLines. */
  linePrefix: (jobId: string) => `SCREENLINE#${jobId}#`,
  /** SK: SCREENLINE#{jobId}#{startPad}#{hash8} */
  lineSk: (jobId: string, startSec: number, hash8: string) =>
    `SCREENLINE#${jobId}#${formatStartTimeForSK(startSec)}#${hash8}`,
  /** Prefix covering every generation of ScreenLines of a media file. */
  allLinesPrefix: 'SCREENLINE#' as const,
  termSourcePrefix: (jobId: string) => `TERMSRC#${jobId}#`,
  termSourceSk: (jobId: string, termKey: string) => `TERMSRC#${jobId}#${termKey}`,
  allTermSourcesPrefix: 'TERMSRC#' as const,
  /** PK of session-scoped items: SESSION#{sessionId}. */
  sessionPk: (sessionId: string) => `SESSION#${sessionId}`,
  screenTermSk: (termKey: string) => `SCREENTERM#${termKey}`,
  screenTermPrefix: 'SCREENTERM#' as const,
} as const;

export const GLOSSARY_KEYS = {
  /** PK: TEAM#{teamId} (shared with team metadata / assignments; SK prefix differs). */
  pk: (teamId: string) => `TEAM#${teamId}`,
  /** SK: GLOSSARY#{termKey} */
  sk: (termKey: string) => `GLOSSARY#${termKey}`,
  prefix: 'GLOSSARY#' as const,
} as const;
