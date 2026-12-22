/**
 * 差し戻し後の再確定の統合テスト（LocalStack）
 *
 * テスト内容:
 * 1. COMPLETED セッション（CONFIRMED セグメント + ConsensusResult あり）を
 *    reopenSession で差し戻すと、セグメントが UNDECIDED になり CONSENSUS# が消える。
 *    その後 Correction を保存して consensus-aggregation ハンドラを実行すると、
 *    新しい ConsensusResult が保存され、セグメントが新しい consensusText で
 *    CONFIRMED になる（要件 2.5）。
 * 2. 差し戻しを経ていないセッションでは、既存の ConsensusResult を
 *    集約ハンドラが上書きしない（要件 3.9）。
 *
 * 検証方針:
 * - shared docClient は vi.mock で LocalStack に向ける（DynamoDB はモックしない）。
 * - EventBridge クライアントのみモックする（ConsensusResultConfirmed イベントの送信先がないため）。
 *
 * 前提条件:
 * - LocalStack が起動していること (http://localhost:4566)
 * - 環境変数 INTEGRATION_TEST=true が設定されていること
 *   未設定時は describe.skip で収集のみ。
 *
 * 実行方法:
 * cd backend && INTEGRATION_TEST=true npx vitest --run --config vitest.integration.config.ts reopen-session-reconfirm
 *
 * Validates: Requirements 2.5, 3.9
 */
import { DynamoDBClient, CreateTableCommand, DeleteTableCommand } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
} from '@aws-sdk/lib-dynamodb';

const ENDPOINT = 'http://localhost:4566';
const REGION = 'ap-northeast-1';
const TABLE_NAME = 'TranscriptionReviewApp';
const CREDENTIALS = { accessKeyId: 'test', secretAccessKey: 'test' };

// Point the shared docClient at LocalStack (the mock factory is hoisted, so
// the literals are inlined).
vi.mock('../../utils/dynamodb-client.js', () => {
  const ddb = new DynamoDBClient({
    region: 'ap-northeast-1',
    endpoint: 'http://localhost:4566',
    credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
  });
  const doc = DynamoDBDocumentClient.from(ddb, {
    marshallOptions: { removeUndefinedValues: true },
  });
  return {
    docClient: doc,
    TABLE_NAME: 'TranscriptionReviewApp',
  };
});

// The aggregation handler emits EventBridge events; there is no bus in this test.
vi.mock('@aws-sdk/client-eventbridge', () => ({
  EventBridgeClient: class {
    async send(): Promise<Record<string, never>> {
      return {};
    }
  },
  PutEventsCommand: class {
    constructor(public input: unknown) {}
  },
}));

import { reopenSession } from '../../services/session-service.js';
import {
  handler as aggregationHandler,
  type CorrectionConfirmedEvent,
} from '../../handlers/consensus-aggregation.js';
import type { AuthUser } from '../../utils/auth-middleware.js';

const SHOULD_RUN = process.env.INTEGRATION_TEST === 'true';
const describeIntegration = SHOULD_RUN ? describe : describe.skip;

describeIntegration('差し戻し後の再確定（reopenSession -> 集約ハンドラ）', () => {
  let ddbClient: DynamoDBClient;
  let docClient: DynamoDBDocumentClient;

  const admin: AuthUser = {
    userId: 'admin-reopen-001',
    email: 'admin-reopen-001@example.com',
    displayName: 'admin-reopen-001',
    role: 'ADMIN',
  };

  beforeAll(async () => {
    ddbClient = new DynamoDBClient({
      region: REGION,
      endpoint: ENDPOINT,
      credentials: CREDENTIALS,
    });
    docClient = DynamoDBDocumentClient.from(ddbClient, {
      marshallOptions: { removeUndefinedValues: true },
    });

    // Same key schema as the other integration tests: PK/SK + GSI1 + GSI2.
    await ddbClient.send(
      new CreateTableCommand({
        TableName: TABLE_NAME,
        KeySchema: [
          { AttributeName: 'PK', KeyType: 'HASH' },
          { AttributeName: 'SK', KeyType: 'RANGE' },
        ],
        AttributeDefinitions: [
          { AttributeName: 'PK', AttributeType: 'S' },
          { AttributeName: 'SK', AttributeType: 'S' },
          { AttributeName: 'GSI1PK', AttributeType: 'S' },
          { AttributeName: 'GSI1SK', AttributeType: 'S' },
          { AttributeName: 'GSI2PK', AttributeType: 'S' },
          { AttributeName: 'GSI2SK', AttributeType: 'S' },
        ],
        GlobalSecondaryIndexes: [
          {
            IndexName: 'GSI1',
            KeySchema: [
              { AttributeName: 'GSI1PK', KeyType: 'HASH' },
              { AttributeName: 'GSI1SK', KeyType: 'RANGE' },
            ],
            Projection: { ProjectionType: 'ALL' },
          },
          {
            IndexName: 'GSI2',
            KeySchema: [
              { AttributeName: 'GSI2PK', KeyType: 'HASH' },
              { AttributeName: 'GSI2SK', KeyType: 'RANGE' },
            ],
            Projection: { ProjectionType: 'ALL' },
          },
        ],
        BillingMode: 'PAY_PER_REQUEST',
      })
    );
  });

  afterAll(async () => {
    await ddbClient.send(new DeleteTableCommand({ TableName: TABLE_NAME }));
    ddbClient.destroy();
  });

  const REVIEWERS = ['reviewer-a', 'reviewer-b', 'reviewer-c'];

  /** Seed a session with one CONFIRMED segment and its ConsensusResult. */
  async function seedConfirmedSession(params: {
    sessionId: string;
    segmentId: string;
    status: 'COMPLETED' | 'IN_PROGRESS';
    confirmedText: string;
  }): Promise<void> {
    const now = new Date().toISOString();
    const { sessionId, segmentId } = params;
    await docClient.send(
      new PutCommand({
        TableName: TABLE_NAME,
        Item: {
          PK: `SESSION#${sessionId}`,
          SK: 'METADATA',
          entityType: 'ReviewSession',
          sessionId,
          name: `session-${sessionId}`,
          status: params.status,
          assignedReviewerCount: REVIEWERS.length,
          consensusThreshold: 67,
          partialAggregationEnabled: false,
          createdAt: now,
          updatedAt: now,
        },
      })
    );
    await docClient.send(
      new PutCommand({
        TableName: TABLE_NAME,
        Item: {
          PK: `SESSION#${sessionId}`,
          SK: `SEGMENT#0000000000#${segmentId}`,
          entityType: 'Segment',
          sessionId,
          segmentId,
          originalText: 'original text',
          consensusStatus: 'CONFIRMED',
          consensusText: params.confirmedText,
          createdAt: now,
          updatedAt: now,
        },
      })
    );
    await docClient.send(
      new PutCommand({
        TableName: TABLE_NAME,
        Item: {
          PK: `SESSION#${sessionId}`,
          SK: `CONSENSUS#${segmentId}`,
          entityType: 'ConsensusResult',
          sessionId,
          segmentId,
          consensusText: params.confirmedText,
          status: 'CONFIRMED',
          confirmedAt: now,
          confirmedBy: 'SYSTEM',
          createdAt: now,
          updatedAt: now,
        },
      })
    );
  }

  /** Save one Correction per reviewer (GSI1PK = SEGMENT#{segmentId}). */
  async function saveCorrections(
    sessionId: string,
    segmentId: string,
    afterText: string
  ): Promise<void> {
    for (const [i, userId] of REVIEWERS.entries()) {
      const correctionId = `corr-${sessionId}-${i}`;
      const createdAt = new Date(Date.now() + i).toISOString();
      await docClient.send(
        new PutCommand({
          TableName: TABLE_NAME,
          Item: {
            PK: `SESSION#${sessionId}`,
            SK: `CORRECTION#${correctionId}`,
            GSI1PK: `SEGMENT#${segmentId}`,
            GSI1SK: `CORRECTION#${createdAt}`,
            entityType: 'Correction',
            correctionId,
            sessionId,
            segmentId,
            userId,
            beforeText: 'original text',
            afterText,
            createdAt,
          },
        })
      );
    }
  }

  function makeEvent(sessionId: string, segmentId: string): CorrectionConfirmedEvent {
    return {
      source: 'transcription-review-app',
      'detail-type': 'CorrectionConfirmed',
      detail: { sessionId, segmentId, userId: REVIEWERS[0]!, correctionId: 'c' },
    };
  }

  async function getItems(sessionId: string, prefix: string) {
    const result = await docClient.send(
      new QueryCommand({
        TableName: TABLE_NAME,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
        ExpressionAttributeValues: { ':pk': `SESSION#${sessionId}`, ':prefix': prefix },
      })
    );
    return result.Items ?? [];
  }

  it('差し戻し -> 確定解除 -> Correction 保存 -> 集約で新しい consensusText で再確定される', async () => {
    const sessionId = 'sess-reopen-reconfirm';
    const segmentId = 'seg-1';
    await seedConfirmedSession({
      sessionId,
      segmentId,
      status: 'COMPLETED',
      confirmedText: 'old consensus',
    });

    const reopened = await reopenSession(admin, sessionId);
    expect(reopened.status).toBe('IN_PROGRESS');

    // Confirmation is cleared: segment UNDECIDED without consensusText, no CONSENSUS#.
    const [segmentAfterReopen] = await getItems(sessionId, 'SEGMENT#');
    expect(segmentAfterReopen!['consensusStatus']).toBe('UNDECIDED');
    expect(segmentAfterReopen!['consensusText']).toBeUndefined();
    expect(await getItems(sessionId, 'CONSENSUS#')).toHaveLength(0);

    // New corrections from all reviewers, then run the aggregation handler.
    await saveCorrections(sessionId, segmentId, 'new consensus');
    await aggregationHandler(makeEvent(sessionId, segmentId));

    const consensusItems = await getItems(sessionId, 'CONSENSUS#');
    expect(consensusItems).toHaveLength(1);
    expect(consensusItems[0]!['consensusText']).toBe('new consensus');

    const [segmentAfterAggregation] = await getItems(sessionId, 'SEGMENT#');
    expect(segmentAfterAggregation!['consensusStatus']).toBe('CONFIRMED');
    expect(segmentAfterAggregation!['consensusText']).toBe('new consensus');
  });

  it('差し戻しを経ていないセッションでは既存の ConsensusResult が上書きされない', async () => {
    const sessionId = 'sess-no-reopen';
    const segmentId = 'seg-1';
    await seedConfirmedSession({
      sessionId,
      segmentId,
      status: 'IN_PROGRESS',
      confirmedText: 'existing consensus',
    });
    await saveCorrections(sessionId, segmentId, 'different text');

    // The conditional PutCommand rejects the overwrite.
    await expect(aggregationHandler(makeEvent(sessionId, segmentId))).rejects.toThrow();

    const consensus = await docClient.send(
      new GetCommand({
        TableName: TABLE_NAME,
        Key: { PK: `SESSION#${sessionId}`, SK: `CONSENSUS#${segmentId}` },
      })
    );
    expect(consensus.Item!['consensusText']).toBe('existing consensus');

    const [segment] = await getItems(sessionId, 'SEGMENT#');
    expect(segment!['consensusStatus']).toBe('CONFIRMED');
    expect(segment!['consensusText']).toBe('existing consensus');
  });
});
