import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';

vi.mock('../utils/auth-middleware.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/auth-middleware.js')>();
  return {
    ...actual,
    extractUser: vi.fn(async () => ({ userId: 'user-1', email: 'u@example.com', displayName: 'U', role: 'TEAM_LEADER' })),
  };
});

function event(
  init: { pathParameters?: Record<string, string>; queryStringParameters?: Record<string, string>; body?: unknown } = {}
): APIGatewayProxyEventV2WithJWTAuthorizer {
  return {
    pathParameters: init.pathParameters,
    queryStringParameters: init.queryStringParameters,
    body: init.body === undefined ? undefined : typeof init.body === 'string' ? init.body : JSON.stringify(init.body),
    requestContext: { authorizer: { jwt: { claims: { sub: 'user-1' }, scopes: [] } } },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
}
const asResult = (r: unknown) => r as { statusCode: number; body: string };

vi.mock('../services/screen-term-service.js', () => ({ updateScreenTerm: vi.fn() }));
import { updateScreenTerm } from '../services/screen-term-service.js';
import { handler } from './patch-screen-term.js';

const params = { sessionId: 's1', termKey: 'k1' };

beforeEach(() => {
  vi.clearAllMocks();
});

describe('PATCH /sessions/{sessionId}/screen-terms/{termKey}', () => {
  it('passes the action and fields to the service', async () => {
    vi.mocked(updateScreenTerm).mockResolvedValue({ term: { termKey: 'k1' } } as never);
    const result = asResult(
      await handler(event({ pathParameters: params, body: { action: 'approve', teamId: 'teamA', reading: 'r' } }))
    );
    expect(result.statusCode).toBe(200);
    expect(updateScreenTerm).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1' }),
      's1',
      'k1',
      expect.objectContaining({ action: 'approve', teamId: 'teamA', reading: 'r' })
    );
  });

  it.each([
    ['no body', undefined],
    ['malformed JSON', '{oops'],
    ['an array', '[]'],
  ])('rejects %s with REQUEST_BODY_INVALID', async (_name, body) => {
    const result = asResult(await handler(event({ pathParameters: params, body })));
    expect(result.statusCode).toBe(400);
    expect(JSON.parse(result.body).error.errorCode).toBe('REQUEST_BODY_INVALID');
    expect(updateScreenTerm).not.toHaveBeenCalled();
  });

  it('rejects a non-string field', async () => {
    const result = asResult(await handler(event({ pathParameters: params, body: { action: 'approve', teamId: 5 } })));
    expect(result.statusCode).toBe(400);
  });

  it('requires both path parameters', async () => {
    expect(asResult(await handler(event({ pathParameters: { sessionId: 's1' }, body: {} }))).statusCode).toBe(400);
    expect(asResult(await handler(event({ pathParameters: { termKey: 'k1' }, body: {} }))).statusCode).toBe(400);
  });
});
