import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { formatStartTimeForSK } from './format-start-time.js';

describe('formatStartTimeForSK', () => {
  it('pads the integer part to 5 digits and the fraction to 3 digits', () => {
    expect(formatStartTimeForSK(0)).toBe('00000.000');
    expect(formatStartTimeForSK(1.5)).toBe('00001.500');
    expect(formatStartTimeForSK(123.456)).toBe('00123.456');
    expect(formatStartTimeForSK(99999.999)).toBe('99999.999');
  });

  it('carries into the integer part instead of overflowing the fraction', () => {
    expect(formatStartTimeForSK(1.9996)).toBe('00002.000');
    expect(formatStartTimeForSK(59.9999)).toBe('00060.000');
  });

  it('formats ffmpeg-style times such as 103.6', () => {
    expect(formatStartTimeForSK(103.6)).toBe('00103.600');
  });

  it('clamps negative values to zero', () => {
    expect(formatStartTimeForSK(-1)).toBe('00000.000');
  });

  it('keeps lexicographic order equal to numeric order', () => {
    fc.assert(
      fc.property(
        fc.array(fc.double({ min: 0, max: 99999, noNaN: true }), { minLength: 2, maxLength: 30 }),
        (times) => {
          const byNumber = [...times].sort((a, b) => a - b).map(formatStartTimeForSK);
          const byString = [...times].map(formatStartTimeForSK).sort();
          return JSON.stringify(byNumber) === JSON.stringify(byString);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('always yields a fixed-width string', () => {
    fc.assert(
      fc.property(fc.double({ min: 0, max: 99999, noNaN: true }), (t) => {
        return /^\d{5}\.\d{3}$/.test(formatStartTimeForSK(t));
      }),
      { numRuns: 100 }
    );
  });
});
