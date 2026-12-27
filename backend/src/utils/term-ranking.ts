/**
 * Priority of a screen-term candidate relative to the session transcript
 * (Requirement 8.12).
 *
 *  HIGH   - a similar-but-different spelling exists in the transcript (likely a
 *           misrecognition worth fixing), OR the term appears in two or more
 *           display intervals on screen.
 *  MEDIUM - the term already appears verbatim in the transcript.
 *  LOW    - neither the term nor a similar spelling appears in the transcript.
 *
 * Similar spelling = a transcript substring within 25% edit distance of the
 * term (terms shorter than 3 characters are not fuzzy-matched to avoid noise).
 * The search uses Sellers' approximate substring DP, O(|text| x |term|), so it
 * stays cheap for a few hundred segments and ~100 terms.
 *
 * Pure functions — no I/O.
 */

export type TermPriority = 'HIGH' | 'MEDIUM' | 'LOW';

/** Fraction of the term length that may differ for a "similar spelling". */
const MAX_DISTANCE_RATIO = 0.25;

/** Terms shorter than this are only matched exactly. */
const MIN_FUZZY_LENGTH = 3;

/** NFKC-normalise, lower-case and remove whitespace so spellings compare fairly. */
export function normalizeForMatch(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/\s/g, '');
}

/**
 * Smallest edit distance between `term` and ANY substring of `text`
 * (Sellers' algorithm). Both arguments should already be normalised.
 * Returns term.length when `text` is empty.
 */
export function minSubstringEditDistance(term: string, text: string): number {
  const m = term.length;
  if (m === 0) return 0;
  if (text.length === 0) return m;

  // Compare by code points so surrogate pairs count as one character.
  const t = Array.from(term);
  const s = Array.from(text);
  const len = t.length;

  // column[i] = distance between t[0..i) and the best substring ending at the current text position.
  let column = Array.from({ length: len + 1 }, (_, i) => i);
  let best = len;

  for (let j = 0; j < s.length; j++) {
    const next = new Array<number>(len + 1);
    next[0] = 0; // a match may start anywhere in the text
    for (let i = 1; i <= len; i++) {
      const cost = t[i - 1] === s[j] ? 0 : 1;
      next[i] = Math.min(column[i - 1] + cost, column[i] + 1, next[i - 1] + 1);
    }
    if (next[len] < best) {
      best = next[len];
      if (best === 0) return 0;
    }
    column = next;
  }
  return best;
}

/** Maximum allowed distance for a "similar spelling" of a term of `length` characters. */
function maxFuzzyDistance(length: number): number {
  return Math.max(1, Math.floor(length * MAX_DISTANCE_RATIO));
}

/**
 * Rank one term against the transcript text.
 *
 * @param term - The candidate term as extracted from the screen.
 * @param intervalCount - Number of distinct display intervals the term appears in.
 * @param transcriptText - The session's transcript (any whitespace/case).
 */
export function rankTerm(term: string, intervalCount: number, transcriptText: string): TermPriority {
  const normTerm = normalizeForMatch(term);
  const normText = normalizeForMatch(transcriptText);
  return rankNormalizedTerm(normTerm, intervalCount, normText).priority;
}

interface RankResult {
  priority: TermPriority;
  /** A similar but different spelling is in the transcript (a likely misrecognition). */
  similarSpelling: boolean;
}

function rankNormalizedTerm(normTerm: string, intervalCount: number, normText: string): RankResult {
  const exact = normTerm.length > 0 && normText.includes(normTerm);

  let similar = false;
  if (!exact && Array.from(normTerm).length >= MIN_FUZZY_LENGTH) {
    const distance = minSubstringEditDistance(normTerm, normText);
    similar = distance > 0 && distance <= maxFuzzyDistance(Array.from(normTerm).length);
  }

  const similarSpelling = similar && !exact;
  if (similarSpelling || intervalCount >= 2) return { priority: 'HIGH', similarSpelling };
  if (exact) return { priority: 'MEDIUM', similarSpelling };
  return { priority: 'LOW', similarSpelling };
}

export interface RankableTerm {
  term: string;
  intervalCount: number;
}

export interface RankedTerm<T extends RankableTerm> {
  item: T;
  priority: TermPriority;
  /**
   * True when HIGH comes from a similar but different spelling in the transcript (a likely
   * misrecognition), as opposed to the term only appearing in several display intervals.
   */
  similarSpelling: boolean;
}

const PRIORITY_ORDER: Record<TermPriority, number> = { HIGH: 0, MEDIUM: 1, LOW: 2 };

/**
 * Rank many terms against one transcript (the transcript is normalised once).
 * Result order: HIGH, MEDIUM, LOW; then more display intervals first; then by term.
 */
export function rankTerms<T extends RankableTerm>(
  terms: T[],
  transcriptText: string
): RankedTerm<T>[] {
  const normText = normalizeForMatch(transcriptText);
  return terms
    .map((item) => ({
      item,
      ...rankNormalizedTerm(normalizeForMatch(item.term), item.intervalCount, normText),
    }))
    .sort(
      (a, b) =>
        PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] ||
        b.item.intervalCount - a.item.intervalCount ||
        a.item.term.localeCompare(b.item.term)
    );
}
