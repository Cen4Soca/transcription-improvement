import { describe, it, expect } from 'vitest';
import { isOutdatedSegmentError } from './segment-errors';

describe('isOutdatedSegmentError', () => {
  it.each(['SEGMENT_ALREADY_SPLIT', 'SEGMENT_NOT_FOUND', 'SEGMENT_SPLIT_NOT_ALLOWED', 'SEGMENT_NOT_SPLIT'])(
    'treats %s as an outdated segment list',
    (errorCode) => {
      expect(isOutdatedSegmentError({ errorCode })).toBe(true);
    }
  );

  it('ignores other and missing codes', () => {
    expect(isOutdatedSegmentError({ errorCode: 'SEGMENT_SPLIT_HAS_CORRECTIONS' })).toBe(false);
    expect(isOutdatedSegmentError({})).toBe(false);
  });
});
