import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockSend = vi.fn();
vi.mock('../utils/dynamodb-client.js', () => ({
  docClient: { send: (...args: unknown[]) => mockSend(...args) },
  TABLE_NAME: 'TestTable',
}));

import {
  createScreenTerm,
  getScreenTerm,
  listScreenTerms,
  approveScreenTermForTeam,
  setScreenTermStatus,
  editScreenTerm,
  deleteScreenTerms,
} from './screen-term-repository.js';
import { setBatchBackoffBaseMs } from '../utils/dynamodb-batch.js';
import type { ScreenTerm } from '../types/screen-text.js';

const term: ScreenTerm = {
  sessionId: 'session-1',
  mediaFileId: 'media-1',
  termKey: 'aaaabbbbccccdddd',
  term: 'Snowflake',
  status: 'CANDIDATE',
  approvedTeamIds: [],
  intervals: [{ startSec: 1, endSec: 9 }],
  lineCount: 2,
  createdAt: '2026-11-28T00:00:00.000Z',
  updatedAt: '2026-11-28T00:00:00.000Z',
};

function conditionalFailure(): Error {
  const error = new Error('ConditionalCheckFailedException');
  error.name = 'ConditionalCheckFailedException';
  return error;
}

beforeEach(() => {
  mockSend.mockReset();
  setBatchBackoffBaseMs(0);
});

describe('createScreenTerm', () => {
  it('writes into the session partition and refuses to overwrite', async () => {
    mockSend.mockResolvedValueOnce({});
    expect(await createScreenTerm(term)).toBe(true);
    const input = mockSend.mock.calls[0][0].input;
    expect(input.Item.PK).toBe('SESSION#session-1');
    expect(input.Item.SK).toBe('SCREENTERM#aaaabbbbccccdddd');
    expect(input.ConditionExpression).toBe('attribute_not_exists(PK)');

    mockSend.mockRejectedValueOnce(conditionalFailure());
    expect(await createScreenTerm(term)).toBe(false);
  });
});

describe('get / list', () => {
  const item = { ...term, PK: 'SESSION#session-1', SK: 'SCREENTERM#aaaabbbbccccdddd' };

  it('round-trips a term', async () => {
    mockSend.mockResolvedValueOnce({ Item: item });
    expect(await getScreenTerm('session-1', 'aaaabbbbccccdddd')).toEqual(term);
  });

  it('returns null when absent and defaults missing arrays', async () => {
    mockSend.mockResolvedValueOnce({});
    expect(await getScreenTerm('session-1', 'zzzz')).toBeNull();
    mockSend.mockResolvedValueOnce({ Items: [{ ...item, approvedTeamIds: undefined, intervals: undefined, lineCount: undefined }] });
    const [listed] = await listScreenTerms('session-1');
    expect(listed.approvedTeamIds).toEqual([]);
    expect(listed.intervals).toEqual([]);
    expect(listed.lineCount).toBe(0);
  });
});

describe('approveScreenTermForTeam', () => {
  it('appends the team once and marks the term approved', async () => {
    mockSend.mockResolvedValueOnce({});
    expect(await approveScreenTermForTeam('session-1', 'k', 'team-1', 'user-1')).toBe(true);
    const input = mockSend.mock.calls[0][0].input;
    expect(input.UpdateExpression).toContain('list_append');
    expect(input.ConditionExpression).toContain('NOT contains(approvedTeamIds, :teamId)');
    expect(input.ExpressionAttributeValues[':team']).toEqual(['team-1']);
  });

  it('is idempotent when the team already approved (term still exists)', async () => {
    mockSend.mockRejectedValueOnce(conditionalFailure());
    mockSend.mockResolvedValueOnce({ Item: { ...term, approvedTeamIds: ['team-1'] } });
    expect(await approveScreenTermForTeam('session-1', 'k', 'team-1', 'user-1')).toBe(true);
  });

  it('returns false when the term does not exist', async () => {
    mockSend.mockRejectedValueOnce(conditionalFailure());
    mockSend.mockResolvedValueOnce({});
    expect(await approveScreenTermForTeam('session-1', 'k', 'team-1', 'user-1')).toBe(false);
  });
});

describe('setScreenTermStatus / editScreenTerm', () => {
  it('sets the status conditionally', async () => {
    mockSend.mockResolvedValueOnce({});
    expect(await setScreenTermStatus('session-1', 'k', 'REJECTED', 'user-1')).toBe(true);
    expect(mockSend.mock.calls[0][0].input.ExpressionAttributeValues[':status']).toBe('REJECTED');
    mockSend.mockRejectedValueOnce(conditionalFailure());
    expect(await setScreenTermStatus('session-1', 'k', 'REJECTED', 'user-1')).toBe(false);
  });

  it('stores only the provided edit fields', async () => {
    mockSend.mockResolvedValueOnce({});
    expect(await editScreenTerm('session-1', 'k', { editedTerm: 'Snowflake Inc.', category: '製品' }, 'user-1')).toBe(true);
    const input = mockSend.mock.calls[0][0].input;
    expect(input.UpdateExpression).toContain('#editedTerm = :editedTerm');
    expect(input.UpdateExpression).toContain('#category = :category');
    expect(input.UpdateExpression).not.toContain('#reading');
  });

  it('returns false when editing a missing term', async () => {
    mockSend.mockRejectedValueOnce(conditionalFailure());
    expect(await editScreenTerm('session-1', 'k', { reading: 'x' }, 'user-1')).toBe(false);
  });
});

describe('deleteScreenTerms', () => {
  const items = [
    { ...term, termKey: 'a', status: 'CANDIDATE' },
    { ...term, termKey: 'b', status: 'REJECTED' },
    { ...term, termKey: 'c', status: 'APPROVED' },
  ];

  const deleted = () =>
    mockSend.mock.calls
      .filter((c) => c[0].input.RequestItems)
      .flatMap((c) => c[0].input.RequestItems.TestTable.map((r: { DeleteRequest: { Key: { SK: string } } }) => r.DeleteRequest.Key.SK));

  it('deletes only the requested statuses (re-extraction keeps APPROVED)', async () => {
    mockSend.mockImplementation(async (command: { input: { RequestItems?: unknown } }) =>
      command.input.RequestItems ? {} : { Items: items }
    );
    expect(await deleteScreenTerms('session-1', ['CANDIDATE', 'REJECTED'])).toBe(2);
    expect(deleted().sort()).toEqual(['SCREENTERM#a', 'SCREENTERM#b']);
  });

  it('deletes everything when no status filter is given (session deletion)', async () => {
    mockSend.mockImplementation(async (command: { input: { RequestItems?: unknown } }) =>
      command.input.RequestItems ? {} : { Items: items }
    );
    expect(await deleteScreenTerms('session-1')).toBe(3);
  });
});
