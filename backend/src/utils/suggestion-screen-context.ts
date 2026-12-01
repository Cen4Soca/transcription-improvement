/**
 * Pure helpers that build the screen-text and glossary sections of the Bedrock
 * suggestion prompt (design.md §10, Requirements 6.1-6.7).
 *
 * No I/O. Callers fetch ScreenLines / GlossaryTerms (already scoped to the
 * session's EligibleTeams) and pass them in.
 */
import type { GlossaryTerm, ScreenLine } from '../types/screen-text.js';
import { rankTerms } from './term-ranking.js';

export interface TimeRange {
  start: number;
  end: number;
}

/** Collapse whitespace/newlines so a user-supplied string stays on one prompt line. */
export function toSingleLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Seconds between a line's display interval and the segment (0 when they overlap). */
function distanceToSegment(line: ScreenLine, segment: TimeRange): number {
  return Math.max(0, line.startSec - segment.end, segment.start - line.endSec);
}

/**
 * Select the ScreenLines shown around a segment.
 *
 * - A line qualifies when its display interval overlaps
 *   [segment.start - padding, segment.end + padding] (Requirement 6.1).
 * - Closest lines are taken first (Requirement 6.3); a line that would exceed
 *   `maxChars` is skipped so a long line cannot starve shorter, closer ones.
 * - Identical text is included once.
 * - The result is ordered by display start time (Requirement 6.4).
 */
export function selectScreenLines(
  lines: readonly ScreenLine[],
  segment: TimeRange,
  paddingSeconds: number,
  maxChars: number
): ScreenLine[] {
  const windowStart = segment.start - paddingSeconds;
  const windowEnd = segment.end + paddingSeconds;

  const candidates = lines
    .filter((line) => line.startSec < windowEnd && line.endSec > windowStart)
    .sort(
      (a, b) =>
        distanceToSegment(a, segment) - distanceToSegment(b, segment) ||
        a.startSec - b.startSec ||
        a.text.localeCompare(b.text)
    );

  const seen = new Set<string>();
  const selected: ScreenLine[] = [];
  let total = 0;
  for (const line of candidates) {
    const text = toSingleLine(line.text);
    if (text === '' || seen.has(line.textKey)) continue;
    // +1 for the line break that joins the lines.
    const cost = Array.from(text).length + 1;
    if (total + cost > maxChars) continue;
    seen.add(line.textKey);
    selected.push(line);
    total += cost;
  }

  return selected.sort((a, b) => a.startSec - b.startSec || a.text.localeCompare(b.text));
}

/**
 * Select the glossary terms to show (Requirements 6.5, 6.6).
 *
 * Terms that appear (exactly or in a close spelling) in `relevantText` come
 * first, because those are the ones the model may need to correct to. The rest
 * are added newest-updated first. At most `maxTerms` are returned.
 */
export function selectGlossaryTerms(
  terms: readonly GlossaryTerm[],
  relevantText: string,
  maxTerms: number
): GlossaryTerm[] {
  if (terms.length === 0 || maxTerms <= 0) return [];

  // intervalCount 0: only the text match decides relevance here.
  const ranked = rankTerms(
    terms.map((glossaryTerm) => ({ term: glossaryTerm.term, intervalCount: 0, glossaryTerm })),
    relevantText
  );
  const relevant = ranked.filter((entry) => entry.priority !== 'LOW').map((entry) => entry.item.glossaryTerm);
  const others = ranked
    .filter((entry) => entry.priority === 'LOW')
    .map((entry) => entry.item.glossaryTerm)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.term.localeCompare(b.term));

  return [...relevant, ...others].slice(0, maxTerms);
}

/** Prompt section for on-screen text. Empty string when there are no lines. */
export function buildScreenTextSection(lines: readonly ScreenLine[]): string {
  const texts = lines.map((line) => toSingleLine(line.text)).filter((text) => text !== '');
  if (texts.length === 0) return '';
  return [
    '画面に表示されていた文字（共有スライドなど。アプリケーションのメニューなど、UIの文言は無視する）:',
    ...texts.map((text) => `- ${text}`),
  ].join('\n');
}

/** Prompt section for glossary terms. Empty string when there are no terms. */
export function buildGlossarySection(terms: readonly GlossaryTerm[]): string {
  const rows = terms
    .map((glossaryTerm) => {
      const term = toSingleLine(glossaryTerm.term);
      if (term === '') return '';
      const reading = glossaryTerm.reading ? toSingleLine(glossaryTerm.reading) : '';
      return reading ? `- ${term}（読み: ${reading}）` : `- ${term}`;
    })
    .filter((row) => row !== '');
  if (rows.length === 0) return '';
  return [
    '用語集（正しい表記。文字起こしが用語集の語と似ているが違うときは、用語集の表記に直す）:',
    ...rows,
  ].join('\n');
}
