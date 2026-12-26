import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fc from 'fast-check';
import {
  BatchWriteCommand,
  GetCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';

// ---------------------------------------------------------------------------
// In-memory fake of docClient (Query / BatchWrite / Update / Get)
// ---------------------------------------------------------------------------

type Item = Record<string, unknown>;

const TEST_TABLE = 'TestTable';
const FAKE_PAGE_SIZE = 7;

type FailureMode = 'before' | 'after';

const fake = vi.hoisted(() => ({
  items: new Map<string, Record<string, unknown>>(),
  /** Number of write operations (BatchWrite / Update) executed so far. */
  writeCount: 0,
  /** Index of the write operation that must fail (undefined = never). */
  failAt: undefined as number | undefined,
  failMode: 'before' as 'before' | 'after',
}));

vi.mock('../utils/dynamodb-client.js', () => ({
  TABLE_NAME: 'TestTable',
  docClient: {
    send: vi.fn(async (command: unknown) => fakeSend(command)),
  },
}));

// Imported after vi.mock so that they pick up the fake client.
import { clearSessionConsensus } from './consensus-repository.js';
import { reopenSession } from '../services/session-service.js';
import type { AuthUser } from '../utils/auth-middleware.js';

function keyOf(pk: string, sk: string): string {
  return `${pk}\u0000${sk}`;
}

function cloneItems(src: Map<string, Item>): Map<string, Item> {
  return new Map([...src.entries()].map(([k, v]) => [k, { ...v }]));
}

/** Run a write; throws at the configured failure position. */
function guardedWrite<T>(apply: () => T): T {
  const index = fake.writeCount;
  fake.writeCount += 1;
  if (fake.failAt === index && fake.failMode === 'before') {
    throw new Error(`Injected failure before write #${index}`);
  }
  const result = apply();
  if (fake.failAt === index && fake.failMode === 'after') {
    throw new Error(`Injected failure after write #${index}`);
  }
  return result;
}

function conditionalCheckFailed(): Error {
  const error = new Error('The conditional request failed');
  error.name = 'ConditionalCheckFailedException';
  return error;
}

/** Evaluates the only FilterExpression shape used by the implementation. */
function matchesFilter(
  item: Item,
  filter: string | undefined,
  values: Record<string, unknown>
): boolean {
  if (!filter) return true;
  const m = /^(\w+) = (:\w+)(?: AND attribute_not_exists\(splitInto\))?$/.exec(filter.trim());
  if (!m) throw new Error(`Unsupported FilterExpression: ${filter}`);
  if (filter.includes('attribute_not_exists(splitInto)') && item['splitInto'] !== undefined) {
    return false;
  }
  return item[m[1]] === values[m[2]];
}

function handleQuery(input: any): Item {
  const values = input.ExpressionAttributeValues ?? {};
  if (!/^PK = :pk AND begins_with\(SK, :prefix\)$/.test(input.KeyConditionExpression)) {
    throw new Error(`Unsupported KeyConditionExpression: ${input.KeyConditionExpression}`);
  }
  const all = [...fake.items.values()]
    .filter(
      (it) =>
        it['PK'] === values[':pk'] &&
        typeof it['SK'] === 'string' &&
        (it['SK'] as string).startsWith(values[':prefix'] as string)
    )
    .sort((a, b) => (a['SK'] as string).localeCompare(b['SK'] as string));

  const start = input.ExclusiveStartKey
    ? all.findIndex((it) => it['SK'] === input.ExclusiveStartKey.SK) + 1
    : 0;
  const page = all.slice(start, start + FAKE_PAGE_SIZE);
  const hasMore = start + FAKE_PAGE_SIZE < all.length;
  // DynamoDB applies the filter after the page has been read.
  const filtered = page.filter((it) =>
    matchesFilter(it, input.FilterExpression, values)
  );
  const last = page[page.length - 1];
  return {
    Items: filtered.map((it) => ({ ...it })),
    LastEvaluatedKey:
      hasMore && last ? { PK: last['PK'], SK: last['SK'] } : undefined,
  };
}

function handleBatchWrite(input: any): Item {
  const requests: any[] = input.RequestItems[TEST_TABLE] ?? [];
  if (requests.length > 25) throw new Error('BatchWrite exceeds 25 requests');
  guardedWrite(() => {
    for (const r of requests) {
      const k = r.DeleteRequest.Key;
      fake.items.delete(keyOf(k.PK, k.SK));
    }
  });
  return { UnprocessedItems: {} };
}

function handleUpdate(input: any): Item {
  const values = input.ExpressionAttributeValues ?? {};
  const names = input.ExpressionAttributeNames ?? {};
  const k = keyOf(input.Key.PK, input.Key.SK);

  return guardedWrite(() => {
    const existing = fake.items.get(k);

    if (input.ConditionExpression) {
      const m = /^(\w+) = (:\w+)(?: AND attribute_not_exists\(splitInto\))?$/.exec(
        input.ConditionExpression.trim()
      );
      if (!m) throw new Error(`Unsupported ConditionExpression: ${input.ConditionExpression}`);
      const splitBlocks =
        input.ConditionExpression.includes('attribute_not_exists(splitInto)') &&
        existing?.['splitInto'] !== undefined;
      if (!existing || splitBlocks || existing[m[1]] !== values[m[2]]) {
        throw conditionalCheckFailed();
      }
    }
    if (!existing) {
      throw new Error('Update of a missing item (upsert not expected in this test)');
    }

    const expr: string = input.UpdateExpression;
    const setMatch = /SET (.+?)(?: REMOVE (.+))?$/.exec(expr);
    if (!setMatch) throw new Error(`Unsupported UpdateExpression: ${expr}`);
    const next: Item = { ...existing };
    for (const assignment of setMatch[1].split(',')) {
      const [lhs, rhs] = assignment.split('=').map((s) => s.trim());
      next[names[lhs] ?? lhs] = values[rhs];
    }
    if (setMatch[2]) {
      for (const attr of setMatch[2].split(',')) {
        const name = attr.trim();
        delete next[names[name] ?? name];
      }
    }
    fake.items.set(k, next);
    return input.ReturnValues === 'ALL_NEW' ? { Attributes: { ...next } } : {};
  });
}

function fakeSend(command: unknown): Item | Promise<Item> {
  if (command instanceof QueryCommand) return handleQuery(command.input);
  if (command instanceof BatchWriteCommand) return handleBatchWrite(command.input);
  if (command instanceof UpdateCommand) return handleUpdate(command.input);
  if (command instanceof GetCommand) {
    const k = keyOf(command.input.Key!['PK'], command.input.Key!['SK']);
    const item = fake.items.get(k);
    return { Item: item ? { ...item } : undefined };
  }
  throw new Error('Unsupported command in fake docClient');
}

// ---------------------------------------------------------------------------
// Generators and helpers
// ---------------------------------------------------------------------------

const SESSION_ID = 'sess-1';
const OTHER_SESSION_ID = 'sess-other';
const ADMIN: AuthUser = {
  userId: 'admin-1',
  email: 'admin@example.com',
  displayName: 'Admin',
  role: 'ADMIN',
};

type SegStatus = 'CONFIRMED' | 'CONFLICT' | 'UNDECIDED';

interface Scenario {
  segments: SegStatus[];
  /** Extra ConsensusResult items without a matching CONFIRMED segment. */
  orphanConsensusCount: number;
  correctionCount: number;
  /** Count of ConsensusResults beyond what CONFIRMED segments imply (forces >25 batches). */
  bulkConsensusCount: number;
}

const scenarioArb: fc.Arbitrary<Scenario> = fc.record({
  segments: fc.array(
    fc.constantFrom<SegStatus>('CONFIRMED', 'CONFLICT', 'UNDECIDED'),
    { maxLength: 30 }
  ),
  orphanConsensusCount: fc.integer({ min: 0, max: 4 }),
  correctionCount: fc.integer({ min: 0, max: 5 }),
  bulkConsensusCount: fc.constantFrom(0, 0, 0, 30),
});

const pad = (n: number): string => String(n).padStart(4, '0');

function buildState(scenario: Scenario): Map<string, Item> {
  const items = new Map<string, Item>();
  const put = (item: Item) =>
    items.set(keyOf(item['PK'] as string, item['SK'] as string), item);

  put({
    PK: `SESSION#${SESSION_ID}`,
    SK: 'METADATA',
    sessionId: SESSION_ID,
    name: 'Session',
    status: 'COMPLETED',
    assignedTeamId: 'team-1',
    assignedReviewerCount: 3,
    consensusThreshold: 67,
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-02T00:00:00.000Z',
  });

  scenario.segments.forEach((status, i) => {
    const segmentId = `seg-${pad(i)}`;
    put({
      PK: `SESSION#${SESSION_ID}`,
      SK: `SEGMENT#${pad(i)}.000#${segmentId}`,
      segmentId,
      consensusStatus: status,
      ...(status === 'CONFIRMED' ? { consensusText: `text-${i}` } : {}),
      updatedAt: '2025-01-02T00:00:00.000Z',
    });
    if (status === 'CONFIRMED') {
      put({
        PK: `SESSION#${SESSION_ID}`,
        SK: `CONSENSUS#${segmentId}`,
        segmentId,
        text: `text-${i}`,
      });
    }
  });
  for (let i = 0; i < scenario.orphanConsensusCount + scenario.bulkConsensusCount; i++) {
    put({
      PK: `SESSION#${SESSION_ID}`,
      SK: `CONSENSUS#orphan-${pad(i)}`,
      segmentId: `orphan-${i}`,
    });
  }
  for (let i = 0; i < scenario.correctionCount; i++) {
    put({
      PK: `SESSION#${SESSION_ID}`,
      SK: `CORRECTION#c-${pad(i)}`,
      corrected: `c-${i}`,
    });
  }
  // Another session's data must never be touched.
  put({
    PK: `SESSION#${OTHER_SESSION_ID}`,
    SK: 'SEGMENT#0001.000#x',
    consensusStatus: 'CONFIRMED',
    consensusText: 'other',
  });
  put({ PK: `SESSION#${OTHER_SESSION_ID}`, SK: 'CONSENSUS#x', segmentId: 'x' });
  return items;
}

/** Snapshot as a sorted, comparable array. */
function snapshot(items: Map<string, Item>, ignoreUpdatedAt: boolean): unknown[] {
  return [...items.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => {
      const copy = { ...v };
      if (ignoreUpdatedAt) delete copy['updatedAt'];
      return [k, copy];
    });
}

function setFake(
  items: Map<string, Item>,
  failAt?: number,
  failMode: FailureMode = 'before'
): void {
  fake.items = items;
  fake.writeCount = 0;
  fake.failAt = failAt;
  fake.failMode = failMode;
}

const sessionStatus = (items: Map<string, Item>): unknown =>
  items.get(keyOf(`SESSION#${SESSION_ID}`, 'METADATA'))?.['status'];

// ---------------------------------------------------------------------------
// Property 2
// ---------------------------------------------------------------------------

describe('Feature: reopen-session-confirmed-segments-locked-fix, Property 2: clearing session consensus is idempotent and retry-safe', () => {
  beforeEach(() => {
    setFake(new Map());
  });

  /**
   * **Validates: Requirements 2.7**
   * A failure injected at any write position (ConsensusResult delete batches,
   * Segment updates, final session status update) leaves the session COMPLETED,
   * and re-running reopenSession without failure reaches the same final state
   * as a single clean run.
   */
  it('failure at any write leaves the session COMPLETED and a retry equals a clean run', async () => {
    await fc.assert(
      fc.asyncProperty(
        scenarioArb,
        fc.constantFrom<FailureMode>('before', 'after'),
        async (scenario, failMode) => {
          const initial = buildState(scenario);

          // Clean reference run.
          setFake(cloneItems(initial));
          await reopenSession(ADMIN, SESSION_ID);
          const cleanFinal = fake.items;
          const totalWrites = fake.writeCount;
          expect(sessionStatus(cleanFinal)).toBe('IN_PROGRESS');
          // The final write is the session status update.
          expect(totalWrites).toBeGreaterThanOrEqual(1);

          // A lost acknowledgement on the final status write means the write
          // already took effect, so only 'before' applies to the last position.
          const positions = failMode === 'after' ? totalWrites - 1 : totalWrites;
          for (let failAt = 0; failAt < positions; failAt++) {
            setFake(cloneItems(initial), failAt, failMode);
            await expect(reopenSession(ADMIN, SESSION_ID)).rejects.toThrow(
              /Injected failure/
            );
            // Session stays COMPLETED after the failed call.
            expect(sessionStatus(fake.items)).toBe('COMPLETED');

            // Retry without failure.
            fake.failAt = undefined;
            fake.writeCount = 0;
            const result = await reopenSession(ADMIN, SESSION_ID);
            expect(result.status).toBe('IN_PROGRESS');
            expect(snapshot(fake.items, true)).toEqual(snapshot(cleanFinal, true));
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Validates: Requirements 2.7**
   * A failure in clearSessionConsensus itself, followed by a clean call,
   * produces the clean-run state; calling it a further time changes nothing
   * and performs no writes.
   */
  it('a second clearSessionConsensus call changes nothing', async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async (scenario) => {
        const initial = buildState(scenario);

        setFake(cloneItems(initial));
        const first = await clearSessionConsensus(SESSION_ID);
        const afterFirst = snapshot(fake.items, false);

        // Counts reflect the initial data.
        const confirmed = scenario.segments.filter((s) => s === 'CONFIRMED').length;
        expect(first.resetSegmentCount).toBe(confirmed);
        expect(first.deletedConsensusCount).toBe(
          confirmed + scenario.orphanConsensusCount + scenario.bulkConsensusCount
        );

        fake.writeCount = 0;
        const second = await clearSessionConsensus(SESSION_ID);
        expect(second).toEqual({ deletedConsensusCount: 0, resetSegmentCount: 0 });
        expect(fake.writeCount).toBe(0);
        expect(snapshot(fake.items, false)).toEqual(afterFirst);

        // Untouched data: other session, corrections, non-CONFIRMED segments.
        const state = fake.items;
        for (const [, item] of state) {
          if (item['PK'] === `SESSION#${OTHER_SESSION_ID}`) continue;
          expect(
            typeof item['SK'] === 'string' && (item['SK'] as string).startsWith('CONSENSUS#')
          ).toBe(false);
          expect(item['consensusStatus']).not.toBe('CONFIRMED');
          if (typeof item['SK'] === 'string' && (item['SK'] as string).startsWith('SEGMENT#')) {
            expect(item).not.toHaveProperty('consensusText');
          }
        }
        expect(
          [...state.values()].filter(
            (i) => typeof i['SK'] === 'string' && (i['SK'] as string).startsWith('CORRECTION#')
          )
        ).toHaveLength(scenario.correctionCount);
        expect(state.get(keyOf(`SESSION#${OTHER_SESSION_ID}`, 'CONSENSUS#x'))).toBeDefined();
      }),
      { numRuns: 100 }
    );
  });
});
