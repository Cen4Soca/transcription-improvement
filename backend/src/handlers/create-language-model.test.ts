import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { handler } from './create-language-model.js';


vi.mock('../utils/auth-middleware.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/auth-middleware.js')>();
  const { forbiddenError } = await import('../utils/error-handler.js');
  return {
    ...actual,
    // Handler unit tests isolate handler logic from identity resolution by
    // reproducing claim-based extraction (sub -> userId). The real extractUser's
    // canonical-userId resolution is covered in auth-middleware.test.ts.
    extractUser: vi.fn(async (event: any) => {
      const claims = event.requestContext.authorizer.jwt.claims;
      const sub = (claims['sub'] as string) ?? '';
      if (!sub) {
        throw forbiddenError('Authentication information is invalid.', 'Missing sub claim in JWT');
      }
      const role = (claims['custom:role'] as string) || 'REVIEWER';
      return {
        userId: sub,
        email: (claims['email'] as string) ?? '',
        displayName: (claims['custom:displayName'] as string) ?? '',
        role,
      };
    }),
  };
});

vi.mock('../services/language-model-service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/language-model-service.js')>();
  return {
    ...actual,
    createModel: vi.fn(),
  };
});

vi.mock('../services/screen-text-service.js', () => ({
  getTrainingLines: vi.fn().mockResolvedValue([]),
}));
vi.mock('../utils/dynamodb-client.js', () => ({
  docClient: { send: vi.fn().mockResolvedValue({ Items: [] }) },
  TABLE_NAME: 'TestTable',
}));

import { createModel } from '../services/language-model-service.js';
import { getTrainingLines } from '../services/screen-text-service.js';
import { docClient } from '../utils/dynamodb-client.js';

const mockedCreateModel = vi.mocked(createModel);
const mockedDocClientSend = vi.mocked(docClient.send);

function createEvent(
  overrides: Partial<{
    body: string | undefined;
    userId: string;
    role: string;
  }> = {}
): APIGatewayProxyEventV2WithJWTAuthorizer {
  const {
    userId = 'user-001',
    role = 'ADMIN',
  } = overrides;

  const body = 'body' in overrides
    ? overrides.body
    : JSON.stringify({
        modelName: 'my-custom-model',
        baseModelName: 'WideBand',
        displayName: '会議モデル',
        teamId: 'team-001',
        sessionIds: ['session-001', 'session-002'],
      });

  return {
    version: '2.0',
    routeKey: 'POST /language-models',
    rawPath: '/language-models',
    rawQueryString: '',
    headers: { 'content-type': 'application/json' },
    body,
    requestContext: {
      accountId: '123456789012',
      apiId: 'api-id',
      authorizer: {
        jwt: {
          claims: {
            sub: userId,
            email: 'admin@example.com',
            'custom:role': role,
            'custom:displayName': 'Admin User',
          },
          scopes: [],
        },
      },
      domainName: 'api.example.com',
      domainPrefix: 'api',
      http: {
        method: 'POST',
        path: '/language-models',
        protocol: 'HTTP/1.1',
        sourceIp: '127.0.0.1',
        userAgent: 'test',
      },
      requestId: 'req-id',
      routeKey: 'POST /language-models',
      stage: '$default',
      time: '01/Jan/2024:00:00:00 +0000',
      timeEpoch: 1704067200000,
    },
    isBase64Encoded: false,
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
}

describe('POST /language-models handler', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    // Mock DynamoDB query for fetching confirmed segments
    mockedDocClientSend.mockResolvedValue({
      Items: [
        { originalText: 'テスト文章1', consensusStatus: 'CONFIRMED', consensusText: '確定テキスト1' },
        { originalText: 'テスト文章2', consensusStatus: 'CONFIRMED', consensusText: '確定テキスト2' },
      ],
    } as any);

    mockedCreateModel.mockResolvedValue({
      modelName: 'my-custom-model',
      baseModelName: 'WideBand',
      displayName: '会議モデル',
      teamId: 'team-001',
      status: 'IN_PROGRESS',
      trainingDataS3Uri: 's3://test-data-bucket/training-data/my-custom-model/training.txt',
      createdBy: 'user-001',
      createdAt: '2024-01-15T10:30:00.000Z',
    });
  });

  it('returns 200 with model record for a valid request', async () => {
    const event = createEvent();
    const result = await handler(event);

    expect(result.statusCode).toBe(200);
    const body = JSON.parse(result.body as string);
    expect(body.modelName).toBe('my-custom-model');
    expect(body.status).toBe('IN_PROGRESS');
    expect(body.baseModelName).toBe('WideBand');
  });

  it('passes sessionIds, teamId, displayName and user to createModel', async () => {
    const event = createEvent();
    await handler(event);

    expect(mockedCreateModel).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionIds: ['session-001', 'session-002'],
        teamId: 'team-001',
        displayName: '会議モデル',
        user: expect.objectContaining({ userId: 'user-001', role: 'ADMIN' }),
      })
    );
  });

  it('returns 400 when displayName is missing', async () => {
    const event = createEvent({
      body: JSON.stringify({
        modelName: 'test',
        baseModelName: 'WideBand',
        teamId: 'team-001',
        sessionIds: ['s1'],
      }),
    });
    const result = await handler(event);

    expect(result.statusCode).toBe(400);
    const body = JSON.parse(result.body as string);
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.message).toBe('displayName is required.');
  });

  it('returns 400 when teamId is missing', async () => {
    const event = createEvent({
      body: JSON.stringify({
        modelName: 'test',
        baseModelName: 'WideBand',
        displayName: '会議モデル',
        sessionIds: ['s1'],
      }),
    });
    const result = await handler(event);

    expect(result.statusCode).toBe(400);
    const body = JSON.parse(result.body as string);
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.message).toBe('teamId is required.');
  });

  it('returns 403 when user role is REVIEWER', async () => {
    const event = createEvent({ role: 'REVIEWER' });
    const result = await handler(event);

    expect(result.statusCode).toBe(403);
    const body = JSON.parse(result.body as string);
    expect(body.error.code).toBe('FORBIDDEN');
  });

  it('returns 400 when request body is missing', async () => {
    const event = createEvent({ body: undefined });
    const result = await handler(event);

    expect(result.statusCode).toBe(400);
    const body = JSON.parse(result.body as string);
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.message).toBe('A request body is required.');
  });

  it('returns 400 when request body is invalid JSON', async () => {
    const event = createEvent({ body: 'not-json' });
    const result = await handler(event);

    expect(result.statusCode).toBe(400);
    const body = JSON.parse(result.body as string);
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.message).toBe('The request body is not valid JSON.');
  });

  it('returns 400 when modelName is missing', async () => {
    const event = createEvent({
      body: JSON.stringify({ baseModelName: 'WideBand', sessionIds: ['s1'] }),
    });
    const result = await handler(event);

    expect(result.statusCode).toBe(400);
    const body = JSON.parse(result.body as string);
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.message).toBe('modelName is required.');
  });

  it('returns 400 when baseModelName is invalid', async () => {
    const event = createEvent({
      body: JSON.stringify({ modelName: 'test', baseModelName: 'Invalid', sessionIds: ['s1'] }),
    });
    const result = await handler(event);

    expect(result.statusCode).toBe(400);
    const body = JSON.parse(result.body as string);
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.message).toContain('NarrowBand');
  });

  it('returns 400 when sessionIds is empty', async () => {
    const event = createEvent({
      body: JSON.stringify({ modelName: 'test', baseModelName: 'WideBand', sessionIds: [] }),
    });
    const result = await handler(event);

    expect(result.statusCode).toBe(400);
    const body = JSON.parse(result.body as string);
    expect(body.error.code).toBe('VALIDATION_ERROR');
  });

  it('returns error when createModel throws duplicate model error', async () => {
    const { AppError } = await import('../utils/error-handler.js');
    mockedCreateModel.mockRejectedValue(
      new AppError({
        code: 'VALIDATION_ERROR',
        message: 'The model name is already in use. Specify a different model name.',
        statusCode: 400,
      })
    );

    const event = createEvent();
    const result = await handler(event);

    expect(result.statusCode).toBe(400);
    const body = JSON.parse(result.body as string);
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.message).toContain('The model name is already in use');
  });

  it('returns 403 when JWT sub claim is missing', async () => {
    const event = createEvent({ userId: '' });
    const result = await handler(event);

    expect(result.statusCode).toBe(403);
    const body = JSON.parse(result.body as string);
    expect(body.error.code).toBe('FORBIDDEN');
  });
});

describe('POST /language-models - on-screen text (includeScreenText)', () => {
  const bodyWith = (extra: Record<string, unknown>) =>
    JSON.stringify({
      modelName: 'my-custom-model',
      baseModelName: 'WideBand',
      displayName: '会議モデル',
      teamId: 'team-001',
      sessionIds: ['session-001'],
      ...extra,
    });

  beforeEach(() => {
    vi.mocked(getTrainingLines).mockReset();
    vi.mocked(getTrainingLines).mockResolvedValue(['導入効果']);
    mockedCreateModel.mockReset();
    mockedCreateModel.mockResolvedValue({ modelName: 'my-custom-model' } as never);
  });

  it('既定では画面内テキストを学習データに含める', async () => {
    await handler(createEvent({ body: bodyWith({}) }));
    expect(getTrainingLines).toHaveBeenCalledWith(['session-001']);
    expect(mockedCreateModel).toHaveBeenCalledWith(expect.objectContaining({ screenLines: ['導入効果'] }));
  });

  it('includeScreenText: false なら、読み込まず、加えない', async () => {
    await handler(createEvent({ body: bodyWith({ includeScreenText: false }) }));
    expect(getTrainingLines).not.toHaveBeenCalled();
    expect(mockedCreateModel).toHaveBeenCalledWith(expect.objectContaining({ screenLines: [] }));
  });

  it('boolean でない includeScreenText は 400', async () => {
    const result = (await handler(createEvent({ body: bodyWith({ includeScreenText: 'yes' }) }))) as {
      statusCode: number;
      body: string;
    };
    expect(result.statusCode).toBe(400);
    expect(JSON.parse(result.body).error.errorCode).toBe('REQUEST_BODY_INVALID');
    expect(mockedCreateModel).not.toHaveBeenCalled();
  });
});
