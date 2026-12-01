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

vi.mock('../services/screen-term-service.js', () => ({ listScreenTermsForSession: vi.fn() }));
import { listScreenTermsForSession } from '../services/screen-term-service.js';
import { AppError } from '../utils/error-handler.js';
import { handler } from './get-screen-terms.js';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('GET /sessions/{sessionId}/screen-terms', () => {
  it('returns the candidate list', async () => {
    const view = { eligibleTeams: [], terms: [] };
    vi.mocked(listScreenTermsForSession).mockResolvedValue(view);
    const result = asResult(await handler(event({ pathParameters: { sessionId: 's1' } })));
    expect(result.statusCode).toBe(200);
    expect(JSON.parse(result.body)).toEqual({ data: view });
    expect(listScreenTermsForSession).toHaveBeenCalledWith(expect.objectContaining({ userId: 'user-1' }), 's1');
  });

  it('requires the sessionId path parameter', async () => {
    const result = asResult(await handler(event()));
    expect(result.statusCode).toBe(400);
    expect(JSON.parse(result.body).error.errorCode).toBe('SESSION_ID_REQUIRED');
  });

  it('passes service errors through (e.g. 403 for a reviewer)', async () => {
    vi.mocked(listScreenTermsForSession).mockRejectedValue(
      new AppError({ code: 'FORBIDDEN', message: 'no', statusCode: 403, errorCode: 'INSUFFICIENT_ROLE' })
    );
    expect(asResult(await handler(event({ pathParameters: { sessionId: 's1' } }))).statusCode).toBe(403);
  });
});
