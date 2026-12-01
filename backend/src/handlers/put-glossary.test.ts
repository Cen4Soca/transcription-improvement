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

vi.mock('../services/glossary-service.js', () => ({ updateTerm: vi.fn() }));
import { updateTerm } from '../services/glossary-service.js';
import { handler } from './put-glossary.js';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('PUT /glossary/{termKey}', () => {
  it('updates the term', async () => {
    vi.mocked(updateTerm).mockResolvedValue({ termKey: 'k' } as never);
    const result = asResult(
      await handler(event({ pathParameters: { termKey: 'k1' }, body: { teamId: 'teamA', term: '新' } }))
    );
    expect(result.statusCode).toBe(200);
    expect(updateTerm).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1' }),
      'k1',
      expect.objectContaining({ teamId: 'teamA', term: '新' })
    );
  });

  it('requires the termKey path parameter and a valid body', async () => {
    expect(asResult(await handler(event({ body: {} }))).statusCode).toBe(400);
    expect(asResult(await handler(event({ pathParameters: { termKey: 'k1' }, body: 'x' }))).statusCode).toBe(400);
    expect(updateTerm).not.toHaveBeenCalled();
  });
});
