import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { computeEligibleTeams } from './eligible-teams.js';

const teamIdArb = fc.constantFrom('t1', 't2', 't3', 't4', 't5', 't6');
const teamsArb = fc.array(teamIdArb, { maxLength: 8 });

describe('computeEligibleTeams', () => {
  it('returns the intersection for a normal user, in session order without duplicates', () => {
    expect(computeEligibleTeams(['a', 'b', 'c', 'b'], ['c', 'a', 'z'], false)).toEqual(['a', 'c']);
  });

  it('returns every session team for an admin', () => {
    expect(computeEligibleTeams(['a', 'b', 'a'], [], true)).toEqual(['a', 'b']);
  });

  it('is empty when the session has no team or the user shares none', () => {
    expect(computeEligibleTeams([], ['a'], false)).toEqual([]);
    expect(computeEligibleTeams(['a'], ['b'], false)).toEqual([]);
    expect(computeEligibleTeams([], [], true)).toEqual([]);
  });
});

describe('Feature: slide-ocr-glossary, Property 5: EligibleTeams isolation', () => {
  /**
   * **Validates: Requirements 9.5, 9.6**
   * The result is always a subset of the session's teams; for non-admins it is also
   * a subset of the user's teams, so another team's glossary can never be selected.
   */
  it('never includes a team outside the session assignment, nor (non-admin) outside the user teams', () => {
    fc.assert(
      fc.property(teamsArb, teamsArb, fc.boolean(), (sessionTeams, userTeams, isAdmin) => {
        const result = computeEligibleTeams(sessionTeams, userTeams, isAdmin);
        const subsetOfSession = result.every((t) => sessionTeams.includes(t));
        const subsetOfUser = isAdmin || result.every((t) => userTeams.includes(t));
        const unique = new Set(result).size === result.length;
        return subsetOfSession && subsetOfUser && unique;
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Validates: Requirements 9.6**
   * For an admin the result equals the session's teams (as a set), regardless of memberships.
   */
  it('equals the session teams for an admin', () => {
    fc.assert(
      fc.property(teamsArb, teamsArb, (sessionTeams, userTeams) => {
        const result = computeEligibleTeams(sessionTeams, userTeams, true);
        return new Set(result).size === new Set(sessionTeams).size && sessionTeams.every((t) => result.includes(t));
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Validates: Requirements 6.7, 9.5**
   * A non-admin with no shared team gets an empty result (glossary is not used).
   */
  it('is empty for a non-admin without a shared team', () => {
    fc.assert(
      fc.property(teamsArb, teamsArb, (sessionTeams, userTeams) => {
        const shared = sessionTeams.some((t) => userTeams.includes(t));
        const result = computeEligibleTeams(sessionTeams, userTeams, false);
        return shared ? result.length > 0 : result.length === 0;
      }),
      { numRuns: 100 }
    );
  });

  it('does not mutate its inputs', () => {
    const session = ['a', 'b'];
    const user = ['b'];
    computeEligibleTeams(session, user, false);
    expect(session).toEqual(['a', 'b']);
    expect(user).toEqual(['b']);
  });
});
