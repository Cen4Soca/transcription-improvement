/**
 * Pure helpers for media signed-URL expiry handling (prefetch, swap, recovery).
 */

/** Seconds before expiry at which prefetching a new URL starts. */
export const PREFETCH_LEAD_SECONDS = 60;
/** Remaining seconds at or below which a seek triggers a synchronous refresh. */
export const SEEK_SAFETY_MARGIN_SECONDS = 10;
/** Retry interval (ms) after a failed prefetch. */
export const PREFETCH_RETRY_INTERVAL_MS = 30_000;

/** Seconds until expiry (may be negative). Returns NaN-safe value: invalid dates yield -Infinity. */
export function remainingSeconds(expiresAt: string, nowMs: number): number {
  const expiresMs = Date.parse(expiresAt);
  if (Number.isNaN(expiresMs)) return Number.NEGATIVE_INFINITY;
  return (expiresMs - nowMs) / 1000;
}

/** Delay (ms) before starting prefetch. 0 when remaining is at or below the lead time. */
export function prefetchDelayMs(remainingSec: number): number {
  return Math.max(0, remainingSec - PREFETCH_LEAD_SECONDS) * 1000;
}

export type IdleAction = 'swap' | 'none';

/** Decide whether to swap in a pending URL while idle. Never swaps while playing. */
export function decideIdleAction(input: { isPlaying: boolean; hasPending: boolean }): IdleAction {
  return !input.isPlaying && input.hasPending ? 'swap' : 'none';
}

export type SeekAction = 'swap-pending' | 'refresh-then-swap' | 'seek-only';

/** Decide how to handle a seek request. */
export function decideSeekAction(input: { remainingSec: number; hasPending: boolean }): SeekAction {
  if (input.hasPending) return 'swap-pending';
  if (input.remainingSec <= SEEK_SAFETY_MARGIN_SECONDS) return 'refresh-then-swap';
  return 'seek-only';
}

export type RecoveryState = { attempted: boolean };
export type RecoveryEvent = 'load-error' | 'refresh-failed' | 'metadata-loaded';
export type RecoveryEffect = 'refresh' | 'show-error' | 'none';

/** Load-error recovery transitions. At most one refresh between metadata-loaded events. */
export function recoveryReducer(
  state: RecoveryState,
  event: RecoveryEvent,
): { state: RecoveryState; effect: RecoveryEffect } {
  switch (event) {
    case 'load-error':
      return state.attempted
        ? { state, effect: 'show-error' }
        : { state: { attempted: true }, effect: 'refresh' };
    case 'refresh-failed':
      return { state, effect: 'show-error' };
    case 'metadata-loaded':
      return { state: { attempted: false }, effect: 'none' };
  }
}
