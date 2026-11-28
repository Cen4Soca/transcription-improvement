import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { handler } from './post-session-self-assign.js';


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

vi.mock('../services/session-service.js', () => ({
  selfAssignSession: vi.fn(),
}));

vi.mock('../services/audit-service.js', () => ({
  recordAuditLog: vi.fn(),
}));

import { selfAssignSession } from '../services/session-service.js';
import { recordAuditLog } from '../services/audit-service.js';

const mockedSelfAssignSession = vi.mocked(selfAssignSession);
const mockedRecordAuditLog = vi.mocked(recordAuditLog);

function createEvent(
  overrides: Partial<{ userId: string; role: string; sessionId: string | null }> = {}
): APIGatewayProxyEventV2WithJWTAuthorizer {
  const userId = overrides.userId ?? 'reviewer-001';
  const role = overrides.role ?? 'REVIEWER';
  const sessionId = overrides.sessionId === undefined ? 'session-001' : overrides.sessionId;
  return {
    version: '2.0',
    routeKey: 'POST /sessions/{sessionId}/self-assign',
    rawPath: `/sessions/${sessionId}/self-assign`,
    rawQueryString: '',
    headers: {},
    pathParameters: sessionId ? { sessionId } : undefined,
    requestContext: {
      authorizer: {
        jwt: {
          claims: {
            sub: userId,
            email: 'r@example.com',
            'custom:role': role,
            'custom:displayName': 'R',
          },
          scopes: [],
        },
      },
      http: { method: 'POST', path: `/sessions/${sessionId}/self-assign`, protocol: 'HTTP/1.1', sourceIp: '127.0.0.1', userAgent: 'test' },
      requestId: 'req',
      routeKey: 'POST /sessions/{sessionId}/self-assign',
      stage: '$default',
      time: '01/Jan/2024:00:00:00 +0000',
      timeEpoch: 1704067200000,
    },
    isBase64Encoded: false,
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
}

const assigned = {
  sessionId: 'session-001',
  name: 'Session',
  status: 'PENDING' as const,
  assignedTeamId: 'team-001',
  assignedReviewerCount: 2,
  consensusThreshold: 67,
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-02T00:00:00.000Z',
};

describe('POST /sessions/{sessionId}/self-assign handler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('self-assigns a session and records an audit log with reason self-assign', async () => {
    mockedSelfAssignSession.mockResolvedValue(assigned);

    const result = await handler(createEvent());

    expect(result.statusCode).toBe(200);
    const body = JSON.parse(result.body as string);
    expect(body.data.sessionId).toBe('session-001');
    expect(mockedSelfAssignSession).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'reviewer-001', role: 'REVIEWER' }),
      'session-001'
    );
    expect(mockedRecordAuditLog).toHaveBeenCalledTimes(1);
    expect(mockedRecordAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        operationType: 'REVIEW_ASSIGNMENT_CHANGE',
        resourceId: 'session-001',
        resourceType: 'ReviewSession',
        actorUserId: 'reviewer-001',
        actorRole: 'REVIEWER',
        metadata: { reason: 'self-assign', resourceName: 'Session' },
      })
    );
  });

  it('returns 400 when sessionId is missing and does not record an audit log', async () => {
    const result = await handler(createEvent({ sessionId: null }));

    expect(result.statusCode).toBe(400);
    expect(mockedSelfAssignSession).not.toHaveBeenCalled();
    expect(mockedRecordAuditLog).not.toHaveBeenCalled();
  });

  it('propagates 403 from the service and does not record an audit log', async () => {
    const { AppError } = await import('../utils/error-handler.js');
    mockedSelfAssignSession.mockRejectedValue(
      new AppError({ code: 'FORBIDDEN', message: 'no', statusCode: 403 })
    );

    const result = await handler(createEvent());

    expect(result.statusCode).toBe(403);
    expect(mockedRecordAuditLog).not.toHaveBeenCalled();
  });

  it('propagates 404 from the service and does not record an audit log', async () => {
    const { AppError } = await import('../utils/error-handler.js');
    mockedSelfAssignSession.mockRejectedValue(
      new AppError({ code: 'NOT_FOUND', message: 'missing', statusCode: 404 })
    );

    const result = await handler(createEvent());

    expect(result.statusCode).toBe(404);
    expect(mockedRecordAuditLog).not.toHaveBeenCalled();
  });

  it('returns 500 on unexpected (DynamoDB) error', async () => {
    mockedSelfAssignSession.mockRejectedValue(new Error('boom'));

    const result = await handler(createEvent());

    expect(result.statusCode).toBe(500);
    expect(mockedRecordAuditLog).not.toHaveBeenCalled();
  });
});
