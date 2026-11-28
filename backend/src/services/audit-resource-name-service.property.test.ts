import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fc from 'fast-check';

vi.mock('../repositories/session-repository.js', () => ({ getSessionById: vi.fn() }));
vi.mock('../repositories/team-repository.js', () => ({ getTeamById: vi.fn() }));
vi.mock('../repositories/user-repository.js', () => ({ getUserById: vi.fn() }));
vi.mock('../repositories/language-model-repository.js', () => ({ getModel: vi.fn() }));

import { resolveResourceName } from './audit-resource-name-service.js';

const contextArb = fc.record({
  operationType: fc.string(),
  resourceType: fc.string(),
  resourceId: fc.string(),
});

/** Anything a lookup might throw: Error instances, strings, numbers, objects, null, undefined. */
const thrownArb = fc.oneof(
  fc.string().map((m) => new Error(m)),
  fc.string(),
  fc.integer(),
  fc.constant(null),
  fc.constant(undefined),
  fc.object()
);

describe('Feature: audit-log-resource-display, Property 9: 名前取得の失敗は名前の省略に変換される', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /**
   * **Validates: Requirements 5.11, 5.12**
   * A throwing lookup never rejects and resolves to undefined.
   */
  it('resolves to undefined and never rejects when the lookup throws', async () => {
    await fc.assert(
      fc.asyncProperty(contextArb, thrownArb, async (ctx, thrown) => {
        const result = await resolveResourceName(ctx, async () => {
          throw thrown;
        });
        expect(result).toBeUndefined();
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Validates: Requirements 5.11, 5.12**
   * A synchronously-throwing lookup is also converted to undefined.
   */
  it('resolves to undefined when the lookup throws synchronously', async () => {
    await fc.assert(
      fc.asyncProperty(contextArb, thrownArb, async (ctx, thrown) => {
        const result = await resolveResourceName(ctx, (() => {
          throw thrown;
        }) as () => Promise<string | undefined>);
        expect(result).toBeUndefined();
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Validates: Requirements 5.11, 5.12**
   * An undefined lookup result (resource not found) yields undefined.
   */
  it('returns undefined when the lookup returns undefined', async () => {
    await fc.assert(
      fc.asyncProperty(contextArb, async (ctx) => {
        const result = await resolveResourceName(ctx, async () => undefined);
        expect(result).toBeUndefined();
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Validates: Requirements 5.11, 5.12**
   * A string result is returned unchanged.
   */
  it('returns the string produced by the lookup', async () => {
    await fc.assert(
      fc.asyncProperty(contextArb, fc.string(), async (ctx, name) => {
        const result = await resolveResourceName(ctx, async () => name);
        expect(result).toBe(name);
      }),
      { numRuns: 100 }
    );
  });
});
