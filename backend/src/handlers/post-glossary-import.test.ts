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

vi.mock('../services/glossary-service.js', () => ({ importCsv: vi.fn() }));
import { importCsv } from '../services/glossary-service.js';
import { handler } from './post-glossary-import.js';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('POST /glossary/import', () => {
  it('imports the CSV text and returns the per-row result', async () => {
    const summary = { created: 1, duplicates: 0, failed: 0, rows: [{ rowNumber: 2, status: 'CREATED' }] };
    vi.mocked(importCsv).mockResolvedValue(summary as never);
    const result = asResult(await handler(event({ body: { teamId: 'teamA', csv: 'term\r\nx\r\n' } })));
    expect(result.statusCode).toBe(200);
    expect(JSON.parse(result.body)).toEqual({ data: summary });
    expect(importCsv).toHaveBeenCalledWith(expect.objectContaining({ userId: 'user-1' }), 'teamA', 'term\r\nx\r\n');
  });

  it('requires the csv field', async () => {
    const result = asResult(await handler(event({ body: { teamId: 'teamA' } })));
    expect(result.statusCode).toBe(400);
    expect(JSON.parse(result.body).error.errorCode).toBe('GLOSSARY_CSV_INVALID');
    expect(importCsv).not.toHaveBeenCalled();
  });
});
