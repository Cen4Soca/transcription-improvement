import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fc from 'fast-check';
import type { AuthUser } from '../utils/auth-middleware.js';

/**
 * In-memory fake of the DynamoDB-backed repository layer used by reopenSession.
 *
 * Session METADATA, Segments, ConsensusResult (CONSENSUS#) and Correction items
 * live in one store. The session-repository mocks read/write the session part.
 * The consensus-repository mock models what the real `clearSessionConsensus`
 * must do (delete CONSENSUS#, reset CONFIRMED segments to UNDECIDED, drop
 * consensusText). It is registered by path with a factory, so the test runs
 * even though the module does not exist yet; on unfixed code nothing calls it
 * and the assertions fail.
 */
interface FakeSegment {
  segmentId: string;
  consensusStatus: 'CONFIRMED' | 'CONFLICT' | 'UNDECIDED';
  consensusText?: string;
  text: string;
}

interface FakeStore {
  session: {
    sessionId: string;
    name: string;
    status: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED';
    assignedTeamId?: string;
    assignedReviewerCount: number;
    consensusThreshold: number;
    participants: string[];
    createdAt: string;
    updatedAt: string;
  };
  segments: FakeSegment[];
  consensusResults: Record<string, string>; // segmentId -> text
  corrections: { correctionId: string; segmentId: string; afterText: string }[];
}

const h = vi.hoisted(() => ({ store: null as unknown, clearCalls: 0 }));

vi.mock('../repositories/session-repository.js', () => ({
  getSessionById: vi.fn(async () => {
    const s = (h.store as FakeStore).session;
    return { ...s };
  }),
  updateSessionStatus: vi.fn(
    async (_id: string, status: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED') => {
      const st = h.store as FakeStore;
      st.session = { ...st.session, status };
      return { ...st.session };
    }
  ),
  createSession: vi.fn(),
  getSessionsByParticipantUserId: vi.fn(),
  getSessionsByTeamId: vi.fn(),
  getAllSessions: vi.fn(),
  getSessionIdsByParticipantUserId: vi.fn(),
  updateSessionAssignment: vi.fn(),
  updateSessionName: vi.fn(),
  addParticipant: vi.fn(),
  updateSessionSpeakerLabels: vi.fn(),
  getSegmentSpeakerLabels: vi.fn(),
  sortByCreatedAtDesc: (x: unknown[]) => x,
}));

vi.mock('./access-control-service.js', () => ({
  getUserTeamIds: vi.fn(),
  isTeamMember: vi.fn(async () => true),
}));

vi.mock('../repositories/team-repository.js', () => ({
  createReviewAssignment: vi.fn(),
  createTeamAssignmentIfAbsent: vi.fn(),
  getTeamAssignment: vi.fn(),
  deleteTeamAssignment: vi.fn(),
  createReviewAssignmentIfAbsent: vi.fn(),
  getReviewAssignment: vi.fn(),
  deleteReviewAssignment: vi.fn(),
}));

// Fake of the not-yet-existing consensus-repository (models the intended fix).
vi.mock('../repositories/consensus-repository.js', () => ({
  clearSessionConsensus: vi.fn(async () => {
    h.clearCalls++;
    const st = h.store as FakeStore;
    const deletedConsensusCount = Object.keys(st.consensusResults).length;
    st.consensusResults = {};
    let resetSegmentCount = 0;
    st.segments = st.segments.map((seg) => {
      if (seg.consensusStatus !== 'CONFIRMED') return seg;
      resetSegmentCount++;
      const { consensusText: _removed, ...rest } = seg;
      return { ...rest, consensusStatus: 'UNDECIDED' as const };
    });
    return { deletedConsensusCount, resetSegmentCount };
  }),
}));

import { reopenSession } from './session-service.js';
import { updateSessionStatus } from '../repositories/session-repository.js';
import { isTeamMember } from './access-control-service.js';
import { AppError } from '../utils/error-handler.js';
import { ERROR_CODES } from '../utils/error-codes.js';

const teamLeader: AuthUser = {
  userId: 'leader-001',
  email: 'leader@example.com',
  displayName: 'Leader',
  role: 'TEAM_LEADER',
};
const admin: AuthUser = {
  userId: 'admin-001',
  email: 'admin@example.com',
  displayName: 'Admin',
  role: 'ADMIN',
};

const statusArb = fc.constantFrom('CONFIRMED', 'CONFLICT', 'UNDECIDED') as fc.Arbitrary<
  FakeSegment['consensusStatus']
>;

const storeArb: fc.Arbitrary<FakeStore> = fc
  .record({
    name: fc.string({ minLength: 1, maxLength: 20 }),
    assignedTeamId: fc.constantFrom('team-001', 'team-002'),
    participants: fc.uniqueArray(fc.uuid(), { maxLength: 5 }),
    segs: fc.array(
      fc.record({
        consensusStatus: statusArb,
        text: fc.string({ maxLength: 20 }),
        consensusText: fc.string({ minLength: 1, maxLength: 20 }),
      }),
      { minLength: 1, maxLength: 10 }
    ),
    correctionTexts: fc.array(fc.string({ maxLength: 20 }), { maxLength: 8 }),
  })
  // The bug condition needs at least one CONFIRMED segment.
  .filter((r) => r.segs.some((s) => s.consensusStatus === 'CONFIRMED'))
  .map((r) => {
    const segments: FakeSegment[] = r.segs.map((s, i) => ({
      segmentId: `seg-${i}`,
      consensusStatus: s.consensusStatus,
      text: s.text,
      ...(s.consensusStatus === 'CONFIRMED' ? { consensusText: s.consensusText } : {}),
    }));
    const consensusResults: Record<string, string> = {};
    for (const s of r.segs.map((x, i) => ({ ...x, id: `seg-${i}` }))) {
      if (s.consensusStatus === 'CONFIRMED') consensusResults[s.id] = s.consensusText;
    }
    return {
      session: {
        sessionId: 'session-1',
        name: r.name,
        status: 'COMPLETED' as const,
        assignedTeamId: r.assignedTeamId,
        assignedReviewerCount: 3,
        consensusThreshold: 0.6,
        participants: r.participants,
        createdAt: '2025-01-01T00:00:00.000Z',
        updatedAt: '2025-01-01T00:00:00.000Z',
      },
      segments,
      consensusResults,
      corrections: r.correctionTexts.map((t, i) => ({
        correctionId: `c-${i}`,
        segmentId: `seg-${i % r.segs.length}`,
        afterText: t,
      })),
    };
  });

describe('Feature: reopen-session-confirmed-segments-locked-fix, Property 1: reopen clears only the confirmed consensus', () => {
  beforeEach(() => {
    h.store = null;
  });

  /**
   * **Validates: Requirements 2.1, 3.7, 3.8**
   * After a permitted user reopens a COMPLETED session, no CONFIRMED segment,
   * consensusText or CONSENSUS# item remains, while CONFLICT/UNDECIDED
   * segments, corrections, participants, team and name are unchanged.
   */
  it('leaves no confirmed segments / consensusText / CONSENSUS# after reopen and preserves other data', async () => {
    await fc.assert(
      fc.asyncProperty(
        storeArb,
        fc.constantFrom(admin, teamLeader),
        async (initial, user) => {
          h.store = structuredClone(initial);
          const before = structuredClone(initial);

          await reopenSession(user, 'session-1');

          const after = h.store as FakeStore;
          expect(after.session.status).toBe('IN_PROGRESS');
          expect(after.segments.filter((s) => s.consensusStatus === 'CONFIRMED')).toEqual([]);
          expect(after.segments.filter((s) => 'consensusText' in s)).toEqual([]);
          expect(Object.keys(after.consensusResults)).toEqual([]);

          // CONFLICT / UNDECIDED segments unchanged.
          // Compare only segments that were non-CONFIRMED before the reopen, matched by segmentId.
          const untouchedBefore = before.segments.filter((s) => s.consensusStatus !== 'CONFIRMED');
          const afterById = new Map(after.segments.map((s) => [s.segmentId, s]));
          expect(untouchedBefore.map((s) => afterById.get(s.segmentId))).toEqual(untouchedBefore);
          expect(after.segments.length).toBe(before.segments.length);

          // Non-consensus data preserved.
          expect(after.corrections).toEqual(before.corrections);
          expect(after.session.participants).toEqual(before.session.participants);
          expect(after.session.assignedTeamId).toBe(before.session.assignedTeamId);
          expect(after.session.name).toBe(before.session.name);
        }
      ),
      { numRuns: 100 }
    );
  });
});

describe('Feature: reopen-session-confirmed-segments-locked-fix, Property 3: rejected reopen leaves data unchanged', () => {
  beforeEach(() => {
    h.store = null;
    h.clearCalls = 0;
    vi.mocked(updateSessionStatus).mockClear();
    h.clearCalls = 0;
    vi.mocked(isTeamMember).mockReset();
    vi.mocked(isTeamMember).mockResolvedValue(true);
  });

  const rejectedArb = fc.oneof(
    // Session is not COMPLETED -> 400 for a permitted caller.
    fc.record({
      kind: fc.constant('NOT_COMPLETED' as const),
      status: fc.constantFrom('PENDING', 'IN_PROGRESS') as fc.Arbitrary<'PENDING' | 'IN_PROGRESS'>,
      user: fc.constantFrom(admin, teamLeader),
    }),
    // REVIEWER caller -> 403.
    fc.record({
      kind: fc.constant('REVIEWER' as const),
      status: fc.constantFrom('PENDING', 'IN_PROGRESS', 'COMPLETED') as fc.Arbitrary<
        'PENDING' | 'IN_PROGRESS' | 'COMPLETED'
      >,
      user: fc.uuid().map(
        (id): AuthUser => ({
          userId: id,
          email: `${id}@example.com`,
          displayName: 'Reviewer',
          role: 'REVIEWER',
        })
      ),
    }),
    // TEAM_LEADER of another team on a COMPLETED session -> 403.
    fc.record({
      kind: fc.constant('OTHER_TEAM' as const),
      status: fc.constant('COMPLETED' as const),
      user: fc.constant(teamLeader),
    })
  );

  /**
   * **Validates: Requirements 3.3, 3.4**
   * A reopen rejected by validation (non-COMPLETED status -> 400, REVIEWER or
   * TEAM_LEADER of another team -> 403) changes nothing: the store is
   * unchanged and neither updateSessionStatus nor the consensus clearing runs.
   */
  it('rejects with 400/403 and performs no write', async () => {
    await fc.assert(
      fc.asyncProperty(storeArb, rejectedArb, async (initial, req) => {
        vi.mocked(updateSessionStatus).mockClear();
        h.clearCalls = 0;
        vi.mocked(isTeamMember).mockResolvedValue(req.kind !== 'OTHER_TEAM');
        const seeded = structuredClone(initial);
        seeded.session.status = req.status;
        h.store = seeded;
        const before = structuredClone(seeded);

        const error = await reopenSession(req.user, 'session-1').then(
          () => null,
          (e: unknown) => e
        );

        expect(error).toBeInstanceOf(AppError);
        const appError = error as AppError;
        if (req.kind === 'NOT_COMPLETED') {
          expect(appError.statusCode).toBe(400);
          expect(appError.errorCode).toBe(ERROR_CODES.SESSION_NOT_COMPLETED);
        } else {
          expect(appError.statusCode).toBe(403);
        }
        expect(h.store).toEqual(before);
        expect(updateSessionStatus).not.toHaveBeenCalled();
        expect(h.clearCalls).toBe(0);
      }),
      { numRuns: 100 }
    );
  });
});
