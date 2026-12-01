/**
 * Frame thinning for the screen-text pipeline (Requirement 2.3).
 *
 * When the number of candidate frames exceeds the budget, frames are thinned
 * across the WHOLE video instead of cutting extraction off, so the second half
 * of a meeting is never silently lost.
 *
 * Algorithm (see design.md §5.2):
 *  1. Safety frames (periodic "insurance" frames) are always kept.
 *  2. The remaining budget B is spread over equal-length time buckets using
 *     water-filling: every bucket gets an equal share, and the unused share of
 *     buckets with few candidates is redistributed to the busier ones.
 *  3. Inside a bucket, the candidates with the largest scene-change score win.
 *
 * Pure functions — no I/O.
 */

export interface FrameCandidate {
  /** Unique, stable identifier of the candidate (e.g. output file number). */
  index: number;
  /** Position in the video, in seconds. */
  timeSec: number;
  /** ffmpeg scene-change score (larger = bigger change). */
  score: number;
  /** True when the frame was extracted only by the periodic safety rule. */
  isSafety: boolean;
}

export interface ThinResult {
  /** Selected candidates in ascending time order. */
  selected: FrameCandidate[];
  /** True when at least one candidate was dropped. */
  thinned: boolean;
}

/** Minimum bucket length in seconds. */
const MIN_BUCKET_SECONDS = 60;

function byTime(a: FrameCandidate, b: FrameCandidate): number {
  return a.timeSec - b.timeSec || a.index - b.index;
}

/**
 * Length of one time bucket. Chosen so that the number of buckets never
 * exceeds the budget `budget` (so every non-empty bucket can keep >= 1 frame).
 */
export function bucketLengthSeconds(durationSec: number, budget: number): number {
  if (budget <= 0 || durationSec <= 0) {
    return MIN_BUCKET_SECONDS;
  }
  return Math.max(MIN_BUCKET_SECONDS, Math.ceil(durationSec / budget));
}

/** Pick `n` items spread evenly over `items` (which must already be ordered). */
function pickEvenly<T>(items: T[], n: number): T[] {
  if (n >= items.length) return [...items];
  if (n <= 0) return [];
  const out: T[] = [];
  for (let i = 0; i < n; i++) {
    out.push(items[Math.floor((i * items.length) / n)]);
  }
  return out;
}

/**
 * Thin `candidates` down to at most `maxFrames` frames.
 *
 * @param candidates - Candidate frames (any order).
 * @param durationSec - Video length in seconds (used only to size buckets).
 * @param maxFrames - Maximum number of frames to keep.
 */
export function thinFrames(
  candidates: FrameCandidate[],
  durationSec: number,
  maxFrames: number
): ThinResult {
  const sorted = [...candidates].sort(byTime);

  if (sorted.length <= maxFrames) {
    return { selected: sorted, thinned: false };
  }

  const safety = sorted.filter((c) => c.isSafety);
  const regular = sorted.filter((c) => !c.isSafety);

  // Degenerate case: the safety frames alone exceed the budget.
  if (safety.length >= maxFrames) {
    return { selected: pickEvenly(safety, maxFrames), thinned: true };
  }

  const budget = maxFrames - safety.length;

  // Effective duration also covers candidates beyond the reported length.
  const lastTime = regular.length > 0 ? regular[regular.length - 1].timeSec : 0;
  const effectiveDuration = Math.max(durationSec, lastTime + 1);
  const bucketSec = bucketLengthSeconds(effectiveDuration, budget);
  const bucketCount = Math.max(1, Math.ceil(effectiveDuration / bucketSec));

  const buckets: FrameCandidate[][] = Array.from({ length: bucketCount }, () => []);
  for (const c of regular) {
    const idx = Math.min(Math.max(Math.floor(c.timeSec / bucketSec), 0), bucketCount - 1);
    buckets[idx].push(c);
  }

  // Water-filling allocation of `budget` frames over the non-empty buckets.
  const nonEmpty = buckets
    .map((items, idx) => ({ idx, count: items.length }))
    .filter((b) => b.count > 0)
    .sort((a, b) => a.count - b.count || a.idx - b.idx);

  const allocation = new Map<number, number>();
  let remaining = budget;
  let left = nonEmpty.length;
  let i = 0;
  for (; i < nonEmpty.length; i++) {
    const share = Math.floor(remaining / left);
    if (nonEmpty[i].count <= share) {
      allocation.set(nonEmpty[i].idx, nonEmpty[i].count);
      remaining -= nonEmpty[i].count;
      left -= 1;
    } else {
      break;
    }
  }
  if (left > 0) {
    const rest = nonEmpty.slice(i).sort((a, b) => a.idx - b.idx);
    const share = Math.floor(remaining / left);
    let extra = remaining - share * left;
    for (const b of rest) {
      const give = share + (extra > 0 ? 1 : 0);
      if (extra > 0) extra -= 1;
      allocation.set(b.idx, give);
    }
  }

  const selectedRegular: FrameCandidate[] = [];
  for (const [idx, n] of allocation) {
    const best = [...buckets[idx]]
      .sort((a, b) => b.score - a.score || a.timeSec - b.timeSec || a.index - b.index)
      .slice(0, n);
    selectedRegular.push(...best);
  }

  const selected = [...safety, ...selectedRegular].sort(byTime);
  return { selected, thinned: selected.length < sorted.length };
}
