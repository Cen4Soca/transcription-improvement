/**
 * Helpers for putting on-screen text into custom language model (CLM) training data
 * (Requirement 12).
 *
 * Amazon Transcribe wants UTF-8 plain text with no formatting characters (such as
 * metadata markers) and no HTML tags, up to 2 GB in total. OCR output can contain
 * control characters or tag-like fragments, so every line is cleaned first.
 *
 * Pure functions — no I/O.
 */

import { DEMONSTRATIVE_SURFACE_PATTERN } from './demonstrative-detection.js';

/** Transcribe accepts at most 2 GB of training text. */
export const MAX_TRAINING_DATA_BYTES = 2_000_000_000;

/** A demonstrative immediately followed by a full-width bracketed note (the demonstrative-resolution form). */
const REFERENCE_ANNOTATION = new RegExp(`(${DEMONSTRATIVE_SURFACE_PATTERN})（[^（）\\r\\n]{1,60}）`, 'g');

/**
 * Remove the annotations added by demonstrative resolution ("これ（売上予測モデル）" -> "これ").
 *
 * The confirmed text keeps the note for readers, but the custom language model is trained on
 * what was actually said. Only a full-width bracket right after a demonstrative is removed;
 * every other bracket is left alone. Idempotent.
 */
export function stripReferenceAnnotations(text: string): string {
  return text.replace(REFERENCE_ANNOTATION, '$1');
}

/**
 * Turn one OCR line into a single clean training line.
 * Returns '' when nothing usable is left.
 */
export function sanitizeTrainingLine(text: string): string {
  return text
    // Control characters (including tabs and line breaks) become spaces.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g, ' ')
    // HTML-like tags are not allowed in training text.
    .replace(/<\/?[A-Za-z][^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Clean the given lines and keep each distinct line once, in first-seen order.
 * Two lines are the same when they are equal after whitespace removal and NFKC
 * normalisation (a different width or spacing is still the same slide text).
 */
export function uniqueTrainingLines(lines: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of lines) {
    const line = sanitizeTrainingLine(raw);
    if (line === '') continue;
    const key = line.normalize('NFKC').replace(/\s/g, '');
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(line);
  }
  return result;
}
