/**
 * Format a time offset (seconds) as a zero-padded string for DynamoDB sort keys.
 * e.g., 1.5 -> "00001.500", 123.456 -> "00123.456".
 *
 * Lexicographic order of the result matches numeric order, so items sorted by
 * SK come back in time order. Used by Segment and ScreenLine keys.
 *
 * The value is rounded to whole milliseconds first and then split, so a value
 * such as 1.9996 becomes "00002.000" (not an over-long "00001.1000").
 */
export function formatStartTimeForSK(startTime: number): string {
  const totalMs = Math.max(0, Math.round(startTime * 1000));
  const intPart = Math.floor(totalMs / 1000);
  const fracPart = totalMs % 1000;
  return `${intPart.toString().padStart(5, '0')}.${fracPart.toString().padStart(3, '0')}`;
}
