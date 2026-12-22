import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { handler } from './post-segment-restore.js';

vi.mock('../utils/auth-middleware.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/auth-middleware.js')>();
  return {
    ...actual,
    // Reproduce claim-based extraction; canonical-userId resolution is covered in auth-middleware.test.ts.
    extractUser: vi.fn(async (event: any) => {
      const claims = event.requestContext.authorizer.jwt.claims;
      return {
        userId: claims['sub'] as string,
        email: '',
        displayName: '',
        role: (claims['custom:role'] as string) || 'REVIEWER',
      };
    }),
  };
});

vi.mock('../services/segment-restore-service.js', () => ({
  restoreSegment: vi.fn(),
}));
vi.mock('../services/audit-service.js', () => ({
  recordAuditLog: vi.fn(),
}));

import { restoreSegment } from '../services/segment-restore-service.js';
import { recordAuditLog } from '../services/audit-service.js';
import { forbiddenError } from '../utils/error-handler.js';

const mockedRestore = vi.mocked(restoreSegment);
const mockedAudit = vi.mocked(recordAuditLog);

function createEvent(
  overrides: Partial<{ role: string; sessionId: string | null; segmentId: string | null }> = {}
): APIGatewayProxyEventV2WithJWTAuthorizer {
  const role = overrides.role ?? 'TEAM_LEADER';
  const sessionId = overrides.sessionId === undefined ? 's1' : overrides.sessionId;
  const segmentId = overrides.segmentId === undefined ? 'seg-1' : overrides.segmentId;
  const pathParameters: Record<string, string> = {};
  if (sessionId) pathParameters.sessionId = sessionId;
  if (segmentId) pathParameters.segmentId = segmentId;
  return {
    version: '2.0',
    routeKey: 'POST /sessions/{sessionId}/segments/{segmentId}/restore',
    rawPath: `/sessions/${sessionId}/segments/${segmentId}/restore`,
    rawQueryString: '',
    headers: {},
    pathParameters,
    requestContext: {
      authorizer: { jwt: { claims: { sub: 'user-1', 'custom:role': role }, scopes: [] } },
      http: { method: 'POST', path: '/x', protocol: 'HTTP/1.1', sourceIp: '127.0.0.1', userAgent: 'test' },
    },
    isBase64Encoded: false,
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
}

describe('POST /sessions/{sessionId}/segments/{segmentId}/restore', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockedRestore.mockResolvedValue({
      sessionId: 's1',
      segmentId: 'seg-1',
      sessionName: 'Session 1',
      restoredText: 'えーと',
    });
  });

  it('restores the segment and records an audit log', async () => {
    const response = (await handler(createEvent())) as { statusCode: number; body: string };

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).data).toEqual({
      sessionId: 's1',
      segmentId: 'seg-1',
      consensusText: 'えーと',
    });
    expect(mockedAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: 'user-1',
        operationType: 'CONSENSUS_MANUAL_CONFIRM',
        resourceId: 's1',
        metadata: expect.objectContaining({
          action: 'RESTORE',
          segmentId: 'seg-1',
          resourceName: 'Session 1',
        }),
      })
    );
  });

  it('returns 403 for a REVIEWER without calling the service', async () => {
    const response = (await handler(createEvent({ role: 'REVIEWER' }))) as { statusCode: number };

    expect(response.statusCode).toBe(403);
    expect(mockedRestore).not.toHaveBeenCalled();
    expect(mockedAudit).not.toHaveBeenCalled();
  });

  it('returns 400 when sessionId is missing', async () => {
    const response = (await handler(createEvent({ sessionId: null }))) as { statusCode: number };
    expect(response.statusCode).toBe(400);
  });

  it('returns 400 when segmentId is missing', async () => {
    const response = (await handler(createEvent({ segmentId: null }))) as { statusCode: number };
    expect(response.statusCode).toBe(400);
  });

  it('propagates service AppErrors without writing an audit log', async () => {
    mockedRestore.mockRejectedValue(forbiddenError('nope'));

    const response = (await handler(createEvent())) as { statusCode: number };

    expect(response.statusCode).toBe(403);
    expect(mockedAudit).not.toHaveBeenCalled();
  });

  it('wraps unexpected errors as 500 SEGMENT_RESTORE_FAILED', async () => {
    mockedRestore.mockRejectedValue(new Error('boom'));

    const response = (await handler(createEvent())) as { statusCode: number; body: string };

    expect(response.statusCode).toBe(500);
    expect(JSON.parse(response.body).error.errorCode).toBe('SEGMENT_RESTORE_FAILED');
  });
});
