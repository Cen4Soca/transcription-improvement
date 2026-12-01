import { describe, it, expect } from 'vitest';
import { effectiveScreenTextState, staleBeforeIso, STALE_MARGIN_SECONDS } from './screen-text-status.js';

const now = new Date('2026-11-28T12:00:00.000Z');
const TIMEOUT = 3600;
const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000).toISOString();

describe('staleBeforeIso', () => {
  it('is the timeout plus the margin before now', () => {
    expect(STALE_MARGIN_SECONDS).toBe(1800);
    expect(staleBeforeIso(now, TIMEOUT)).toBe('2026-11-28T10:30:00.000Z');
  });
});

describe('effectiveScreenTextState', () => {
  it('passes a recent running state through', () => {
    expect(effectiveScreenTextState({ screenTextStatus: 'IN_PROGRESS', screenTextUpdatedAt: minutesAgo(10) }, now, TIMEOUT))
      .toEqual({ status: 'IN_PROGRESS', errorCode: undefined });
    expect(effectiveScreenTextState({ screenTextStatus: 'PENDING', screenTextUpdatedAt: minutesAgo(89) }, now, TIMEOUT).status)
      .toBe('PENDING');
  });

  it('reports an abandoned PENDING / IN_PROGRESS run as FAILED with a generic code', () => {
    for (const status of ['PENDING', 'IN_PROGRESS'] as const) {
      expect(effectiveScreenTextState({ screenTextStatus: status, screenTextUpdatedAt: minutesAgo(91) }, now, TIMEOUT))
        .toEqual({ status: 'FAILED', errorCode: 'SCREEN_TEXT_EXTRACTION_FAILED' });
    }
  });

  it('never rewrites finished states, however old', () => {
    for (const status of ['COMPLETED', 'FAILED', 'DISABLED'] as const) {
      expect(effectiveScreenTextState({ screenTextStatus: status, screenTextUpdatedAt: minutesAgo(10000), screenTextErrorCode: 'X' }, now, TIMEOUT))
        .toEqual({ status, errorCode: 'X' });
    }
  });

  it('keeps an existing error code and handles missing fields', () => {
    expect(effectiveScreenTextState({ screenTextStatus: 'IN_PROGRESS', screenTextUpdatedAt: minutesAgo(500), screenTextErrorCode: 'SCREEN_TEXT_VIDEO_TOO_LONG' }, now, TIMEOUT).errorCode)
      .toBe('SCREEN_TEXT_VIDEO_TOO_LONG');
    expect(effectiveScreenTextState({}, now, TIMEOUT)).toEqual({ status: undefined, errorCode: undefined });
    // No timestamp: nothing to compare, so the state is trusted.
    expect(effectiveScreenTextState({ screenTextStatus: 'IN_PROGRESS' }, now, TIMEOUT).status).toBe('IN_PROGRESS');
  });
});
