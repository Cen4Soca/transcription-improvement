/**
 * EligibleTeams: the teams whose glossary may be used / approved into for a session
 * (Requirements 6.6, 6.7, 8.4, 8.5, 9.5, 9.6).
 *
 *   - ADMIN: every team the session is assigned to.
 *   - Everyone else: the intersection of the session's assigned teams and the
 *     teams the user belongs to.
 *
 * This is the single gate for glossary visibility inside a session. An empty
 * result means "do not use any glossary".
 *
 * Pure function — no I/O. Order follows `sessionTeamIds`; duplicates are removed.
 */
export function computeEligibleTeams(
  sessionTeamIds: readonly string[],
  userTeamIds: readonly string[],
  isAdmin: boolean
): string[] {
  const sessionTeams = [...new Set(sessionTeamIds)];
  if (isAdmin) {
    return sessionTeams;
  }
  const userTeams = new Set(userTeamIds);
  return sessionTeams.filter((teamId) => userTeams.has(teamId));
}
