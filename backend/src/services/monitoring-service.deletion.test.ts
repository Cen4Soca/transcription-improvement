import { describe, it, expect } from 'vitest';
import { countCorrectedSegments } from './monitoring-service.js';

describe('countCorrectedSegments with DELETE corrections', () => {
  const ids = new Set(['s1', 's2', 's3']);

  it('counts a DELETE correction as a reviewed segment', () => {
    const count = countCorrectedSegments(
      [
        { segmentId: 's1', correctionType: 'DELETE' },
        { segmentId: 's2', correctionType: 'TEXT' },
      ],
      ids
    );
    expect(count).toBe(2);
  });

  it('counts a segment once even with both TEXT and DELETE corrections', () => {
    const count = countCorrectedSegments(
      [
        { segmentId: 's1', correctionType: 'DELETE' },
        { segmentId: 's1', correctionType: 'TEXT' },
      ],
      ids
    );
    expect(count).toBe(1);
  });

  it('does not count speaker corrections', () => {
    const count = countCorrectedSegments(
      [
        { segmentId: 's1', correctionType: 'SPEAKER' },
        { segmentId: 's2', correctionType: 'SPEAKER_RENAME' },
      ],
      ids
    );
    expect(count).toBe(0);
  });

  it('ignores corrections for segments outside the review scope (e.g. confirmed-deleted)', () => {
    const count = countCorrectedSegments([{ segmentId: 'gone', correctionType: 'DELETE' }], ids);
    expect(count).toBe(0);
  });
});
