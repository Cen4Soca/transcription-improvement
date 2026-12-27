import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockSend = vi.fn();
vi.mock('../utils/dynamodb-client.js', () => ({
  docClient: { send: (...args: unknown[]) => mockSend(...args) },
  TABLE_NAME: 'TestTable',
}));

import {
  computeLineHash,
  putScreenLines,
  listScreenLines,
  putScreenTermSources,
  listScreenTermSources,
  deleteScreenTextGenerations,
  deleteScreenTextGeneration,
} from './screen-text-repository.js';
import { setBatchBackoffBaseMs } from '../utils/dynamodb-batch.js';
import type { ScreenLine, ScreenTermSource } from '../types/screen-text.js';

const line: ScreenLine = {
  mediaFileId: 'media-1',
  jobId: 'job-2',
  text: 'Amazon Transcribe 導入効果',
  textKey: 'AmazonTranscribe導入効果',
  startSec: 103.6,
  endSec: 150,
  confidence: 99.2,
};

beforeEach(() => {
  mockSend.mockReset();
  setBatchBackoffBaseMs(0);
});

describe('computeLineHash', () => {
  it('is deterministic, 8 hex chars, and depends on text and start time', () => {
    const a = computeLineHash('abc', 1);
    expect(a).toMatch(/^[0-9a-f]{8}$/);
    expect(computeLineHash('abc', 1)).toBe(a);
    expect(computeLineHash('abd', 1)).not.toBe(a);
    expect(computeLineHash('abc', 2)).not.toBe(a);
  });
});

describe('putScreenLines', () => {
  it('writes items in the media partition with a time-sortable SK and no derived fields', async () => {
    mockSend.mockResolvedValue({});
    await putScreenLines([line]);
    const item = mockSend.mock.calls[0][0].input.RequestItems.TestTable[0].PutRequest.Item;
    expect(item.PK).toBe('MEDIA#media-1');
    expect(item.SK).toBe(`SCREENLINE#job-2#00103.600#${computeLineHash(line.textKey, line.startSec)}`);
    expect(item.entityType).toBe('ScreenLine');
    expect(item.text).toBe(line.text);
    expect(item.startSec).toBe(103.6);
    expect(item.endSec).toBe(150);
    expect(item.textKey).toBeUndefined(); // derived on read
  });

  it('is idempotent: the same line always targets the same key', async () => {
    mockSend.mockResolvedValue({});
    await putScreenLines([line]);
    await putScreenLines([line]);
    const sk = (n: number) => mockSend.mock.calls[n][0].input.RequestItems.TestTable[0].PutRequest.Item.SK;
    expect(sk(0)).toBe(sk(1));
  });

  it('does nothing for an empty list', async () => {
    await putScreenLines([]);
    expect(mockSend).not.toHaveBeenCalled();
  });
});

describe('listScreenLines', () => {
  it('queries one generation by prefix and derives textKey from the text', async () => {
    mockSend.mockResolvedValue({
      Items: [
        { mediaFileId: 'media-1', jobId: 'job-2', text: 'Amazon Transcribe 導入効果', startSec: 103.6, endSec: 150, confidence: 99.2 },
      ],
    });
    const lines = await listScreenLines('media-1', 'job-2');
    const input = mockSend.mock.calls[0][0].input;
    expect(input.ExpressionAttributeValues[':pk']).toBe('MEDIA#media-1');
    expect(input.ExpressionAttributeValues[':prefix']).toBe('SCREENLINE#job-2#');
    expect(lines).toEqual([line]);
  });

  it('follows pagination', async () => {
    mockSend
      .mockResolvedValueOnce({ Items: [{ text: 'a', startSec: 1, endSec: 2, confidence: 90, mediaFileId: 'm', jobId: 'j' }], LastEvaluatedKey: { PK: 'x' } })
      .mockResolvedValueOnce({ Items: [{ text: 'b', startSec: 3, endSec: 4, confidence: 90, mediaFileId: 'm', jobId: 'j' }] });
    const lines = await listScreenLines('m', 'j');
    expect(lines.map((l) => l.text)).toEqual(['a', 'b']);
  });
});

describe('term sources', () => {
  const source: ScreenTermSource = {
    mediaFileId: 'media-1',
    jobId: 'job-2',
    termKey: 'abcd1234abcd1234',
    term: 'Snowflake',
    intervals: [{ startSec: 1, endSec: 5 }],
    lineCount: 3,
  };

  it('puts and lists extracted terms by generation', async () => {
    mockSend.mockResolvedValue({});
    await putScreenTermSources([source]);
    const item = mockSend.mock.calls[0][0].input.RequestItems.TestTable[0].PutRequest.Item;
    expect(item.PK).toBe('MEDIA#media-1');
    expect(item.SK).toBe('TERMSRC#job-2#abcd1234abcd1234');

    mockSend.mockReset();
    mockSend.mockResolvedValue({ Items: [item] });
    expect(await listScreenTermSources('media-1', 'job-2')).toEqual([source]);
    expect(mockSend.mock.calls[0][0].input.ExpressionAttributeValues[':prefix']).toBe('TERMSRC#job-2#');
  });

  it('round-trips the familiarity score and reason; omits them when absent', async () => {
    const scored: ScreenTermSource = { ...source, familiarity: 4, familiarityReason: '広く知られた製品名' };
    mockSend.mockResolvedValue({});
    await putScreenTermSources([scored, { ...source, termKey: 'ffff0000ffff0000' }]);
    const [withScore, withoutScore] = mockSend.mock.calls[0][0].input.RequestItems.TestTable.map(
      (request: { PutRequest: { Item: Record<string, unknown> } }) => request.PutRequest.Item
    );
    expect(withScore).toMatchObject({ familiarity: 4, familiarityReason: '広く知られた製品名' });
    expect(withoutScore).not.toHaveProperty('familiarity');

    mockSend.mockReset();
    mockSend.mockResolvedValue({ Items: [withScore, withoutScore] });
    const [readScored, readPlain] = await listScreenTermSources('media-1', 'job-2');
    expect(readScored).toEqual(scored);
    expect(readPlain).not.toHaveProperty('familiarity');
    expect(readPlain).not.toHaveProperty('familiarityReason');
  });
});

describe('deleting generations', () => {
  const keys = (prefix: string, jobs: string[]) =>
    jobs.map((j) => ({ PK: 'MEDIA#media-1', SK: `${prefix}${j}#x` }));

  function arrange() {
    mockSend.mockImplementation(async (command: { input: Record<string, unknown> }) => {
      const input = command.input as {
        ExpressionAttributeValues?: Record<string, string>;
        RequestItems?: unknown;
      };
      if (input.RequestItems) return {};
      const prefix = input.ExpressionAttributeValues?.[':prefix'];
      if (prefix === 'SCREENLINE#') return { Items: keys('SCREENLINE#', ['old', 'new']) };
      if (prefix === 'TERMSRC#') return { Items: keys('TERMSRC#', ['old', 'new']) };
      if (prefix === 'SCREENLINE#old#') return { Items: keys('SCREENLINE#', ['old']) };
      if (prefix === 'TERMSRC#old#') return { Items: keys('TERMSRC#', ['old']) };
      return { Items: [] };
    });
  }

  const deletedSks = () =>
    mockSend.mock.calls
      .filter((c) => c[0].input.RequestItems)
      .flatMap((c) => c[0].input.RequestItems.TestTable.map((r: { DeleteRequest: { Key: { SK: string } } }) => r.DeleteRequest.Key.SK));

  it('keeps the given generation and deletes the rest', async () => {
    arrange();
    const count = await deleteScreenTextGenerations('media-1', 'new');
    expect(count).toBe(2);
    expect(deletedSks().sort()).toEqual(['SCREENLINE#old#x', 'TERMSRC#old#x']);
  });

  it('deletes everything when no generation is kept (media deletion)', async () => {
    arrange();
    expect(await deleteScreenTextGenerations('media-1')).toBe(4);
  });

  it('deletes a single generation (cleanup of a failed run)', async () => {
    arrange();
    expect(await deleteScreenTextGeneration('media-1', 'old')).toBe(2);
    expect(deletedSks().sort()).toEqual(['SCREENLINE#old#x', 'TERMSRC#old#x']);
  });

  it('does not issue a batch write when nothing matches', async () => {
    mockSend.mockResolvedValue({ Items: [] });
    expect(await deleteScreenTextGenerations('media-1', 'new')).toBe(0);
    expect(mockSend.mock.calls.some((c) => c[0].input.RequestItems)).toBe(false);
  });
});
