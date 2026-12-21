import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import {
  prefetchDelayMs,
  decideIdleAction,
  decideSeekAction,
  recoveryReducer,
  type RecoveryEvent,
  type RecoveryState,
} from './media-url-expiry';

const remaining = fc.double({ min: -1e6, max: 1e6, noNaN: true });

describe('Feature: media-url-expiry-refresh, Property 1: prefetch delay', () => {
  /**
   * **Validates: Requirements 2.1, 3.5**
   * Delay is 0 for r<=60, (r-60)*1000 otherwise, and monotonically non-decreasing.
   */
  it('matches the formula and is monotonic', () => {
    fc.assert(
      fc.property(remaining, remaining, (a, b) => {
        const expected = (r: number) => (r <= 60 ? 0 : (r - 60) * 1000);
        expect(prefetchDelayMs(a)).toBe(expected(a));
        const [lo, hi] = a <= b ? [a, b] : [b, a];
        expect(prefetchDelayMs(lo)).toBeLessThanOrEqual(prefetchDelayMs(hi));
      }),
      { numRuns: 100 },
    );
  });
});

describe('Feature: media-url-expiry-refresh, Property 2: no swap while playing', () => {
  /**
   * **Validates: Requirements 2.2, 2.5**
   * Swap only when not playing and a pending URL exists.
   */
  it('swaps only when idle with a pending URL', () => {
    fc.assert(
      fc.property(fc.boolean(), fc.boolean(), (isPlaying, hasPending) => {
        const action = decideIdleAction({ isPlaying, hasPending });
        if (isPlaying) expect(action).toBe('none');
        expect(action === 'swap').toBe(!isPlaying && hasPending);
      }),
      { numRuns: 100 },
    );
  });
});

describe('Feature: media-url-expiry-refresh, Property 3: seek decision', () => {
  /**
   * **Validates: Requirements 2.3, 2.4**
   * Seek action is uniquely determined by pending state and remaining seconds.
   */
  it('decides swap-pending / refresh-then-swap / seek-only', () => {
    fc.assert(
      fc.property(remaining, fc.boolean(), (remainingSec, hasPending) => {
        const action = decideSeekAction({ remainingSec, hasPending });
        if (hasPending) expect(action).toBe('swap-pending');
        else if (remainingSec <= 10) expect(action).toBe('refresh-then-swap');
        else expect(action).toBe('seek-only');
      }),
      { numRuns: 100 },
    );
  });
});

describe('Feature: media-url-expiry-refresh, Property 4: at most one refresh per load', () => {
  /**
   * **Validates: Requirements 2.8, 2.9, 2.10**
   * Between metadata-loaded events there is at most one 'refresh', and the first
   * load-error after metadata-loaded always yields 'refresh'.
   */
  it('limits refresh to once between metadata-loaded events', () => {
    const events = fc.array(
      fc.constantFrom<RecoveryEvent>('load-error', 'refresh-failed', 'metadata-loaded'),
      { maxLength: 50 },
    );
    fc.assert(
      fc.property(events, (seq) => {
        let state: RecoveryState = { attempted: false };
        let refreshes = 0;
        let firstErrorSinceLoad = true;
        for (const ev of seq) {
          const res = recoveryReducer(state, ev);
          state = res.state;
          if (ev === 'metadata-loaded') {
            refreshes = 0;
            firstErrorSinceLoad = true;
          } else if (ev === 'load-error') {
            if (firstErrorSinceLoad) {
              expect(res.effect).toBe('refresh');
              firstErrorSinceLoad = false;
            }
          }
          if (res.effect === 'refresh') refreshes++;
          expect(refreshes).toBeLessThanOrEqual(1);
        }
      }),
      { numRuns: 100 },
    );
  });
});
