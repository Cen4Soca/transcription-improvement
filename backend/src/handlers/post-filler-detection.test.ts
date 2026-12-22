import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { handler } from './post-filler-detection.js';

vi.mock('../utils/auth-middleware.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/auth-middleware.js')>();
  return {
    ...actual,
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

vi.mock('../services/access-control-service.js', () => ({
  checkSessionAccess: vi.fn(),
}));
vi.mock('../services/filler-detection-service.js', () => ({
  detectFillers: vi.fn(),
}));
vi.mock('../services/audit-service.js', () => ({
  recordAuditLog: vi.fn(),
}));

import { checkSessionAccess } from '../services/access-control-service.js';
import { detectFillers } from '../services/filler-detection-service.js';
import { recordAuditLog } from '../services/audit-service.js';
import { notFoundError, validationError } from '../utils/error-handler.js';

const mockedAccess = vi.mocked(checkSessionAccess);
const mockedDetect = vi.mocked(detectFillers);
const mockedAudit = vi.mocked(recordAuditLog);

function createEvent(sessionId: string | null = 's1'): APIGatewayProxyEventV2WithJWTAuthorizer {
  return {
    version: '2.0',
    routeKey: 'POST /sessions/{sessionId}/filler-detection',
    rawPath: `/sessions/${sessionId}/filler-detection`,
    rawQueryString: '',
    headers: {},
    pathParameters: sessionId ? { sessionId } : {},
    requestContext: {
      authorizer: { jwt: { claims: { sub: 'user-1', 'custom:role': 'REVIEWER' }, scopes: [] } },
      http: { method: 'POST', path: '/x', protocol: 'HTTP/1.1', sourceIp: '127.0.0.1', userAgent: 'test' },
    },
    isBase64Encoded: false,
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
}

describe('POST /sessions/{sessionId}/filler-detection', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockedDetect.mockResolvedValue({
      candidates: ['seg-1', 'seg-3'],
      complete: true,
      totalChunks: 2,
      resolvedChunks: 2,
      sessionName: 'Session 1',
    });
  });

  it('returns the candidates without the internal session name and records an audit log', async () => {
    const response = (await handler(createEvent())) as { statusCode: number; body: string };

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).data).toEqual({
      candidates: ['seg-1', 'seg-3'],
      complete: true,
      totalChunks: 2,
      resolvedChunks: 2,
    });
    expect(mockedAccess).toHaveBeenCalledWith(expect.objectContaining({ userId: 'user-1' }), 's1');
    expect(mockedAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: 'user-1',
        operationType: 'FILLER_DETECTION_EXECUTED',
        resourceId: 's1',
        metadata: expect.objectContaining({
          candidateCount: '2',
          complete: 'true',
          resourceName: 'Session 1',
        }),
      })
    );
  });

  it('reports an incomplete run so the client can continue', async () => {
    mockedDetect.mockResolvedValue({
      candidates: ['seg-1'],
      complete: false,
      totalChunks: 4,
      resolvedChunks: 1,
      sessionName: 'Session 1',
    });

    const response = (await handler(createEvent())) as { statusCode: number; body: string };

    expect(JSON.parse(response.body).data.complete).toBe(false);
  });

  it('returns 400 when sessionId is missing', async () => {
    const response = (await handler(createEvent(null))) as { statusCode: number };

    expect(response.statusCode).toBe(400);
    expect(mockedDetect).not.toHaveBeenCalled();
  });

  it('does not run detection when the user has no access to the session', async () => {
    mockedAccess.mockRejectedValue(notFoundError('Resource not found'));

    const response = (await handler(createEvent())) as { statusCode: number };

    expect(response.statusCode).toBe(404);
    expect(mockedDetect).not.toHaveBeenCalled();
    expect(mockedAudit).not.toHaveBeenCalled();
  });

  it('propagates service AppErrors (e.g. completed session) without an audit log', async () => {
    mockedDetect.mockRejectedValue(validationError('This session is already completed.'));

    const response = (await handler(createEvent())) as { statusCode: number };

    expect(response.statusCode).toBe(400);
    expect(mockedAudit).not.toHaveBeenCalled();
  });

  it('wraps unexpected errors as 500 FILLER_DETECTION_FAILED', async () => {
    mockedDetect.mockRejectedValue(new Error('boom'));

    const response = (await handler(createEvent())) as { statusCode: number; body: string };

    expect(response.statusCode).toBe(500);
    expect(JSON.parse(response.body).error.errorCode).toBe('FILLER_DETECTION_FAILED');
  });
});
