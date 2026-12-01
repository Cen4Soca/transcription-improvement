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

vi.mock('../services/glossary-service.js', () => ({ createTerm: vi.fn() }));
import { createTerm } from '../services/glossary-service.js';
import { handler } from './post-glossary.js';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('POST /glossary', () => {
  it('creates a term and responds 201', async () => {
    vi.mocked(createTerm).mockResolvedValue({ termKey: 'k' } as never);
    const result = asResult(
      await handler(event({ body: { teamId: 'teamA', term: '売上予測', note: 'n' } }))
    );
    expect(result.statusCode).toBe(201);
    expect(createTerm).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1' }),
      expect.objectContaining({ teamId: 'teamA', term: '売上予測', note: 'n' })
    );
  });

  it('rejects an invalid body', async () => {
    const result = asResult(await handler(event({ body: '{oops' })));
    expect(result.statusCode).toBe(400);
    expect(createTerm).not.toHaveBeenCalled();
  });
});
