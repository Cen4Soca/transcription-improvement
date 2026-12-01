import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';

vi.mock('../utils/auth-middleware.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/auth-middleware.js')>();
  return {
    ...actual,
    extractUser: vi.fn(async () => ({ userId: 'user-1', email: 'u@example.com', displayName: 'U', role: 'REVIEWER' })),
  };
});
vi.mock('../services/screen-text-service.js', () => ({
  getScreenTextForSession: vi.fn(),
}));

import { getScreenTextForSession } from '../services/screen-text-service.js';
import { AppError } from '../utils/error-handler.js';
import { handler } from './get-screen-text.js';

const mockedGet = vi.mocked(getScreenTextForSession);

function event(pathParameters?: Record<string, string>): APIGatewayProxyEventV2WithJWTAuthorizer {
  return {
    pathParameters,
    requestContext: { authorizer: { jwt: { claims: { sub: 'user-1' }, scopes: [] } } },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
}

const asResult = (r: unknown) => r as { statusCode: number; body: string };

beforeEach(() => {
  vi.clearAllMocks();
});

describe('GET /sessions/{sessionId}/screen-text', () => {
  it('returns the screen text view', async () => {
    const view = { status: 'COMPLETED' as const, ocrEnabled: true, lines: [{ id: 'a', text: '導入効果', startSec: 1, endSec: 9 }] };
    mockedGet.mockResolvedValue(view);
    const result = asResult(await handler(event({ sessionId: 's1' })));
    expect(result.statusCode).toBe(200);
    expect(JSON.parse(result.body)).toEqual({ data: view });
    expect(mockedGet).toHaveBeenCalledWith(expect.objectContaining({ userId: 'user-1' }), 's1');
  });

  it('requires the sessionId path parameter', async () => {
    const result = asResult(await handler(event({})));
    expect(result.statusCode).toBe(400);
    expect(JSON.parse(result.body).error.errorCode).toBe('SESSION_ID_REQUIRED');
  });

  it('keeps the 404 that hides a session the user cannot access', async () => {
    mockedGet.mockRejectedValue(
      new AppError({ code: 'NOT_FOUND', message: 'Session not found', statusCode: 404, errorCode: 'SESSION_NOT_FOUND' })
    );
    const result = asResult(await handler(event({ sessionId: 's1' })));
    expect(result.statusCode).toBe(404);
  });

  it('turns unexpected failures into a detailed 500', async () => {
    mockedGet.mockRejectedValue(new Error('dynamodb down'));
    const result = asResult(await handler(event({ sessionId: 's1' })));
    expect(result.statusCode).toBe(500);
    expect(JSON.parse(result.body).error.errorCode).toBe('SCREEN_TEXT_FETCH_FAILED');
  });
});
