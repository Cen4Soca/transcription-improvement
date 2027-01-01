import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';

vi.mock('../utils/auth-middleware.js', () => ({ extractUser: vi.fn() }));
vi.mock('../services/access-control-service.js', () => ({ checkSessionAccess: vi.fn() }));
vi.mock('../utils/dynamodb-client.js', () => ({
  docClient: { send: vi.fn() },
  TABLE_NAME: 'TestTable',
}));

import { docClient } from '../utils/dynamodb-client.js';
import { hashOriginalText } from '../services/draft-suggestion-service.js';
import { handler } from './get-segments.js';

const mockedSend = vi.mocked(docClient.send);

function item(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    segmentId: 'seg1',
    sessionId: 's1',
    startTime: 0,
    endTime: 1,
    originalText: 'original',
    consensusStatus: 'UNDECIDED',
    ...overrides,
  };
}

async function getSegments(): Promise<Array<Record<string, unknown>>> {
  const result = (await handler({
    pathParameters: { sessionId: 's1' },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer)) as { body: string };
  return JSON.parse(result.body).data.segments;
}

describe('get-segments draftText', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns draftText only when the hash matches, and no internal attributes', async () => {
    mockedSend.mockResolvedValue({
      Items: [
        item({
          draftText: 'draft',
          draftBaseHash: hashOriginalText('original'),
          draftVersion: 'v1',
          draftGeneratedAt: '2025-01-01T00:00:00.000Z',
        }),
      ],
    } as never);
    const [segment] = await getSegments();
    expect(segment!['draftText']).toBe('draft');
    expect(segment).not.toHaveProperty('draftBaseHash');
    expect(segment).not.toHaveProperty('draftVersion');
    expect(segment).not.toHaveProperty('draftGeneratedAt');
  });

  it('omits draftText when the original text changed', async () => {
    mockedSend.mockResolvedValue({
      Items: [item({ originalText: 'edited', draftText: 'draft', draftBaseHash: hashOriginalText('original') })],
    } as never);
    const [segment] = await getSegments();
    expect(segment).not.toHaveProperty('draftText');
  });

  it('omits draftText when there is no hash or no draft', async () => {
    mockedSend.mockResolvedValue({
      Items: [item({ draftText: 'draft' }), item({ segmentId: 'seg2' })],
    } as never);
    const segments = await getSegments();
    expect(segments[0]).not.toHaveProperty('draftText');
    expect(segments[1]).not.toHaveProperty('draftText');
  });
});

describe('get-segments pagination', () => {
  beforeEach(() => vi.clearAllMocks());

  it('follows LastEvaluatedKey and returns the segments of every page in order', async () => {
    const lastKey = { PK: 'SESSION#s1', SK: 'SEGMENT#0001' };
    mockedSend
      .mockResolvedValueOnce({
        Items: [item({ segmentId: 'seg1' }), item({ segmentId: 'seg2' })],
        LastEvaluatedKey: lastKey,
      } as never)
      .mockResolvedValueOnce({ Items: [item({ segmentId: 'seg3' })] } as never);

    const segments = await getSegments();

    expect(segments.map((s) => s['segmentId'])).toEqual(['seg1', 'seg2', 'seg3']);
    expect(mockedSend).toHaveBeenCalledTimes(2);
    expect((mockedSend.mock.calls[1]![0] as { input: Record<string, unknown> }).input['ExclusiveStartKey']).toEqual(
      lastKey
    );
  });
});
