/**
 * Decide whether a term candidate is a "general" term: one the model already knows well, so
 * approving it into a glossary adds little. The review screen folds such candidates away.
 *
 * The score (familiarity, 1..5) is the model's own rating of how well it knows the term with the
 * meaning it has in this context; the rubric lives in the extraction prompt. The thresholds come
 * from the configuration, so they can change without re-extracting.
 *
 * Pure functions — no I/O.
 */
import type { TermPriority } from './term-ranking.js';

export interface GeneralTermThresholds {
  /** Score needed for a normal-length term. */
  minFamiliarity: number;
  /** Score needed for a short term (at most `shortMaxChars` characters). */
  shortMinFamiliarity: number;
  shortMaxChars: number;
}

/** Parse the score the model returned: an integer 1..5, otherwise undefined. */
export function parseFamiliarity(value: unknown): number | undefined {
  const n = typeof value === 'string' ? Number(value.trim()) : value;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 5) return undefined;
  return n;
}

/**
 * True when the candidate should be folded away as a general term.
 *
 * - No score -> false (nothing is hidden on a guess).
 * - HIGH priority -> false: a similar but different spelling in the transcript is a likely
 *   misrecognition, which is exactly what a glossary entry helps to fix.
 * - A term the reviewer has already edited -> false (they have touched it).
 * - Short terms need the higher score (abbreviations can mean something else here).
 */
export function isGeneralTerm(
  term: { text: string; familiarity?: number; edited?: boolean },
  priority: TermPriority,
  thresholds: GeneralTermThresholds
): boolean {
  if (term.familiarity === undefined || term.edited) return false;
  if (priority === 'HIGH') return false;
  const short = Array.from(term.text).length <= thresholds.shortMaxChars;
  const needed = short ? thresholds.shortMinFamiliarity : thresholds.minFamiliarity;
  return term.familiarity >= needed;
}
