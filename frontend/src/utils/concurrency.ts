/** Number of in-flight requests used when deleting many segments at once. */
export const BULK_REQUEST_CONCURRENCY = 5;

/**
 * Map `items` through an async function while keeping at most `limit` calls in
 * flight. Result order matches input order.
 *
 * Unlike Promise.all, a failing item must not abort the others: `fn` is expected
 * to resolve to a value describing success or failure (it should not throw).
 * If it does throw, the error is propagated after all workers stop.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  fn: (item: T, index: number) => Promise<R>,
  limit: number = BULK_REQUEST_CONCURRENCY
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function worker(): Promise<void> {
    for (;;) {
      const index = nextIndex++;
      if (index >= items.length) {
        return;
      }
      results[index] = await fn(items[index] as T, index);
    }
  }

  const workerCount = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}
