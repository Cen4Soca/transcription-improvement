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

vi.mock('../services/glossary-service.js', () => ({ exportCsv: vi.fn() }));
import { exportCsv } from '../services/glossary-service.js';
import { handler } from './get-glossary-export.js';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('GET /glossary/export', () => {
  it('returns the CSV inside the JSON body', async () => {
    vi.mocked(exportCsv).mockResolvedValue({ filename: 'glossary-teamA.csv', csv: 'term\r\n' });
    const result = asResult(await handler(event({ queryStringParameters: { teamId: 'teamA' } })));
    expect(result.statusCode).toBe(200);
    expect(JSON.parse(result.body)).toEqual({ data: { filename: 'glossary-teamA.csv', csv: 'term\r\n' } });
    expect(exportCsv).toHaveBeenCalledWith(expect.objectContaining({ userId: 'user-1' }), 'teamA');
  });
});
