import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockSend = vi.fn();
vi.mock('../utils/dynamodb-client.js', () => ({
  docClient: { send: (...args: unknown[]) => mockSend(...args) },
  TABLE_NAME: 'TestTable',
}));

import {
  createGlossaryTerm,
  getGlossaryTerm,
  listGlossaryTerms,
  countGlossaryTerms,
  updateGlossaryTermFields,
  replaceGlossaryTerm,
  deleteGlossaryTerm,
} from './glossary-repository.js';
import type { GlossaryTerm } from '../types/screen-text.js';

const term: GlossaryTerm = {
  teamId: 'team-1',
  termKey: 'aaaabbbbccccdddd',
  term: 'Snowflake',
  reading: 'スノーフレーク',
  source: 'MANUAL',
  approvedBy: 'user-1',
  createdAt: '2026-11-28T00:00:00.000Z',
  updatedAt: '2026-11-28T00:00:00.000Z',
};

function conditionalFailure(name = 'ConditionalCheckFailedException'): Error {
  const error = new Error(name);
  error.name = name;
  return error;
}

beforeEach(() => {
  mockSend.mockReset();
});

describe('createGlossaryTerm', () => {
  it('writes into the team partition with a conditional put', async () => {
    mockSend.mockResolvedValue({});
    expect(await createGlossaryTerm(term)).toBe(true);
    const input = mockSend.mock.calls[0][0].input;
    expect(input.Item.PK).toBe('TEAM#team-1');
    expect(input.Item.SK).toBe('GLOSSARY#aaaabbbbccccdddd');
    expect(input.Item.entityType).toBe('GlossaryTerm');
    expect(input.ConditionExpression).toBe('attribute_not_exists(PK)');
  });

  it('returns false for a duplicate and rethrows other errors', async () => {
    mockSend.mockRejectedValueOnce(conditionalFailure());
    expect(await createGlossaryTerm(term)).toBe(false);
    mockSend.mockRejectedValueOnce(new Error('boom'));
    await expect(createGlossaryTerm(term)).rejects.toThrow('boom');
  });
});

describe('getGlossaryTerm / listGlossaryTerms', () => {
  const item = { ...term, PK: 'TEAM#team-1', SK: 'GLOSSARY#aaaabbbbccccdddd' };

  it('gets one term and returns null when missing', async () => {
    mockSend.mockResolvedValueOnce({ Item: item });
    expect(await getGlossaryTerm('team-1', 'aaaabbbbccccdddd')).toEqual(term);
    mockSend.mockResolvedValueOnce({});
    expect(await getGlossaryTerm('team-1', 'zzzz')).toBeNull();
  });

  it('lists only the given team partition (team isolation)', async () => {
    mockSend.mockResolvedValue({ Items: [item] });
    const terms = await listGlossaryTerms('team-1');
    const input = mockSend.mock.calls[0][0].input;
    expect(input.ExpressionAttributeValues[':pk']).toBe('TEAM#team-1');
    expect(input.ExpressionAttributeValues[':prefix']).toBe('GLOSSARY#');
    expect(terms).toEqual([term]);
  });
});

describe('countGlossaryTerms', () => {
  it('sums pages with a strongly consistent COUNT query', async () => {
    mockSend
      .mockResolvedValueOnce({ Count: 1000, LastEvaluatedKey: { PK: 'x' } })
      .mockResolvedValueOnce({ Count: 234 });
    expect(await countGlossaryTerms('team-1')).toBe(1234);
    const input = mockSend.mock.calls[0][0].input;
    expect(input.Select).toBe('COUNT');
    expect(input.ConsistentRead).toBe(true);
  });
});

describe('updateGlossaryTermFields', () => {
  it('sets provided optional fields and removes the missing ones', async () => {
    mockSend.mockResolvedValue({});
    expect(await updateGlossaryTermFields('team-1', 'k', { term: 'Snowflake', reading: 'リーディング' })).toBe(true);
    const input = mockSend.mock.calls[0][0].input;
    expect(input.UpdateExpression).toContain('SET #term = :term');
    expect(input.UpdateExpression).toContain('#reading = :reading');
    expect(input.UpdateExpression).toMatch(/REMOVE #category, #note$/);
    expect(input.ConditionExpression).toBe('attribute_exists(PK)');
  });

  it('returns false when the term no longer exists', async () => {
    mockSend.mockRejectedValue(conditionalFailure());
    expect(await updateGlossaryTermFields('team-1', 'k', { term: 'x' })).toBe(false);
  });
});

describe('replaceGlossaryTerm', () => {
  const replacement = { ...term, termKey: 'newnewnewnewnew1' };

  it('creates the new key and deletes the old one in one transaction', async () => {
    mockSend.mockResolvedValue({});
    expect(await replaceGlossaryTerm('team-1', 'aaaabbbbccccdddd', replacement)).toBe('REPLACED');
    const items = mockSend.mock.calls[0][0].input.TransactItems;
    expect(items[0].Put.Item.SK).toBe('GLOSSARY#newnewnewnewnew1');
    expect(items[1].Delete.Key.SK).toBe('GLOSSARY#aaaabbbbccccdddd');
  });

  it('reports a duplicate when the new key exists, and not-found when the old key is gone', async () => {
    const dup = conditionalFailure('TransactionCanceledException') as Error & { CancellationReasons: unknown };
    dup.CancellationReasons = [{ Code: 'ConditionalCheckFailed' }, { Code: 'None' }];
    mockSend.mockRejectedValueOnce(dup);
    expect(await replaceGlossaryTerm('team-1', 'a', replacement)).toBe('DUPLICATE');

    const gone = conditionalFailure('TransactionCanceledException') as Error & { CancellationReasons: unknown };
    gone.CancellationReasons = [{ Code: 'None' }, { Code: 'ConditionalCheckFailed' }];
    mockSend.mockRejectedValueOnce(gone);
    expect(await replaceGlossaryTerm('team-1', 'a', replacement)).toBe('NOT_FOUND');
  });
});

describe('deleteGlossaryTerm', () => {
  it('deletes conditionally and reports whether it existed', async () => {
    mockSend.mockResolvedValueOnce({});
    expect(await deleteGlossaryTerm('team-1', 'k')).toBe(true);
    mockSend.mockRejectedValueOnce(conditionalFailure());
    expect(await deleteGlossaryTerm('team-1', 'k')).toBe(false);
  });
});
