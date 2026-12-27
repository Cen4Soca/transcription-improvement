/**
 * Configuration for the screen-text (slide OCR) pipeline and the glossary.
 *
 * Values come from environment variables (set by CDK from cdk.json context).
 * An unset, unparsable, or out-of-range value falls back to the default so a
 * Lambda never runs with a nonsensical limit. Defaults are the PoC-validated
 * values documented in `.kiro/specs/slide-ocr-glossary/design.md`.
 */

export interface ScreenTextConfig {
  /** ffmpeg scene-change score above which a frame is a candidate (PoC: 0.004). */
  sceneThreshold: number;
  /** Do not extract a frame within this many seconds of the previous one. */
  minGapSeconds: number;
  /** Always extract a frame at least this often, even without a change. */
  safetyIntervalSeconds: number;
  /** Maximum number of frames kept after thinning. */
  maxFrames: number;
  /** Maximum number of ScreenLine records per media file. */
  maxLines: number;
  /** Lines with an OCR confidence below this are dropped. */
  minConfidence: number;
  /** Lines shorter than this many characters (whitespace removed) are dropped. */
  minChars: number;
  /** Re-observations of a line within this many seconds extend its interval. */
  mergeGapSeconds: number;
  /** Window length used by the UI-chrome (always visible) rule. */
  chromeWindowSeconds: number;
  /** Lines present in at least this fraction of windows are UI chrome. */
  chromeCoverage: number;
  /** The UI-chrome rule is skipped unless the video has at least this many windows. */
  chromeMinWindows: number;
  /**
   * The UI-chrome rule is skipped unless lines were seen in at least this many windows. The
   * coverage is measured against these windows only, so a video that shares its screen for
   * just part of the time (a long meeting preamble, for instance) is judged on the shared part.
   */
  chromeMinActiveWindows: number;
  /** A frame whose few lines cover less than this area ratio is a name tile. */
  nameTileMaxAreaRatio: number;
  /** Maximum concurrent Textract calls (Step Functions Map concurrency). */
  ocrConcurrency: number;
  /** Videos longer than this are rejected. */
  maxVideoSeconds: number;
  /** Whole-pipeline timeout. */
  pipelineTimeoutSeconds: number;
  /** Maximum GlossaryTerm records per team. */
  glossaryMaxTermsPerTeam: number;
  /** Maximum CSV payload size (bytes) for glossary import. */
  glossaryCsvMaxBytes: number;
  /** Maximum data rows in a glossary CSV import. */
  glossaryCsvMaxRows: number;
  /** Maximum characters of screen text injected into a suggestion prompt. */
  suggestionScreenContextMaxChars: number;
  /** Maximum glossary terms injected into a suggestion prompt. */
  suggestionGlossaryMaxTerms: number;
  /** Seconds added before/after a segment when matching screen text. */
  suggestionContextPaddingSeconds: number;
  /** Demonstrative resolutions below this model confidence (0..1) are dropped. */
  referenceMinConfidence: number;
  /** A term scored at least this (1..5) is "general" and is folded away in the review screen. */
  generalTermMinFamiliarity: number;
  /** A short term (see generalShortTermMaxChars) needs at least this score to count as general. */
  generalShortTermMinFamiliarity: number;
  /** Terms of at most this many characters are judged by the stricter score. */
  generalShortTermMaxChars: number;
}

export const DEFAULT_SCREEN_TEXT_CONFIG: Readonly<ScreenTextConfig> = Object.freeze({
  sceneThreshold: 0.004,
  minGapSeconds: 3,
  safetyIntervalSeconds: 60,
  maxFrames: 500,
  maxLines: 5000,
  minConfidence: 80,
  minChars: 3,
  mergeGapSeconds: 90,
  chromeWindowSeconds: 120,
  // 0.85: judged on the windows that have text; 0.7 also removed content that stays on a
  // sheet or slide for most of the shared part (dev measurement on a real recording).
  chromeCoverage: 0.85,
  chromeMinWindows: 10,
  chromeMinActiveWindows: 5,
  nameTileMaxAreaRatio: 0.015,
  // Textract DetectDocumentText allows 1 TPS by default in ap-northeast-1; more parallel calls
  // only produce throttling and retries. Raise together with a quota increase.
  ocrConcurrency: 2,
  maxVideoSeconds: 10800,
  pipelineTimeoutSeconds: 3600,
  glossaryMaxTermsPerTeam: 2000,
  glossaryCsvMaxBytes: 1_048_576,
  glossaryCsvMaxRows: 5000,
  suggestionScreenContextMaxChars: 1500,
  suggestionGlossaryMaxTerms: 50,
  suggestionContextPaddingSeconds: 5,
  referenceMinConfidence: 0.7,
  // 3 = "known in the industry, but the meaning or spelling can vary" and above is folded away.
  generalTermMinFamiliarity: 3,
  // Short terms are often abbreviations that mean something else in this organisation (SOL, ICD).
  generalShortTermMinFamiliarity: 4,
  generalShortTermMaxChars: 5,
});

interface NumberRule {
  min: number;
  max: number;
  integer: boolean;
}

/** Read a number from the environment; invalid or out-of-range -> fallback. */
function readNumber(
  env: Record<string, string | undefined>,
  key: string,
  fallback: number,
  rule: NumberRule
): number {
  const raw = env[key];
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  if (rule.integer && !Number.isInteger(parsed)) {
    return fallback;
  }
  if (parsed < rule.min || parsed > rule.max) {
    return fallback;
  }
  return parsed;
}

/**
 * Load the screen-text configuration from environment variables.
 * Pure with respect to the `env` argument (defaults to `process.env`).
 */
export function getScreenTextConfig(
  env: Record<string, string | undefined> = process.env
): ScreenTextConfig {
  const d = DEFAULT_SCREEN_TEXT_CONFIG;
  return {
    sceneThreshold: readNumber(env, 'SCREEN_TEXT_SCENE_THRESHOLD', d.sceneThreshold, { min: 0.0001, max: 1, integer: false }),
    minGapSeconds: readNumber(env, 'SCREEN_TEXT_MIN_GAP_SECONDS', d.minGapSeconds, { min: 0, max: 600, integer: false }),
    safetyIntervalSeconds: readNumber(env, 'SCREEN_TEXT_SAFETY_INTERVAL_SECONDS', d.safetyIntervalSeconds, { min: 5, max: 3600, integer: false }),
    maxFrames: readNumber(env, 'SCREEN_TEXT_MAX_FRAMES', d.maxFrames, { min: 10, max: 2000, integer: true }),
    maxLines: readNumber(env, 'SCREEN_TEXT_MAX_LINES', d.maxLines, { min: 100, max: 50000, integer: true }),
    minConfidence: readNumber(env, 'SCREEN_TEXT_MIN_CONFIDENCE', d.minConfidence, { min: 0, max: 100, integer: false }),
    minChars: readNumber(env, 'SCREEN_TEXT_MIN_CHARS', d.minChars, { min: 1, max: 50, integer: true }),
    mergeGapSeconds: readNumber(env, 'SCREEN_TEXT_MERGE_GAP_SECONDS', d.mergeGapSeconds, { min: 1, max: 3600, integer: false }),
    chromeWindowSeconds: readNumber(env, 'SCREEN_TEXT_CHROME_WINDOW_SECONDS', d.chromeWindowSeconds, { min: 10, max: 3600, integer: false }),
    chromeCoverage: readNumber(env, 'SCREEN_TEXT_CHROME_COVERAGE', d.chromeCoverage, { min: 0.1, max: 1, integer: false }),
    chromeMinWindows: readNumber(env, 'SCREEN_TEXT_CHROME_MIN_WINDOWS', d.chromeMinWindows, { min: 1, max: 1000, integer: true }),
    chromeMinActiveWindows: readNumber(env, 'SCREEN_TEXT_CHROME_MIN_ACTIVE_WINDOWS', d.chromeMinActiveWindows, { min: 1, max: 1000, integer: true }),
    nameTileMaxAreaRatio: readNumber(env, 'SCREEN_TEXT_NAME_TILE_MAX_AREA_RATIO', d.nameTileMaxAreaRatio, { min: 0.0001, max: 0.5, integer: false }),
    ocrConcurrency: readNumber(env, 'SCREEN_TEXT_OCR_CONCURRENCY', d.ocrConcurrency, { min: 1, max: 40, integer: true }),
    maxVideoSeconds: readNumber(env, 'SCREEN_TEXT_MAX_VIDEO_SECONDS', d.maxVideoSeconds, { min: 60, max: 86400, integer: false }),
    pipelineTimeoutSeconds: readNumber(env, 'SCREEN_TEXT_PIPELINE_TIMEOUT_SECONDS', d.pipelineTimeoutSeconds, { min: 60, max: 86400, integer: false }),
    glossaryMaxTermsPerTeam: readNumber(env, 'GLOSSARY_MAX_TERMS_PER_TEAM', d.glossaryMaxTermsPerTeam, { min: 1, max: 100000, integer: true }),
    glossaryCsvMaxBytes: readNumber(env, 'GLOSSARY_CSV_MAX_BYTES', d.glossaryCsvMaxBytes, { min: 1024, max: 5_000_000, integer: true }),
    glossaryCsvMaxRows: readNumber(env, 'GLOSSARY_CSV_MAX_ROWS', d.glossaryCsvMaxRows, { min: 1, max: 100000, integer: true }),
    suggestionScreenContextMaxChars: readNumber(env, 'SUGGESTION_SCREEN_CONTEXT_MAX_CHARS', d.suggestionScreenContextMaxChars, { min: 100, max: 20000, integer: true }),
    suggestionGlossaryMaxTerms: readNumber(env, 'SUGGESTION_GLOSSARY_MAX_TERMS', d.suggestionGlossaryMaxTerms, { min: 1, max: 500, integer: true }),
    suggestionContextPaddingSeconds: readNumber(env, 'SUGGESTION_CONTEXT_PADDING_SECONDS', d.suggestionContextPaddingSeconds, { min: 0, max: 120, integer: false }),
    referenceMinConfidence: readNumber(env, 'SUGGESTION_REFERENCE_MIN_CONFIDENCE', d.referenceMinConfidence, { min: 0, max: 1, integer: false }),
    generalTermMinFamiliarity: readNumber(env, 'SCREEN_TERM_GENERAL_MIN_FAMILIARITY', d.generalTermMinFamiliarity, { min: 1, max: 5, integer: true }),
    generalShortTermMinFamiliarity: readNumber(env, 'SCREEN_TERM_GENERAL_SHORT_MIN_FAMILIARITY', d.generalShortTermMinFamiliarity, { min: 1, max: 5, integer: true }),
    generalShortTermMaxChars: readNumber(env, 'SCREEN_TERM_GENERAL_SHORT_MAX_CHARS', d.generalShortTermMaxChars, { min: 0, max: 50, integer: true }),
  };
}
