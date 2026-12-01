import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Access through participation (SessionParticipant): a user who joined a session may access it
 * while they are a member of the session's assignedTeamId (the team that let them join).
 *
 * The DynamoDB client is replaced by a small in-memory table that answers the exact access
 * patterns used by access-control-service, so these tests check the access DECISION rather
 * than the order of calls.
 */
const table = vi.hoisted(() => ({
  /** SESSION#{id}|PARTICIPANT#{user} */
  participants: new Set<string>(),
  /** sessionId -> assignedTeamId */
  sessionTeams: new Map<string, string | undefined>(),
  /** teamId -> member userIds */
  members: new Map<string, Set<string>>(),
  /** sessionId -> teamIds with a TeamAssignment */
  teamAssignments: new Map<string, Set<string>>(),
  /** userId|sessionId with a ReviewAssignment */
  reviewAssignments: new Set<string>(),
}));

vi.mock('../utils/dynamodb-client.js', () => ({
  TABLE_NAME: 'T',
  docClient: {
    send: vi.fn(async (command: { constructor: { name: string }; input: Record<string, any> }) => {
      const input = command.input;
      const name = command.constructor.name;
      if (name === 'GetCommand') {
        const { PK, SK } = input.Key as { PK: string; SK: string };
        const sessionId = PK.replace('SESSION#', '');
        if (SK === 'METADATA') {
          return table.sessionTeams.has(sessionId)
            ? { Item: { sessionId, assignedTeamId: table.sessionTeams.get(sessionId) } }
            : {};
        }
        return table.participants.has(`${PK}|${SK}`) ? { Item: { PK } } : {};
      }
      if (name === 'BatchGetCommand') {
        const keys = input.RequestItems.T.Keys as Array<{ PK: string }>;
        return {
          Responses: {
            T: keys
              .map((k) => k.PK.replace('SESSION#', ''))
              .filter((id) => table.sessionTeams.has(id))
              .map((id) => ({ sessionId: id, assignedTeamId: table.sessionTeams.get(id) })),
          },
        };
      }
      // QueryCommand
      const values = input.ExpressionAttributeValues as Record<string, string>;
      if (input.IndexName === 'GSI2') {
        const userId = values[':pk'].replace('USER#', '');
        const items = [...table.participants]
          .filter((key) => key.endsWith(`|PARTICIPANT#${userId}`))
          .map((key) => ({ sessionId: key.split('|')[0].replace('SESSION#', '') }));
        return { Items: items };
      }
      if (input.IndexName === 'GSI1') {
        if (values[':gsi1pk']?.startsWith('USER#')) {
          const userId = values[':gsi1pk'].replace('USER#', '');
          return {
            Items: [...table.members]
              .filter(([, users]) => users.has(userId))
              .map(([teamId]) => ({ GSI1SK: `TEAM#${teamId}` })),
          };
        }
        const sessionId = values[':gsi1pk'].replace('SESSION#', '');
        return { Items: [...(table.teamAssignments.get(sessionId) ?? [])].map((t) => ({ GSI1SK: `TEAM#${t}` })) };
      }
      // PK/SK queries
      const pk = values[':pk'];
      if (values[':sk']?.startsWith('MEMBER#')) {
        const teamId = pk.replace('TEAM#', '');
        const userId = values[':sk'].replace('MEMBER#', '');
        return { Items: table.members.get(teamId)?.has(userId) ? [{}] : [] };
      }
      if (values[':sk']?.startsWith('ASSIGNMENT#') && pk.startsWith('USER#')) {
        const userId = pk.replace('USER#', '');
        const sessionId = values[':sk'].replace('ASSIGNMENT#', '');
        return { Items: table.reviewAssignments.has(`${userId}|${sessionId}`) ? [{}] : [] };
      }
      if (values[':prefix'] === 'ASSIGNMENT#' && pk.startsWith('TEAM#')) {
        const teamId = pk.replace('TEAM#', '');
        return {
          Items: [...table.teamAssignments]
            .filter(([, teams]) => teams.has(teamId))
            .map(([sessionId]) => ({ SK: `ASSIGNMENT#${sessionId}` })),
        };
      }
      if (values[':prefix'] === 'ASSIGNMENT#' && pk.startsWith('USER#')) {
        const userId = pk.replace('USER#', '');
        return {
          Items: [...table.reviewAssignments]
            .filter((key) => key.startsWith(`${userId}|`))
            .map((key) => ({ SK: `ASSIGNMENT#${key.split('|')[1]}` })),
        };
      }
      return { Items: [] };
    }),
  },
}));
vi.mock('../repositories/language-model-repository.js', () => ({ getModel: vi.fn() }));

import {
  checkSessionAccess,
  getAccessibleSessionIds,
  participantHasSessionAccess,
} from './access-control-service.js';
import type { AuthUser } from '../utils/auth-middleware.js';

const reviewer = { userId: 'rev', email: '', displayName: '', role: 'REVIEWER' } as AuthUser;

function join(sessionId: string, userId: string) {
  table.participants.add(`SESSION#${sessionId}|PARTICIPANT#${userId}`);
}
function member(teamId: string, userId: string) {
  if (!table.members.has(teamId)) table.members.set(teamId, new Set());
  table.members.get(teamId)!.add(userId);
}

beforeEach(() => {
  table.participants.clear();
  table.sessionTeams.clear();
  table.members.clear();
  table.teamAssignments.clear();
  table.reviewAssignments.clear();
});

describe('participantHasSessionAccess', () => {
  it('allows a participant who belongs to the session team', async () => {
    table.sessionTeams.set('s1', 'team-a');
    member('team-a', 'rev');
    join('s1', 'rev');
    expect(await participantHasSessionAccess('rev', 's1')).toBe(true);
  });

  it('denies a team member who did not join', async () => {
    table.sessionTeams.set('s1', 'team-a');
    member('team-a', 'rev');
    expect(await participantHasSessionAccess('rev', 's1')).toBe(false);
  });

  it('denies a participant who left the session team', async () => {
    table.sessionTeams.set('s1', 'team-a');
    member('team-b', 'rev');
    join('s1', 'rev');
    expect(await participantHasSessionAccess('rev', 's1')).toBe(false);
  });

  it('denies a participant of a session without a team (direct assignments cover those)', async () => {
    table.sessionTeams.set('s1', undefined);
    member('team-a', 'rev');
    join('s1', 'rev');
    expect(await participantHasSessionAccess('rev', 's1')).toBe(false);
  });
});

describe('checkSessionAccess with participation', () => {
  it('lets a reviewer open a session they joined from the team (no Team/ReviewAssignment)', async () => {
    table.sessionTeams.set('s1', 'team-a');
    member('team-a', 'rev');
    join('s1', 'rev');
    await expect(checkSessionAccess(reviewer, 's1')).resolves.toBeUndefined();
  });

  it('still hides (404) a session the reviewer neither joined nor was assigned', async () => {
    table.sessionTeams.set('s1', 'team-a');
    member('team-a', 'rev');
    await expect(checkSessionAccess(reviewer, 's1')).rejects.toMatchObject({ statusCode: 404 });
  });

  it('hides (404) a joined session after the reviewer left the team', async () => {
    table.sessionTeams.set('s1', 'team-a');
    join('s1', 'rev');
    await expect(checkSessionAccess(reviewer, 's1')).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('getAccessibleSessionIds with participation', () => {
  it('lists joined sessions of the user teams, and not those of teams they left', async () => {
    table.sessionTeams.set('joined-in-team', 'team-a');
    table.sessionTeams.set('joined-left-team', 'team-x');
    table.sessionTeams.set('not-joined', 'team-a');
    member('team-a', 'rev');
    join('joined-in-team', 'rev');
    join('joined-left-team', 'rev');
    const ids = await getAccessibleSessionIds(reviewer);
    expect(ids).toEqual(['joined-in-team']);
  });

  it('does not list a joined session twice when it is also team-assigned', async () => {
    table.sessionTeams.set('s1', 'team-a');
    table.teamAssignments.set('s1', new Set(['team-a']));
    member('team-a', 'rev');
    join('s1', 'rev');
    expect(await getAccessibleSessionIds(reviewer)).toEqual(['s1']);
  });

  it('lists nothing through participation for a user without teams', async () => {
    table.sessionTeams.set('s1', 'team-a');
    join('s1', 'rev');
    expect(await getAccessibleSessionIds(reviewer)).toEqual([]);
  });

  it('agrees with checkSessionAccess for every session (list == open)', async () => {
    table.sessionTeams.set('a', 'team-a');
    table.sessionTeams.set('b', 'team-b');
    table.sessionTeams.set('c', undefined);
    table.teamAssignments.set('b', new Set(['team-b']));
    table.reviewAssignments.add('rev|c');
    member('team-a', 'rev');
    member('team-b', 'rev');
    join('a', 'rev');
    const listed = new Set(await getAccessibleSessionIds(reviewer));
    for (const sessionId of ['a', 'b', 'c', 'd']) {
      const canOpen = await checkSessionAccess(reviewer, sessionId).then(
        () => true,
        () => false
      );
      expect(listed.has(sessionId)).toBe(canOpen);
    }
  });
});
