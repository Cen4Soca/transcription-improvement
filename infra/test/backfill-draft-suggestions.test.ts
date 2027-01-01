import { describe, it, expect } from 'vitest';
import {
  selectBackfillTargets,
  parseArgs,
  type JobRow,
  type DraftJobRow,
  type SegmentRow,
} from '../scripts/backfill-draft-suggestions';

const job = (sessionId: string, over: Partial<JobRow> = {}): JobRow => ({
  jobId: `job-${sessionId}`,
  status: 'COMPLETED',
  sessionId,
  startedBy: 'u1',
  updatedAt: '2025-02-01T00:00:00.000Z',
  ...over,
});
const seg = (sessionId: string, over: Partial<SegmentRow> = {}): SegmentRow => ({
  sessionId,
  originalText: 'text',
  deleted: false,
  split: false,
  hasDraft: false,
  ...over,
});
const base = { jobs: [] as JobRow[], draftJobs: [] as DraftJobRow[], segments: [] as SegmentRow[] };

describe('selectBackfillTargets', () => {
  it('targets FAILED and PARTIAL DRAFTJOBs, skips COMPLETED and RUNNING', () => {
    const plan = selectBackfillTargets({
      ...base,
      jobs: [job('a'), job('b'), job('c'), job('d')],
      draftJobs: [
        { sessionId: 'a', status: 'FAILED' },
        { sessionId: 'b', status: 'PARTIAL' },
        { sessionId: 'c', status: 'COMPLETED' },
        { sessionId: 'd', status: 'RUNNING' },
      ],
    });
    expect(plan.targets.map((t) => [t.sessionId, t.reason])).toEqual([
      ['a', 'FAILED'],
      ['b', 'PARTIAL'],
    ]);
    expect(plan.skippedDraftJobActiveOrDone).toBe(2);
  });

  it('targets a missing DRAFTJOB only when completed at or after the feature start', () => {
    const input = {
      ...base,
      jobs: [job('new'), job('old', { updatedAt: '2024-12-31T00:00:00.000Z' })],
      featureStartAt: '2025-01-01T00:00:00.000Z',
    };
    const plan = selectBackfillTargets(input);
    expect(plan.targets.map((t) => t.sessionId)).toEqual(['new']);
    expect(plan.targets[0].reason).toBe('NO_DRAFTJOB');
    expect(plan.skippedLegacy).toBe(1);
  });

  it('never targets sessions without a DRAFTJOB when the feature start is unset', () => {
    const plan = selectBackfillTargets({ ...base, jobs: [job('x')] });
    expect(plan.targets).toEqual([]);
    expect(plan.skippedLegacy).toBe(1);
  });

  it('skips jobs that are not COMPLETED or have no session', () => {
    const plan = selectBackfillTargets({
      ...base,
      jobs: [job('a', { status: 'FAILED' }), job('b', { sessionId: undefined })],
      featureStartAt: '2025-01-01T00:00:00.000Z',
    });
    expect(plan.targets).toEqual([]);
    expect(plan.skippedNotCompleted).toBe(1);
    expect(plan.skippedNoSession).toBe(1);
  });

  it('estimates only segments that need a draft', () => {
    const plan = selectBackfillTargets({
      ...base,
      jobs: [job('a')],
      draftJobs: [{ sessionId: 'a', status: 'PARTIAL' }],
      segments: [
        seg('a'),
        seg('a'),
        seg('a', { hasDraft: true }),
        seg('a', { deleted: true }),
        seg('a', { split: true }),
        seg('a', { originalText: '  ' }),
        seg('b'),
      ],
    });
    expect(plan.targets[0].pendingSegments).toBe(2);
  });

  it('--session-id restricts to one session', () => {
    const plan = selectBackfillTargets({
      ...base,
      jobs: [job('a'), job('b')],
      draftJobs: [
        { sessionId: 'a', status: 'FAILED' },
        { sessionId: 'b', status: 'FAILED' },
      ],
      sessionId: 'b',
    });
    expect(plan.targets.map((t) => t.sessionId)).toEqual(['b']);
  });

  it('--limit caps the targets and reports the rest', () => {
    const ids = ['a', 'b', 'c'];
    const plan = selectBackfillTargets({
      ...base,
      jobs: ids.map((i) => job(i)),
      draftJobs: ids.map((i) => ({ sessionId: i, status: 'FAILED' as const })),
      limit: 2,
    });
    expect(plan.targets.map((t) => t.sessionId)).toEqual(['a', 'b']);
    expect(plan.skippedByLimit).toBe(1);
  });

  it('carries startedBy into the target message', () => {
    const plan = selectBackfillTargets({
      ...base,
      jobs: [job('a', { startedBy: 'starter' })],
      draftJobs: [{ sessionId: 'a', status: 'FAILED' }],
    });
    expect(plan.targets[0].startedBy).toBe('starter');
  });
});

describe('parseArgs', () => {
  it('defaults to dry-run on dev', () => {
    expect(parseArgs([])).toEqual({ execute: false, env: 'dev', help: false });
  });
  it('parses all options', () => {
    expect(
      parseArgs(['--execute', '--env', 'prod', '--session-id', 's1', '--limit', '5'])
    ).toEqual({ execute: true, env: 'prod', sessionId: 's1', limit: 5, help: false });
  });
  it('--dryrun after --execute wins', () => {
    expect(parseArgs(['--execute', '--dryrun']).execute).toBe(false);
  });
  it('rejects bad values and unknown flags (including --include-legacy)', () => {
    expect(() => parseArgs(['--env', 'x'])).toThrow();
    expect(() => parseArgs(['--limit', '0'])).toThrow();
    expect(() => parseArgs(['--limit'])).toThrow();
    expect(() => parseArgs(['--session-id'])).toThrow();
    expect(() => parseArgs(['--include-legacy'])).toThrow();
  });
});
