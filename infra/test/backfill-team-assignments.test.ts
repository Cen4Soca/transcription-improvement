import { describe, it, expect } from 'vitest';
import {
  parseArgs,
  selectBackfillTargets,
  wasAssignedAfterCreation,
  type AssignmentAuditRow,
  type SessionRow,
} from '../scripts/backfill-team-assignments';

/**
 * Pure decision logic of the TeamAssignment backfill: only sessions whose team was assigned from
 * the session list (GSI1SK rewritten after creation), or that are named explicitly, are backfilled.
 */
const CREATED = '2026-11-29T08:52:30.976Z';
/** A team set at upload time: GSI1SK carries the creation time. */
const uploaded = (sessionId: string, teamId: string): SessionRow => ({
  sessionId,
  assignedTeamId: teamId,
  createdAt: CREATED,
  gsi1sk: `SESSION#${CREATED}#${sessionId}`,
});
/** A team assigned later from the session list: GSI1SK carries the assignment time. */
const reassigned = (sessionId: string, teamId: string): SessionRow => ({
  sessionId,
  assignedTeamId: teamId,
  createdAt: CREATED,
  gsi1sk: `SESSION#2026-11-29T13:44:57.008Z#${sessionId}`,
});
const audit = (sessionId: string, actor: string, createdAt = '2026-11-29T13:44:57.048Z'): AssignmentAuditRow => ({
  sessionId,
  actorUserId: actor,
  createdAt,
});

describe('wasAssignedAfterCreation', () => {
  it('is true only when the GSI1SK time differs from createdAt', () => {
    expect(wasAssignedAfterCreation(reassigned('s1', 't'))).toBe(true);
    expect(wasAssignedAfterCreation(uploaded('s1', 't'))).toBe(false);
  });

  it('is false when the data needed to tell is missing or malformed', () => {
    expect(wasAssignedAfterCreation({ sessionId: 's1', assignedTeamId: 't' })).toBe(false);
    expect(wasAssignedAfterCreation({ sessionId: 's1', createdAt: CREATED, gsi1sk: 'garbage' })).toBe(false);
  });
});

describe('selectBackfillTargets', () => {
  it('backfills a team assigned from the session list, with the actor of the latest assignment', () => {
    const plan = selectBackfillTargets({
      sessions: [reassigned('s1', 'team-a')],
      teamAssignments: [],
      auditLogs: [audit('s1', 'old', '2026-01-01T00:00:00.000Z'), audit('s1', 'admin-1')],
    });
    expect(plan.targets).toEqual([{ teamId: 'team-a', sessionId: 's1', createdBy: 'admin-1', reason: 'REASSIGNED' }]);
    expect(plan.skippedNoEvidence).toEqual([]);
  });

  it('falls back to createdBy "backfill" when no audit log remains', () => {
    const plan = selectBackfillTargets({ sessions: [reassigned('s1', 'team-a')], teamAssignments: [], auditLogs: [] });
    expect(plan.targets[0].createdBy).toBe('backfill');
  });

  it('does not backfill the upload default team (claim only)', () => {
    const plan = selectBackfillTargets({
      sessions: [uploaded('s1', 'team-a')],
      teamAssignments: [],
      auditLogs: [audit('s1', 'admin-1')], // e.g. a user-only reassignment later
    });
    expect(plan.targets).toEqual([]);
    expect(plan.skippedNoEvidence).toEqual(['s1']);
  });

  it('skips sessions that already have the TeamAssignment, and sessions without a team', () => {
    const plan = selectBackfillTargets({
      sessions: [reassigned('s1', 'team-a'), { sessionId: 's2' }],
      teamAssignments: [{ teamId: 'team-a', sessionId: 's1' }],
      auditLogs: [],
    });
    expect(plan.targets).toEqual([]);
    expect(plan.alreadyAssigned).toBe(1);
    expect(plan.skippedNoEvidence).toEqual([]);
  });

  it('a TeamAssignment of ANOTHER team does not count', () => {
    const plan = selectBackfillTargets({
      sessions: [reassigned('s1', 'team-a')],
      teamAssignments: [{ teamId: 'team-x', sessionId: 's1' }],
      auditLogs: [],
    });
    expect(plan.targets.map((t) => t.teamId)).toEqual(['team-a']);
  });

  it('backfills an explicitly included upload-default session', () => {
    const plan = selectBackfillTargets({
      sessions: [uploaded('s1', 'team-a'), uploaded('s2', 'team-b')],
      teamAssignments: [],
      auditLogs: [],
      includeSessionIds: ['s2'],
    });
    expect(plan.targets).toEqual([{ teamId: 'team-b', sessionId: 's2', createdBy: 'backfill', reason: 'INCLUDED' }]);
    expect(plan.skippedNoEvidence).toEqual(['s1']);
  });
});

describe('selectBackfillTargets - user assignments', () => {
  it('backfills a ReviewAssignment for every assignedUserId without one', () => {
    const plan = selectBackfillTargets({
      sessions: [
        { sessionId: 's1', assignedUserId: 'u1' },
        { sessionId: 's2', assignedUserId: 'u2' },
        { sessionId: 's3' },
      ],
      teamAssignments: [],
      reviewAssignments: [{ userId: 'u2', sessionId: 's2' }, { userId: 'u1', sessionId: 'other' }],
      auditLogs: [audit('s1', 'admin-1')],
    });
    expect(plan.userTargets).toEqual([{ userId: 'u1', sessionId: 's1', createdBy: 'admin-1' }]);
    expect(plan.usersAlreadyAssigned).toBe(1);
  });
});

describe('parseArgs', () => {
  it('defaults to a dev dry-run', () => {
    expect(parseArgs([])).toEqual({ execute: false, env: 'dev', includeSessionIds: [], help: false });
  });

  it('parses --execute, --env and repeated --include-session', () => {
    expect(parseArgs(['--execute', '--env', 'prod', '--include-session', 'a', '--include-session', 'b'])).toEqual({
      execute: true,
      env: 'prod',
      includeSessionIds: ['a', 'b'],
      help: false,
    });
  });

  it('rejects bad input', () => {
    expect(() => parseArgs(['--env', 'qa'])).toThrow(/Invalid --env/);
    expect(() => parseArgs(['--include-session'])).toThrow(/requires a session ID/);
    expect(() => parseArgs(['--include-session', '--execute'])).toThrow(/requires a session ID/);
    expect(() => parseArgs(['--bogus'])).toThrow(/Unknown argument/);
  });
});
