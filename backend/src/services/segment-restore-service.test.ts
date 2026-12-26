import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AuthUser } from '../utils/auth-middleware.js';

vi.mock('../repositories/session-repository.js', () => ({
  getSessionById: vi.fn(),
}));
vi.mock('../repositories/segment-repository.js', () => ({
  getSegmentRecord: vi.fn(),
}));
vi.mock('../repositories/consensus-repository.js', () => ({
  restoreDeletedSegment: vi.fn(),
}));
vi.mock('./access-control-service.js', () => ({
  isTeamMember: vi.fn(),
}));

import { restoreSegment } from './segment-restore-service.js';
import { getSessionById } from '../repositories/session-repository.js';
import { getSegmentRecord } from '../repositories/segment-repository.js';
import { restoreDeletedSegment } from '../repositories/consensus-repository.js';
import { isTeamMember } from './access-control-service.js';

const mockedGetSession = vi.mocked(getSessionById);
const mockedGetSegment = vi.mocked(getSegmentRecord);
const mockedRestore = vi.mocked(restoreDeletedSegment);
const mockedIsTeamMember = vi.mocked(isTeamMember);

const admin: AuthUser = {
  userId: 'admin-1',
  email: 'a@example.com',
  displayName: 'Admin',
  role: 'ADMIN',
};
const teamLeader: AuthUser = { ...admin, userId: 'tl-1', role: 'TEAM_LEADER' };

const baseSession = {
  sessionId: 's1',
  name: 'Session 1',
  status: 'IN_PROGRESS',
  assignedTeamId: 'team-1',
};

const deletedSegment = {
  pk: 'SESSION#s1',
  sk: 'SEGMENT#00001.000#seg-1',
  segmentId: 'seg-1',
  originalText: 'えーと',
  consensusStatus: 'CONFIRMED' as const,
  deleted: true,
};

describe('restoreSegment', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockedGetSession.mockResolvedValue(baseSession as never);
    mockedGetSegment.mockResolvedValue(deletedSegment);
    mockedRestore.mockResolvedValue(true);
    mockedIsTeamMember.mockResolvedValue(true);
  });

  it('restores a deleted segment to its original text for a team member', async () => {
    const result = await restoreSegment(teamLeader, 's1', 'seg-1');

    expect(mockedRestore).toHaveBeenCalledWith({
      sessionId: 's1',
      segmentId: 'seg-1',
      segmentPk: 'SESSION#s1',
      segmentSk: 'SEGMENT#00001.000#seg-1',
      restoredText: 'えーと',
      actorUserId: 'tl-1',
    });
    expect(result).toEqual({
      sessionId: 's1',
      segmentId: 'seg-1',
      sessionName: 'Session 1',
      restoredText: 'えーと',
    });
  });

  it('lets an ADMIN restore without a team check', async () => {
    mockedGetSession.mockResolvedValue({ ...baseSession, assignedTeamId: undefined } as never);

    await restoreSegment(admin, 's1', 'seg-1');

    expect(mockedIsTeamMember).not.toHaveBeenCalled();
    expect(mockedRestore).toHaveBeenCalled();
  });

  it('rejects a TEAM_LEADER who is not in the session team', async () => {
    mockedIsTeamMember.mockResolvedValue(false);

    await expect(restoreSegment(teamLeader, 's1', 'seg-1')).rejects.toMatchObject({
      statusCode: 403,
    });
    expect(mockedRestore).not.toHaveBeenCalled();
  });

  it('rejects a TEAM_LEADER when the session has no assigned team', async () => {
    mockedGetSession.mockResolvedValue({ ...baseSession, assignedTeamId: undefined } as never);

    await expect(restoreSegment(teamLeader, 's1', 'seg-1')).rejects.toMatchObject({
      statusCode: 403,
    });
  });

  it('returns 404 when the session does not exist', async () => {
    mockedGetSession.mockResolvedValue(null as never);

    await expect(restoreSegment(admin, 's1', 'seg-1')).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it('rejects a COMPLETED session', async () => {
    mockedGetSession.mockResolvedValue({ ...baseSession, status: 'COMPLETED' } as never);

    await expect(restoreSegment(admin, 's1', 'seg-1')).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(mockedRestore).not.toHaveBeenCalled();
  });

  it('returns 404 when the segment does not exist', async () => {
    mockedGetSegment.mockResolvedValue(null);

    await expect(restoreSegment(admin, 's1', 'seg-1')).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it('rejects a segment that is not deleted', async () => {
    mockedGetSegment.mockResolvedValue({ ...deletedSegment, deleted: false });

    await expect(restoreSegment(admin, 's1', 'seg-1')).rejects.toMatchObject({
      statusCode: 400,
      errorCode: 'SEGMENT_NOT_DELETED',
    });
    expect(mockedRestore).not.toHaveBeenCalled();
  });

  it('rejects when a concurrent restore already happened', async () => {
    mockedRestore.mockResolvedValue(false);

    await expect(restoreSegment(admin, 's1', 'seg-1')).rejects.toMatchObject({
      statusCode: 400,
      errorCode: 'SEGMENT_NOT_DELETED',
    });
  });
  it('refuses to restore a segment that was replaced by a split', async () => {
    mockedGetSegment.mockResolvedValue({ ...deletedSegment, splitInto: ['a', 'b'] } as never);
    await expect(restoreSegment(admin, 's1', 'seg-1')).rejects.toMatchObject({
      errorCode: 'SEGMENT_ALREADY_SPLIT',
    });
    expect(mockedRestore).not.toHaveBeenCalled();
  });
});
