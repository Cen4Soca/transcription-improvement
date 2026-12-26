import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getSegmentRecord } from '../repositories/segment-repository.js';
import { handler, type CorrectionConfirmedEvent } from './consensus-aggregation.js';

const mockSend = vi.hoisted(() => vi.fn());
const mockEventBridgeSend = vi.hoisted(() => vi.fn().mockResolvedValue({}));

vi.mock('@aws-sdk/lib-dynamodb', () => ({
  PutCommand: vi.fn().mockImplementation(function (params) { return params; }),
  QueryCommand: vi.fn().mockImplementation(function (params) { return params; }),
  UpdateCommand: vi.fn().mockImplementation(function (params) { return params; }),
}));

vi.mock('@aws-sdk/client-eventbridge', () => {
  return {
    EventBridgeClient: class {
      send = mockEventBridgeSend;
    },
    PutEventsCommand: vi.fn().mockImplementation(function (params) { return params; }),
  };
});

vi.mock('../utils/dynamodb-client.js', () => ({
  docClient: { send: (...args: unknown[]) => mockSend(...args) },
  TABLE_NAME: 'TestTable',
}));

vi.mock('../repositories/segment-repository.js', () => ({
  getSegmentRecord: vi.fn().mockResolvedValue({ segmentId: 'seg-001' }),
}));

function createEvent(overrides: Partial<{
  sessionId: string;
  segmentId: string;
  userId: string;
}> = {}): CorrectionConfirmedEvent {
  return {
    source: 'transcription-review-app',
    'detail-type': 'CorrectionConfirmed',
    detail: {
      sessionId: overrides.sessionId ?? 'session-123',
      segmentId: overrides.segmentId ?? 'seg-001',
      userId: overrides.userId ?? 'user-1',
      correctionId: 'corr-001',
    },
  };
}

describe('consensus-aggregation handler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('does nothing when session is not found', async () => {
    // getSessionMetadata returns no items
    mockSend.mockResolvedValueOnce({ Items: [] });

    await handler(createEvent());

    // Only 1 call (getSessionMetadata), no further processing
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  it('does nothing when not all reviewers have submitted and partial aggregation is disabled', async () => {
    // getSessionMetadata
    mockSend.mockResolvedValueOnce({
      Items: [{
        sessionId: 'session-123',
        assignedReviewerCount: 3,
        consensusThreshold: 66,
        partialAggregationEnabled: false,
      }],
    });
    // getSegmentCorrections - only 1 reviewer submitted
    mockSend.mockResolvedValueOnce({
      Items: [
        { userId: 'user-1', afterText: 'answer A' },
      ],
    });

    await handler(createEvent());

    // 2 calls: getSessionMetadata + getSegmentCorrections, no consensus computation
    expect(mockSend).toHaveBeenCalledTimes(2);
  });

  it('triggers partial aggregation when enabled and majority threshold met', async () => {
    // getSessionMetadata - 5 reviewers, partial enabled
    mockSend.mockResolvedValueOnce({
      Items: [{
        sessionId: 'session-123',
        assignedReviewerCount: 5,
        consensusThreshold: 60,
        partialAggregationEnabled: true,
      }],
    });
    // getSegmentCorrections - 3 out of 5 submitted (ceil(5/2) = 3)
    mockSend.mockResolvedValueOnce({
      Items: [
        { userId: 'user-1', afterText: 'answer A' },
        { userId: 'user-2', afterText: 'answer A' },
        { userId: 'user-3', afterText: 'answer A' },
      ],
    });
    // saveConsensusResult (PutCommand)
    mockSend.mockResolvedValueOnce({});
    // updateSegmentConsensusStatus - query for segment SK
    mockSend.mockResolvedValueOnce({
      Items: [{ PK: 'SESSION#session-123', SK: 'SEGMENT#00001.000#seg-001' }],
    });
    // updateSegmentConsensusStatus - update
    mockSend.mockResolvedValueOnce({});

    await handler(createEvent());

    // 3/5 = 60% >= 60% threshold → CONFIRMED
    // Calls: getSession + getCorrections + saveConsensus + querySegment + updateSegment = 5
    expect(mockSend).toHaveBeenCalledTimes(5);
    expect(mockEventBridgeSend).toHaveBeenCalledTimes(1); // ConsensusResultConfirmed event
  });

  it('does not trigger partial aggregation when below majority threshold', async () => {
    // getSessionMetadata - 5 reviewers, partial enabled
    mockSend.mockResolvedValueOnce({
      Items: [{
        sessionId: 'session-123',
        assignedReviewerCount: 5,
        consensusThreshold: 60,
        partialAggregationEnabled: true,
      }],
    });
    // getSegmentCorrections - only 2 out of 5 submitted (below ceil(5/2) = 3)
    mockSend.mockResolvedValueOnce({
      Items: [
        { userId: 'user-1', afterText: 'answer A' },
        { userId: 'user-2', afterText: 'answer A' },
      ],
    });

    await handler(createEvent());

    // Only 2 calls: getSessionMetadata + getSegmentCorrections
    expect(mockSend).toHaveBeenCalledTimes(2);
  });

  it('marks as CONFLICT when all reviewers submitted but threshold not met', async () => {
    // getSessionMetadata
    mockSend.mockResolvedValueOnce({
      Items: [{
        sessionId: 'session-123',
        assignedReviewerCount: 3,
        consensusThreshold: 80,
        partialAggregationEnabled: false,
      }],
    });
    // getSegmentCorrections - all 3 submitted, all different
    mockSend.mockResolvedValueOnce({
      Items: [
        { userId: 'user-1', afterText: 'answer A' },
        { userId: 'user-2', afterText: 'answer B' },
        { userId: 'user-3', afterText: 'answer C' },
      ],
    });
    // updateSegmentConsensusStatus - query for segment SK
    mockSend.mockResolvedValueOnce({
      Items: [{ PK: 'SESSION#session-123', SK: 'SEGMENT#00001.000#seg-001' }],
    });
    // updateSegmentConsensusStatus - update
    mockSend.mockResolvedValueOnce({});

    await handler(createEvent());

    // Calls: getSession + getCorrections + querySegment + updateSegment = 4
    expect(mockSend).toHaveBeenCalledTimes(4);
    // ConflictDetected event emitted
    expect(mockEventBridgeSend).toHaveBeenCalledTimes(1);
  });

  it('does NOT mark as CONFLICT during partial aggregation when threshold not met', async () => {
    // getSessionMetadata - 5 reviewers, partial enabled
    mockSend.mockResolvedValueOnce({
      Items: [{
        sessionId: 'session-123',
        assignedReviewerCount: 5,
        consensusThreshold: 80,
        partialAggregationEnabled: true,
      }],
    });
    // getSegmentCorrections - 3 out of 5 submitted, all different
    mockSend.mockResolvedValueOnce({
      Items: [
        { userId: 'user-1', afterText: 'answer A' },
        { userId: 'user-2', afterText: 'answer B' },
        { userId: 'user-3', afterText: 'answer C' },
      ],
    });

    await handler(createEvent());

    // Partial aggregation triggered (3 >= ceil(5/2)=3), but threshold not met (33% < 80%)
    // Since not all reviewers completed, should NOT mark as CONFLICT — just do nothing
    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(mockEventBridgeSend).not.toHaveBeenCalled();
  });

  it('confirms consensus when all reviewers agree', async () => {
    // getSessionMetadata
    mockSend.mockResolvedValueOnce({
      Items: [{
        sessionId: 'session-123',
        assignedReviewerCount: 3,
        consensusThreshold: 66,
        partialAggregationEnabled: false,
      }],
    });
    // getSegmentCorrections - all 3 agree
    mockSend.mockResolvedValueOnce({
      Items: [
        { userId: 'user-1', afterText: 'correct text' },
        { userId: 'user-2', afterText: 'correct text' },
        { userId: 'user-3', afterText: 'correct text' },
      ],
    });
    // saveConsensusResult
    mockSend.mockResolvedValueOnce({});
    // updateSegmentConsensusStatus - query
    mockSend.mockResolvedValueOnce({
      Items: [{ PK: 'SESSION#session-123', SK: 'SEGMENT#00001.000#seg-001' }],
    });
    // updateSegmentConsensusStatus - update
    mockSend.mockResolvedValueOnce({});

    await handler(createEvent());

    // 100% >= 66% → CONFIRMED
    expect(mockSend).toHaveBeenCalledTimes(5);
    expect(mockEventBridgeSend).toHaveBeenCalledTimes(1);
  });

  it('defaults partialAggregationEnabled to false when not set in session', async () => {
    // getSessionMetadata - no partialAggregationEnabled field
    mockSend.mockResolvedValueOnce({
      Items: [{
        sessionId: 'session-123',
        assignedReviewerCount: 5,
        consensusThreshold: 60,
      }],
    });
    // getSegmentCorrections - 3 out of 5 submitted
    mockSend.mockResolvedValueOnce({
      Items: [
        { userId: 'user-1', afterText: 'answer A' },
        { userId: 'user-2', afterText: 'answer A' },
        { userId: 'user-3', afterText: 'answer A' },
      ],
    });

    await handler(createEvent());

    // partialAggregationEnabled defaults to false, so no partial trigger
    // 3 < 5 total reviewers, so wait
    expect(mockSend).toHaveBeenCalledTimes(2);
  });
  describe('ConsensusResult overwrite protection', () => {
    function mockConfirmableSegment(): void {
      mockSend.mockResolvedValueOnce({
        Items: [{
          sessionId: 'session-123',
          assignedReviewerCount: 3,
          consensusThreshold: 66,
          partialAggregationEnabled: false,
        }],
      });
      mockSend.mockResolvedValueOnce({
        Items: [
          { userId: 'user-1', afterText: 'correct text' },
          { userId: 'user-2', afterText: 'correct text' },
          { userId: 'user-3', afterText: 'correct text' },
        ],
      });
    }

    it('sends the ConsensusResult PutCommand with an attribute_not_exists condition on PK and SK', async () => {
      mockConfirmableSegment();
      mockSend.mockResolvedValue({});
      mockSend.mockResolvedValueOnce({
        Items: [{ PK: 'SESSION#session-123', SK: 'SEGMENT#00001.000#seg-001' }],
      });

      await handler(createEvent());

      const putCalls = mockSend.mock.calls
        .map((c) => c[0] as Record<string, unknown>)
        .filter((cmd) => cmd['Item'] !== undefined);
      expect(putCalls).toHaveLength(1);
      expect(putCalls[0]).toMatchObject({
        TableName: 'TestTable',
        ConditionExpression: 'attribute_not_exists(PK) AND attribute_not_exists(SK)',
        Item: {
          PK: 'SESSION#session-123',
          SK: 'CONSENSUS#seg-001',
          entityType: 'ConsensusResult',
        },
      });
    });

    it('does not overwrite an existing result when the conditional check fails', async () => {
      mockConfirmableSegment();
      const conditionalError = Object.assign(new Error('The conditional request failed'), {
        name: 'ConditionalCheckFailedException',
      });
      mockSend.mockRejectedValueOnce(conditionalError);

      await expect(handler(createEvent())).rejects.toThrow('The conditional request failed');

      // session query + corrections query + the single rejected Put; nothing else is written
      expect(mockSend).toHaveBeenCalledTimes(3);
      const commands = mockSend.mock.calls.map((c) => c[0] as Record<string, unknown>);
      expect(commands.some((cmd) => cmd['UpdateExpression'] !== undefined)).toBe(false);
      expect(mockEventBridgeSend).not.toHaveBeenCalled();
    });
  });
});

describe('consensus-aggregation handler - DELETE corrections', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const sessionItem = {
    Items: [{
      sessionId: 'session-123',
      assignedReviewerCount: 3,
      consensusThreshold: 66,
      partialAggregationEnabled: false,
    }],
  };

  it('marks the segment as deleted when 2 of 3 reviewers vote DELETE', async () => {
    mockSend.mockResolvedValueOnce(sessionItem);
    mockSend.mockResolvedValueOnce({
      Items: [
        { userId: 'user-1', correctionType: 'DELETE', afterText: '__DELETED__' },
        { userId: 'user-2', correctionType: 'DELETE', afterText: '__DELETED__' },
        { userId: 'user-3', correctionType: 'TEXT', afterText: 'keep this' },
      ],
    });
    mockSend.mockResolvedValueOnce({}); // saveConsensusResult
    mockSend.mockResolvedValueOnce({
      Items: [{ PK: 'SESSION#session-123', SK: 'SEGMENT#00001.000#seg-001' }],
    });
    mockSend.mockResolvedValueOnce({}); // update segment

    await handler(createEvent());

    const putCall = mockSend.mock.calls[2]?.[0] as { Item: Record<string, unknown> };
    expect(putCall.Item['consensusText']).toBe('__DELETED__');
    expect(putCall.Item['deleted']).toBe(true);

    const updateCall = mockSend.mock.calls[4]?.[0] as {
      UpdateExpression: string;
      ExpressionAttributeValues: Record<string, unknown>;
    };
    expect(updateCall.UpdateExpression).toContain('deleted = :deleted');
    expect(updateCall.ExpressionAttributeValues[':deleted']).toBe(true);
  });

  it('does not set deleted for a regular TEXT consensus', async () => {
    mockSend.mockResolvedValueOnce(sessionItem);
    mockSend.mockResolvedValueOnce({
      Items: [
        { userId: 'user-1', correctionType: 'TEXT', afterText: 'same' },
        { userId: 'user-2', correctionType: 'TEXT', afterText: 'same' },
        { userId: 'user-3', correctionType: 'TEXT', afterText: 'same' },
      ],
    });
    mockSend.mockResolvedValueOnce({});
    mockSend.mockResolvedValueOnce({
      Items: [{ PK: 'SESSION#session-123', SK: 'SEGMENT#00001.000#seg-001' }],
    });
    mockSend.mockResolvedValueOnce({});

    await handler(createEvent());

    const putCall = mockSend.mock.calls[2]?.[0] as { Item: Record<string, unknown> };
    expect(putCall.Item['deleted']).toBeUndefined();
    const updateCall = mockSend.mock.calls[4]?.[0] as { UpdateExpression: string };
    expect(updateCall.UpdateExpression).not.toContain('deleted');
  });

  it('marks CONFLICT when DELETE and TEXT votes are split below the threshold', async () => {
    mockSend.mockResolvedValueOnce(sessionItem);
    mockSend.mockResolvedValueOnce({
      Items: [
        { userId: 'user-1', correctionType: 'DELETE', afterText: '__DELETED__' },
        { userId: 'user-2', correctionType: 'TEXT', afterText: 'text A' },
        { userId: 'user-3', correctionType: 'TEXT', afterText: 'text B' },
      ],
    });
    mockSend.mockResolvedValueOnce({
      Items: [{ PK: 'SESSION#session-123', SK: 'SEGMENT#00001.000#seg-001' }],
    });
    mockSend.mockResolvedValueOnce({});

    await handler(createEvent());

    const updateCall = mockSend.mock.calls[3]?.[0] as {
      ExpressionAttributeValues: Record<string, unknown>;
    };
    expect(updateCall.ExpressionAttributeValues[':status']).toBe('CONFLICT');
  });

  it('does not count SPEAKER corrections as votes', async () => {
    mockSend.mockResolvedValueOnce(sessionItem);
    // Only 2 voting corrections; the SPEAKER one (afterText: '') must be ignored,
    // so quorum (3 reviewers) is not reached and nothing is aggregated.
    mockSend.mockResolvedValueOnce({
      Items: [
        { userId: 'user-1', correctionType: 'TEXT', afterText: 'same' },
        { userId: 'user-2', correctionType: 'TEXT', afterText: 'same' },
        { userId: 'user-3', correctionType: 'SPEAKER', afterText: '' },
      ],
    });

    await handler(createEvent());

    expect(mockSend).toHaveBeenCalledTimes(2);
  });

  it('lets a later TEXT correction supersede an earlier DELETE from the same reviewer', async () => {
    mockSend.mockResolvedValueOnce(sessionItem);
    mockSend.mockResolvedValueOnce({
      Items: [
        { userId: 'user-1', correctionType: 'DELETE', afterText: '__DELETED__' },
        { userId: 'user-1', correctionType: 'TEXT', afterText: 'same' },
        { userId: 'user-2', correctionType: 'TEXT', afterText: 'same' },
        { userId: 'user-3', correctionType: 'TEXT', afterText: 'same' },
      ],
    });
    mockSend.mockResolvedValueOnce({});
    mockSend.mockResolvedValueOnce({
      Items: [{ PK: 'SESSION#session-123', SK: 'SEGMENT#00001.000#seg-001' }],
    });
    mockSend.mockResolvedValueOnce({});

    await handler(createEvent());

    const putCall = mockSend.mock.calls[2]?.[0] as { Item: Record<string, unknown> };
    expect(putCall.Item['consensusText']).toBe('same');
    expect(putCall.Item['deleted']).toBeUndefined();
  });
});

describe('consensus-aggregation handler - split segments', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('does nothing for a segment that was replaced by a split', async () => {
    // getSessionMetadata
    mockSend.mockResolvedValueOnce({
      Items: [{
        sessionId: 'session-123',
        assignedReviewerCount: 3,
        consensusThreshold: 66,
        partialAggregationEnabled: false,
      }],
    });
    vi.mocked(getSegmentRecord).mockResolvedValueOnce({ splitInto: ['a', 'b'] } as never);
    await handler(createEvent());
    // Only getSessionMetadata ran: no corrections were loaded and nothing was written.
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockEventBridgeSend).not.toHaveBeenCalled();
  });

  it('does nothing for a segment that no longer exists', async () => {
    mockSend.mockResolvedValueOnce({
      Items: [{
        sessionId: 'session-123',
        assignedReviewerCount: 3,
        consensusThreshold: 66,
        partialAggregationEnabled: false,
      }],
    });
    vi.mocked(getSegmentRecord).mockResolvedValueOnce(null);
    await handler(createEvent());
    expect(mockSend).toHaveBeenCalledTimes(1);
  });
});
