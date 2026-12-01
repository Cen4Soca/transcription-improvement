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

vi.mock('../services/glossary-service.js', () => ({ deleteTerm: vi.fn() }));
import { deleteTerm } from '../services/glossary-service.js';
import { handler } from './delete-glossary.js';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('DELETE /glossary/{termKey}', () => {
  it('deletes using the teamId query parameter', async () => {
    vi.mocked(deleteTerm).mockResolvedValue(undefined);
    const result = asResult(
      await handler(event({ pathParameters: { termKey: 'k1' }, queryStringParameters: { teamId: 'teamA' } }))
    );
    expect(result.statusCode).toBe(200);
    expect(deleteTerm).toHaveBeenCalledWith(expect.objectContaining({ userId: 'user-1' }), 'teamA', 'k1');
  });

  it('requires the termKey path parameter', async () => {
    expect(asResult(await handler(event())).statusCode).toBe(400);
    expect(deleteTerm).not.toHaveBeenCalled();
  });
});
