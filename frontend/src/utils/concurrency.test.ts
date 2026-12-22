import { describe, it, expect } from 'vitest';
import { mapWithConcurrency } from './concurrency';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('mapWithConcurrency', () => {
  it('returns results in input order', async () => {
    const result = await mapWithConcurrency([30, 5, 15], async (ms, i) => {
      await sleep(ms);
      return i;
    }, 2);
    expect(result).toEqual([0, 1, 2]);
  });

  it('never runs more than the limit in parallel', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    await mapWithConcurrency(Array.from({ length: 20 }, (_, i) => i), async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await sleep(2);
      inFlight -= 1;
    }, 5);
    expect(maxInFlight).toBe(5);
  });

  it('handles an empty list', async () => {
    await expect(mapWithConcurrency([], async () => 1, 5)).resolves.toEqual([]);
  });

  it('keeps going when callers report failures as values', async () => {
    const result = await mapWithConcurrency([1, 2, 3, 4], async (n) => ({ n, ok: n % 2 === 0 }), 2);
    expect(result.map((r) => r.ok)).toEqual([false, true, false, true]);
  });
});
