import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { GlossaryTerm } from '../types/screen-text.js';

const state = vi.hoisted(() => ({
  termsByTeam: new Map<string, import('../types/screen-text.js').GlossaryTerm[]>(),
  userTeams: [] as string[],
}));

vi.mock('../repositories/glossary-repository.js', () => ({
  listGlossaryTerms: vi.fn(async (teamId: string) => state.termsByTeam.get(teamId) ?? []),
}));
vi.mock('../repositories/team-repository.js', () => ({
  getTeamById: vi.fn(async (teamId: string) => ({ teamId, name: teamId })),
}));
vi.mock('./access-control-service.js', () => ({
  getUserTeamIds: vi.fn(async () => state.userTeams),
}));
vi.mock('./audit-service.js', () => ({ recordAuditLog: vi.fn() }));

import { listGlossary } from './glossary-service.js';
import type { AuthUser } from '../utils/auth-middleware.js';

const TEAM_IDS = ['t0', 't1', 't2', 't3'];

describe('Feature: slide-ocr-glossary, Property 8: 用語集の一覧は呼び出し元の所属チーム（Admin は指定チーム）の用語のみ', () => {
  /**
   * **Validates: Requirements 9.2, 9.3, 9.7**
   *
   * Whatever the caller asks for, the returned terms belong only to
   *   - non-admin: the caller's own teams (asking for a foreign team is a 404),
   *   - admin: exactly the named team.
   */
  it('returned terms belong only to the caller teams (admin: the named team)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.subarray(TEAM_IDS),
        fc.boolean(),
        fc.option(fc.constantFrom(...TEAM_IDS), { nil: undefined }),
        fc.array(fc.integer({ min: 0, max: 5 }), { minLength: 4, maxLength: 4 }),
        async (userTeams, admin, requestedTeam, counts) => {
          state.userTeams = userTeams;
          state.termsByTeam = new Map(
            TEAM_IDS.map((teamId, ti) => [
              teamId,
              Array.from({ length: counts[ti] }, (_, n): GlossaryTerm => ({
                teamId,
                termKey: `${teamId}-${n}`,
                term: `term-${teamId}-${n}`,
                source: 'MANUAL',
                approvedBy: 'u',
                createdAt: '',
                updatedAt: '',
              })),
            ])
          );
          const user = { userId: 'u1', email: '', displayName: '', role: admin ? 'ADMIN' : 'TEAM_LEADER' } as AuthUser;

          const outcome = await listGlossary(user, requestedTeam).then(
            (view) => ({ view }),
            (error: { statusCode?: number }) => ({ error })
          );

          const allowed = admin
            ? requestedTeam
              ? [requestedTeam]
              : null // admin must name a team
            : requestedTeam
              ? userTeams.includes(requestedTeam)
                ? [requestedTeam]
                : null // foreign team: hidden as 404
              : userTeams;

          if (allowed === null) {
            expect('error' in outcome).toBe(true);
            if ('error' in outcome) expect([400, 404]).toContain(outcome.error.statusCode);
          } else {
            expect('view' in outcome).toBe(true);
            if ('view' in outcome) {
              for (const term of outcome.view.terms) expect(allowed).toContain(term.teamId);
              // ...and nothing of an allowed team is missing.
              const expectedCount = allowed.reduce((sum, teamId) => sum + (state.termsByTeam.get(teamId)?.length ?? 0), 0);
              expect(outcome.view.terms).toHaveLength(expectedCount);
            }
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});
