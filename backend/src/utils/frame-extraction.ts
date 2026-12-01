/**
 * ffmpeg / ffprobe helpers for the screen-text frame extraction (Requirement 2).
 *
 * This module only builds argument arrays and parses tool output. It never
 * spawns a process, so the logic stays pure and testable, and the same code can
 * later be reused from a Fargate task (design.md §4.4).
 *
 * The single-pass extraction expression was validated in the PoC and re-checked
 * for Task 1.3: `select` picks the first frame, a periodic "safety" frame and
 * frames whose scene-change score exceeds the threshold (rate-limited by a
 * minimum gap); `metadata=print` writes every selected frame's time and score.
 */
import type { FrameCandidate } from './frame-thinning.js';

export interface FfmpegExtractionOptions {
  /** Presigned URL (or local path) of the video. */
  input: string;
  /** Directory the candidate JPEG files are written to (no trailing slash). */
  outputDir: string;
  /** File ffmpeg writes the per-frame scene scores to. */
  scoresPath: string;
  sceneThreshold: number;
  minGapSeconds: number;
  safetyIntervalSeconds: number;
  /** Optional cap on the processed duration (seconds), mainly for tests. */
  maxDurationSeconds?: number;
}

/** Characters that would break out of the ffmpeg filtergraph option value. */
const UNSAFE_FILTER_PATH = /['":,;\\\s[\]=]/;

function assertFiniteNumber(name: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`Invalid ${name}: ${value}`);
  }
}

/** File name ffmpeg produces for the n-th (1-based) candidate. */
export function candidateFileName(index: number): string {
  return `c_${String(index).padStart(5, '0')}.jpg`;
}

/** Output pattern passed to ffmpeg; matches {@link candidateFileName}. */
export const CANDIDATE_FILE_PATTERN = 'c_%05d.jpg';

/**
 * Build the ffmpeg argument array (not a shell string) for one-pass candidate
 * extraction.
 */
export function buildFfmpegArgs(options: FfmpegExtractionOptions): string[] {
  assertFiniteNumber('sceneThreshold', options.sceneThreshold);
  assertFiniteNumber('minGapSeconds', options.minGapSeconds);
  assertFiniteNumber('safetyIntervalSeconds', options.safetyIntervalSeconds);
  if (UNSAFE_FILTER_PATH.test(options.scoresPath)) {
    throw new Error('scoresPath contains characters that are unsafe in an ffmpeg filter');
  }

  const select =
    `isnan(prev_selected_t)` +
    `+gte(t-prev_selected_t,${options.safetyIntervalSeconds})` +
    `+gt(scene,${options.sceneThreshold})*gte(t-prev_selected_t,${options.minGapSeconds})`;
  const filter =
    `select='${select}',` + `metadata=print:key=lavfi.scene_score:file=${options.scoresPath}`;

  const args = ['-hide_banner', '-nostdin', '-loglevel', 'error'];
  if (options.maxDurationSeconds !== undefined) {
    assertFiniteNumber('maxDurationSeconds', options.maxDurationSeconds);
    args.push('-t', String(options.maxDurationSeconds));
  }
  args.push(
    '-i', options.input,
    '-an',
    '-vf', filter,
    '-fps_mode', 'vfr',
    '-q:v', '3',
    `${options.outputDir}/${CANDIDATE_FILE_PATTERN}`
  );
  return args;
}

/** ffprobe arguments that print the container duration in seconds. */
export function buildFfprobeDurationArgs(input: string): string[] {
  return [
    '-v', 'error',
    '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1',
    input,
  ];
}

/** Parse the output of {@link buildFfprobeDurationArgs}. Returns null when unusable. */
export function parseDurationSeconds(output: string): number | null {
  const value = Number.parseFloat(output.trim().split('\n')[0] ?? '');
  return Number.isFinite(value) && value > 0 ? value : null;
}

export interface SceneScoreEntry {
  timeSec: number;
  score: number;
}

/**
 * Parse the file written by `metadata=print:key=lavfi.scene_score:file=...`.
 *
 * Format (one pair of lines per selected frame, in output order):
 *   frame:2    pts:1591296 pts_time:103.6
 *   lavfi.scene_score=0.046466
 */
export function parseSceneScores(text: string): SceneScoreEntry[] {
  const entries: SceneScoreEntry[] = [];
  let pendingTime: number | null = null;
  for (const line of text.split('\n')) {
    const timeMatch = /pts_time:([0-9.]+)/.exec(line);
    if (timeMatch) {
      pendingTime = Number.parseFloat(timeMatch[1]);
      continue;
    }
    const scoreMatch = /lavfi\.scene_score=([0-9.eE+-]+)/.exec(line);
    if (scoreMatch && pendingTime !== null) {
      const score = Number.parseFloat(scoreMatch[1]);
      if (Number.isFinite(score) && Number.isFinite(pendingTime)) {
        entries.push({ timeSec: pendingTime, score });
      }
      pendingTime = null;
    }
  }
  return entries;
}

/**
 * Turn parsed scores into thinning candidates.
 *
 * The n-th entry corresponds to the n-th output file (`c_00001.jpg`, ...), so
 * `index` is the 1-based position. A frame is a "safety" frame when it was
 * selected without exceeding the scene threshold (first frame or the periodic
 * insurance rule).
 */
export function buildCandidates(
  entries: SceneScoreEntry[],
  sceneThreshold: number
): FrameCandidate[] {
  return entries.map((entry, i) => ({
    index: i + 1,
    timeSec: entry.timeSec,
    score: entry.score,
    isSafety: entry.score <= sceneThreshold,
  }));
}
