/**
 * OCR result aggregation for the screen-text pipeline (Requirement 3).
 *
 * Turns per-frame Textract lines into "ScreenLine" display intervals:
 *   text + the time range during which that line was visible on screen.
 *
 * Why line-level: PoC recordings showed that whole-frame text deduplication
 * does not collapse scrolling / cursor-driven screens, while line-level
 * aggregation reduced 18,826 observed lines to 1,377 intervals.
 *
 * Rules implemented here (see design.md §6):
 *  - filter: low confidence, very short lines, recording-service timestamps
 *  - participant name tiles (frames with one or two small centered lines) are dropped
 *  - interval end = the first frame in which the line is no longer observed
 *  - a line re-observed within `mergeGapSeconds` extends its interval (tolerates OCR flicker)
 *  - always-visible UI chrome (menus etc.) is dropped by a time-window coverage rule
 *    (measured over the windows that have any text),
 *    only for videos that have enough windows for the rule to be meaningful
 *  - when the result exceeds `maxLines`, the highest confidence / longest lines are kept
 *
 * Pure functions — no I/O.
 */

export interface Bbox {
  /** All values are ratios of the frame size (0..1). */
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface OcrLine {
  text: string;
  /** 0..100 */
  confidence: number;
  bbox: Bbox;
}

export interface OcrFrame {
  timeSec: number;
  lines: OcrLine[];
}

export interface ScreenLineInterval {
  /** The text as recognised with the highest confidence. */
  text: string;
  /** Whitespace-free text used to decide that two observations are the same line. */
  textKey: string;
  startSec: number;
  endSec: number;
  /** Highest confidence seen during the interval. */
  confidence: number;
}

export interface FilterOptions {
  minConfidence: number;
  minChars: number;
}

export interface NameTileOptions {
  nameTileMaxAreaRatio: number;
}

export interface AggregateOptions extends FilterOptions, NameTileOptions {
  mergeGapSeconds: number;
  chromeWindowSeconds: number;
  chromeCoverage: number;
  chromeMinWindows: number;
  chromeMinActiveWindows: number;
  maxLines: number;
}

/** Recording services (e.g. Zoom) burn in a timestamp such as `2026-11-25 10:34:42`. */
const TIMESTAMP_PATTERN = /\d{4}[-/]\d{2}[-/]\d{2}\s*\d{2}:\d{2}:\d{2}/;

/** A line visible for less than this is still given a positive length. */
const MIN_INTERVAL_SECONDS = 0.001;

/** "Near the center" tolerance used by the name-tile rule (ratios of the frame). */
const CENTER_TOLERANCE_X = 0.1;
const CENTER_TOLERANCE_Y = 0.15;

/** Remove all whitespace (including full-width spaces). */
export function normalizeLineText(text: string): string {
  return text.replace(/\s/g, '');
}

/** True when the line looks like a recording-service burned-in timestamp. */
export function isTimestampLine(text: string): boolean {
  return TIMESTAMP_PATTERN.test(text);
}

/** Drop low-confidence, too-short and timestamp lines (Requirement 3.5). */
export function filterLines(lines: OcrLine[], options: FilterOptions): OcrLine[] {
  return lines.filter(
    (line) =>
      line.confidence >= options.minConfidence &&
      normalizeLineText(line.text).length >= options.minChars &&
      !isTimestampLine(line.text)
  );
}

/**
 * Detect a participant name tile (Requirement 3.6): the frame has at most two
 * remaining lines, together covering a tiny part of the frame, all near the
 * center. Expects lines that already passed {@link filterLines}.
 */
export function isNameTileFrame(lines: OcrLine[], options: NameTileOptions): boolean {
  if (lines.length === 0 || lines.length > 2) {
    return false;
  }
  const area = lines.reduce((sum, l) => sum + l.bbox.width * l.bbox.height, 0);
  if (area >= options.nameTileMaxAreaRatio) {
    return false;
  }
  return lines.every((l) => {
    const cx = l.bbox.left + l.bbox.width / 2;
    const cy = l.bbox.top + l.bbox.height / 2;
    return Math.abs(cx - 0.5) < CENTER_TOLERANCE_X && Math.abs(cy - 0.5) < CENTER_TOLERANCE_Y;
  });
}

interface OpenInterval {
  text: string;
  textKey: string;
  startSec: number;
  lastSeenIdx: number;
  lastSeenSec: number;
  maxConfidence: number;
}

/** Merge frames that share the same timestamp so frame times are strictly increasing. */
function normalizeFrames(frames: OcrFrame[]): OcrFrame[] {
  const sorted = [...frames].sort((a, b) => a.timeSec - b.timeSec);
  const out: OcrFrame[] = [];
  for (const frame of sorted) {
    const last = out[out.length - 1];
    if (last && last.timeSec === frame.timeSec) {
      last.lines = [...last.lines, ...frame.lines];
    } else {
      out.push({ timeSec: frame.timeSec, lines: [...frame.lines] });
    }
  }
  return out;
}

/**
 * Aggregate OCR frames into ScreenLine intervals.
 *
 * @param frames - OCR results (any order). A frame with no lines is still an
 *   observation: it ends the intervals of lines that disappeared.
 * @param durationSec - Video length; the end of lines still visible at the end.
 */
export function aggregateScreenLines(
  frames: OcrFrame[],
  durationSec: number,
  options: AggregateOptions
): ScreenLineInterval[] {
  const ordered = normalizeFrames(frames);
  if (ordered.length === 0) {
    return [];
  }
  const frameTimes = ordered.map((f) => f.timeSec);

  const open = new Map<string, OpenInterval>();
  const closed: ScreenLineInterval[] = [];
  // Windows (per text key) in which the line was observed, for the chrome rule.
  const observedWindows = new Map<string, Set<number>>();
  const windowOf = (t: number) => Math.floor(t / options.chromeWindowSeconds);

  const close = (interval: OpenInterval) => {
    const nextFrameTime = frameTimes[interval.lastSeenIdx + 1];
    const rawEnd = nextFrameTime !== undefined ? nextFrameTime : durationSec;
    const endSec = Math.max(rawEnd, interval.startSec + MIN_INTERVAL_SECONDS);
    closed.push({
      text: interval.text,
      textKey: interval.textKey,
      startSec: interval.startSec,
      endSec,
      confidence: interval.maxConfidence,
    });
  };

  ordered.forEach((frame, idx) => {
    let lines = filterLines(frame.lines, options);
    if (isNameTileFrame(lines, options)) {
      lines = [];
    }

    // One observation per text key per frame (keep the most confident reading).
    const perFrame = new Map<string, OcrLine>();
    for (const line of lines) {
      const key = normalizeLineText(line.text);
      const prev = perFrame.get(key);
      if (!prev || line.confidence > prev.confidence) {
        perFrame.set(key, line);
      }
    }

    for (const [key, line] of perFrame) {
      let windows = observedWindows.get(key);
      if (!windows) {
        windows = new Set<number>();
        observedWindows.set(key, windows);
      }
      windows.add(windowOf(frame.timeSec));

      const current = open.get(key);
      if (current && frame.timeSec - current.lastSeenSec <= options.mergeGapSeconds) {
        current.lastSeenIdx = idx;
        current.lastSeenSec = frame.timeSec;
        if (line.confidence > current.maxConfidence) {
          current.maxConfidence = line.confidence;
          current.text = line.text.trim();
        }
      } else {
        if (current) {
          close(current);
        }
        open.set(key, {
          text: line.text.trim(),
          textKey: key,
          startSec: frame.timeSec,
          lastSeenIdx: idx,
          lastSeenSec: frame.timeSec,
          maxConfidence: line.confidence,
        });
      }
    }
  });

  for (const interval of open.values()) {
    close(interval);
  }

  // UI chrome: lines present in (almost) every time window in which anything was on screen.
  // The video must be long enough (frame windows), and coverage is measured against the
  // ACTIVE windows (those with at least one line), not the whole video: when the screen is
  // shared for only part of it (e.g. a long preamble with no shared screen), the windows
  // without any text must not dilute the coverage of the menu bars that are always visible.
  const frameWindows = new Set(frameTimes.map(windowOf));
  const activeWindows = new Set<number>();
  for (const windows of observedWindows.values()) {
    for (const window of windows) activeWindows.add(window);
  }
  let result = closed;
  if (
    frameWindows.size >= options.chromeMinWindows &&
    activeWindows.size >= options.chromeMinActiveWindows
  ) {
    const chromeKeys = new Set<string>();
    for (const [key, windows] of observedWindows) {
      if (windows.size / activeWindows.size >= options.chromeCoverage) {
        chromeKeys.add(key);
      }
    }
    result = closed.filter((interval) => !chromeKeys.has(interval.textKey));
  }

  // Cap: keep the most reliable, longest-visible lines instead of cutting off the tail.
  if (result.length > options.maxLines) {
    result = [...result]
      .sort(
        (a, b) =>
          b.confidence - a.confidence ||
          b.endSec - b.startSec - (a.endSec - a.startSec) ||
          a.startSec - b.startSec
      )
      .slice(0, options.maxLines);
  }

  return result.sort((a, b) => a.startSec - b.startSec || a.textKey.localeCompare(b.textKey));
}
