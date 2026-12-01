import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { GlossaryTerm, ScreenTerm } from '../types/screen-text.js';

const state = vi.hoisted(() => ({
  term: null as null | import('../types/screen-text.js').ScreenTerm,
  glossary: new Map<string, import('../types/screen-text.js').GlossaryTerm>(),
  sessionTeams: [] as string[],
  userTeams: [] as string[],
}));

vi.mock('../repositories/screen-term-repository.js', () => ({
  listScreenTerms: vi.fn(async () => (state.term ? [state.term] : [])),
  createScreenTerm: vi.fn(async () => false),
  getScreenTerm: vi.fn(async () => state.term),
  approveScreenTermForTeam: vi.fn(async (_s: string, _k: string, teamId: string) => {
    if (state.term) {
      state.term.approvedTeamIds = [...state.term.approvedTeamIds, teamId];
      state.term.status = 'APPROVED';
    }
    return true;
  }),
}));
vi.mock('../repositories/screen-text-repository.js', () => ({ listScreenTermSources: vi.fn(async () => []) }));
vi.mock('../repositories/media-file-repository.js', () => ({ getById: vi.fn(async () => null) }));
vi.mock('../repositories/glossary-repository.js', () => ({
  getGlossaryTerm: vi.fn(async (teamId: string, key: string) => state.glossary.get(`${teamId}/${key}`) ?? null),
  countGlossaryTerms: vi.fn(async () => 0),
  createGlossaryTerm: vi.fn(async (term: GlossaryTerm) => {
    state.glossary.set(`${term.teamId}/${term.termKey}`, term);
    return true;
  }),
}));
vi.mock('../repositories/segment-repository.js', () => ({ getSessionSegments: vi.fn(async () => []) }));
vi.mock('../repositories/team-repository.js', () => ({
  getTeamById: vi.fn(async (teamId: string) => ({ teamId, name: teamId })),
  getTeamIdsForSession: vi.fn(async () => state.sessionTeams),
}));
vi.mock('./access-control-service.js', () => ({
  checkSessionAccess: vi.fn(async () => undefined),
  getUserTeamIds: vi.fn(async () => state.userTeams),
}));
vi.mock('./audit-service.js', () => ({ recordAuditLog: vi.fn() }));
vi.mock('./screen-text-service.js', () => ({ resolveMediaFileIdForSession: vi.fn(async () => null) }));

import { updateScreenTerm } from './screen-term-service.js';
import { computeEligibleTeams } from '../utils/eligible-teams.js';
import type { AuthUser } from '../utils/auth-middleware.js';

const TEAM_IDS = ['t0', 't1', 't2', 't3', 't4'];

describe('Feature: slide-ocr-glossary, Property 9: 承認は承認先が EligibleTeams に含まれるときだけ成功する', () => {
  /**
   * **Validates: Requirements 8.4, 8.5**
   *
   * Approval succeeds exactly when the target team is in the session's EligibleTeams
   * (session teams ∩ user teams; every session team for ADMIN). Otherwise it is a 403
   * and no GlossaryTerm is created.
   */
  it('approve succeeds iff the target team is an eligible team; a rejected approval creates nothing', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.subarray(TEAM_IDS),
        fc.subarray(TEAM_IDS),
        fc.boolean(),
        fc.constantFrom(...TEAM_IDS),
        async (sessionTeams, userTeams, admin, targetTeam) => {
          state.sessionTeams = sessionTeams;
          state.userTeams = userTeams;
          state.glossary.clear();
          state.term = {
            sessionId: 's1',
            mediaFileId: 'm1',
            termKey: 'k1',
            term: 'ゼロトラスト',
            status: 'CANDIDATE',
            approvedTeamIds: [],
            intervals: [],
            lineCount: 1,
            createdAt: '',
            updatedAt: '',
          } satisfies ScreenTerm;
          const user = { userId: 'u1', email: '', displayName: '', role: admin ? 'ADMIN' : 'TEAM_LEADER' } as AuthUser;

          const eligible = computeEligibleTeams(sessionTeams, userTeams, admin);
          const outcome = await updateScreenTerm(user, 's1', 'k1', { action: 'approve', teamId: targetTeam }).then(
            () => 'ok' as const,
            (error: { statusCode?: number }) => error.statusCode ?? 0
          );

          if (eligible.includes(targetTeam)) {
            expect(outcome).toBe('ok');
            expect([...state.glossary.values()].map((t) => t.teamId)).toEqual([targetTeam]);
          } else {
            expect(outcome).toBe(403);
            expect(state.glossary.size).toBe(0);
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});
