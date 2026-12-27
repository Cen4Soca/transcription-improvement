import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockSend = vi.fn();
vi.mock('../utils/dynamodb-client.js', () => ({
  docClient: { send: (...args: unknown[]) => mockSend(...args) },
  TABLE_NAME: 'TestTable',
}));

import {
  createTeamAssignmentIfAbsent,
  getAllTeams,
  getTeamAssignment,
  getTeamIdsForSession,
} from './team-repository.js';

beforeEach(() => {
  mockSend.mockReset();
});

describe('getTeamIdsForSession', () => {
  it('queries GSI1 for TeamAssignments only (TEAM# prefix) and returns the team ids', async () => {
    mockSend.mockResolvedValue({
      Items: [{ GSI1SK: 'TEAM#team-1' }, { GSI1SK: 'TEAM#team-2' }],
    });
    expect(await getTeamIdsForSession('session-1')).toEqual(['team-1', 'team-2']);
    const input = mockSend.mock.calls[0][0].input;
    expect(input.IndexName).toBe('GSI1');
    expect(input.ExpressionAttributeValues[':pk']).toBe('SESSION#session-1');
    expect(input.ExpressionAttributeValues[':prefix']).toBe('TEAM#');
  });

  it('does not read the session record (assignedTeamId is a different concept)', async () => {
    mockSend.mockResolvedValue({ Items: [] });
    await getTeamIdsForSession('session-1');
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect('Key' in mockSend.mock.calls[0][0].input).toBe(false);
  });

  it('follows pagination and removes duplicates', async () => {
    mockSend
      .mockResolvedValueOnce({ Items: [{ GSI1SK: 'TEAM#team-1' }], LastEvaluatedKey: { PK: 'x' } })
      .mockResolvedValueOnce({ Items: [{ GSI1SK: 'TEAM#team-1' }, { GSI1SK: 'TEAM#team-3' }] });
    expect(await getTeamIdsForSession('session-1')).toEqual(['team-1', 'team-3']);
  });

  it('returns an empty list when the session has no team assignment', async () => {
    mockSend.mockResolvedValue({});
    expect(await getTeamIdsForSession('session-1')).toEqual([]);
  });
});

describe('getTeamAssignment', () => {
  it('returns the assignment with its source', async () => {
    mockSend.mockResolvedValue({
      Item: { teamId: 't1', sessionId: 's1', createdBy: 'u', createdAt: 'c', source: 'SESSION_ASSIGNMENT' },
    });
    expect(await getTeamAssignment('t1', 's1')).toEqual({
      teamId: 't1',
      sessionId: 's1',
      createdBy: 'u',
      createdAt: 'c',
      source: 'SESSION_ASSIGNMENT',
    });
    expect(mockSend.mock.calls[0][0].input.Key).toEqual({ PK: 'TEAM#t1', SK: 'ASSIGNMENT#s1' });
  });

  it('omits the source of an item written before the field existed, and returns null when missing', async () => {
    mockSend.mockResolvedValueOnce({ Item: { teamId: 't1', sessionId: 's1', createdBy: 'u', createdAt: 'c' } });
    expect(await getTeamAssignment('t1', 's1')).not.toHaveProperty('source');
    mockSend.mockResolvedValueOnce({});
    expect(await getTeamAssignment('t1', 's1')).toBeNull();
  });
});

describe('createTeamAssignmentIfAbsent', () => {
  it('writes a TeamAssignment with the same keys as createTeamAssignment, plus its source, only if absent', async () => {
    mockSend.mockResolvedValue({});
    expect(
      await createTeamAssignmentIfAbsent({ teamId: 't1', sessionId: 's1', createdBy: 'u', source: 'SESSION_ASSIGNMENT' })
    ).toBe(true);
    const input = mockSend.mock.calls[0][0].input;
    expect(input.Item).toMatchObject({
      PK: 'TEAM#t1',
      SK: 'ASSIGNMENT#s1',
      GSI1PK: 'SESSION#s1',
      GSI1SK: 'TEAM#t1',
      entityType: 'TeamAssignment',
      source: 'SESSION_ASSIGNMENT',
    });
    expect(input.ConditionExpression).toBe('attribute_not_exists(PK)');
  });

  it('keeps an existing assignment untouched and returns false', async () => {
    mockSend.mockRejectedValue(Object.assign(new Error('exists'), { name: 'ConditionalCheckFailedException' }));
    expect(
      await createTeamAssignmentIfAbsent({ teamId: 't1', sessionId: 's1', createdBy: 'u', source: 'SESSION_ASSIGNMENT' })
    ).toBe(false);
  });

  it('rethrows other errors', async () => {
    mockSend.mockRejectedValue(new Error('boom'));
    await expect(
      createTeamAssignmentIfAbsent({ teamId: 't1', sessionId: 's1', createdBy: 'u', source: 'SESSION_ASSIGNMENT' })
    ).rejects.toThrow('boom');
  });
});

describe('ReviewAssignment helpers', () => {
  it('getReviewAssignment reads one item with its source, or null', async () => {
    const { getReviewAssignment } = await import('./team-repository.js');
    mockSend.mockResolvedValueOnce({
      Item: { userId: 'u1', sessionId: 's1', createdBy: 'a', createdAt: 'c', source: 'SESSION_ASSIGNMENT' },
    });
    expect(await getReviewAssignment('u1', 's1')).toMatchObject({ source: 'SESSION_ASSIGNMENT' });
    expect(mockSend.mock.calls[0][0].input.Key).toEqual({ PK: 'USER#u1', SK: 'ASSIGNMENT#s1' });
    mockSend.mockResolvedValueOnce({});
    expect(await getReviewAssignment('u1', 's1')).toBeNull();
  });

  it('createReviewAssignmentIfAbsent writes the createReviewAssignment layout only when absent', async () => {
    const { createReviewAssignmentIfAbsent } = await import('./team-repository.js');
    mockSend.mockResolvedValueOnce({});
    expect(
      await createReviewAssignmentIfAbsent({ userId: 'u1', sessionId: 's1', createdBy: 'a', source: 'SESSION_ASSIGNMENT' })
    ).toBe(true);
    const input = mockSend.mock.calls[0][0].input;
    expect(input.Item).toMatchObject({
      PK: 'USER#u1',
      SK: 'ASSIGNMENT#s1',
      GSI1PK: 'SESSION#s1',
      GSI1SK: 'USER#u1',
      entityType: 'ReviewAssignment',
      createdBy: 'a',
      source: 'SESSION_ASSIGNMENT',
    });
    expect(input.ConditionExpression).toBe('attribute_not_exists(PK)');

    mockSend.mockRejectedValueOnce(Object.assign(new Error('exists'), { name: 'ConditionalCheckFailedException' }));
    expect(
      await createReviewAssignmentIfAbsent({ userId: 'u1', sessionId: 's1', createdBy: 'a', source: 'SESSION_ASSIGNMENT' })
    ).toBe(false);
  });
});

describe('getAllTeams', () => {
  it('reads every Scan page', async () => {
    const team = (id: string) => ({
      teamId: id,
      name: id,
      createdAt: 'c',
      updatedAt: 'u',
    });
    mockSend
      .mockResolvedValueOnce({ Items: [team('a')], LastEvaluatedKey: { PK: 'k1', SK: 'METADATA' } })
      .mockResolvedValueOnce({ Items: [team('b')] });

    const teams = await getAllTeams();

    expect(teams.map((t) => t.teamId)).toEqual(['a', 'b']);
    expect(mockSend.mock.calls[1][0].input.ExclusiveStartKey).toEqual({ PK: 'k1', SK: 'METADATA' });
  });
});
