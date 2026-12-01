import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';

vi.mock('../utils/auth-middleware.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/auth-middleware.js')>();
  return {
    ...actual,
    extractUser: vi.fn(async () => ({ userId: 'user-1', email: 'u@example.com', displayName: 'U', role: 'REVIEWER' })),
  };
});
vi.mock('../services/screen-text-service.js', () => ({
  requestExtraction: vi.fn(),
}));

import { requestExtraction } from '../services/screen-text-service.js';
import { AppError } from '../utils/error-handler.js';
import { handler } from './post-screen-text-extract.js';

const mockedRequest = vi.mocked(requestExtraction);

function event(pathParameters?: Record<string, string>): APIGatewayProxyEventV2WithJWTAuthorizer {
  return {
    pathParameters,
    requestContext: { authorizer: { jwt: { claims: { sub: 'user-1' }, scopes: [] } } },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
}

const asResult = (r: unknown) => r as { statusCode: number; body: string };

beforeEach(() => {
  vi.clearAllMocks();
});

describe('POST /media-files/{mediaFileId}/screen-text/extract', () => {
  it('answers 202 with the new jobId', async () => {
    mockedRequest.mockResolvedValue({ jobId: 'job-9' });
    const result = asResult(await handler(event({ mediaFileId: 'media-1' })));
    expect(result.statusCode).toBe(202);
    expect(JSON.parse(result.body)).toEqual({ data: { jobId: 'job-9' } });
    expect(mockedRequest).toHaveBeenCalledWith(expect.objectContaining({ userId: 'user-1' }), 'media-1');
  });

  it('requires the mediaFileId path parameter', async () => {
    const result = asResult(await handler(event({})));
    expect(result.statusCode).toBe(400);
    expect(mockedRequest).not.toHaveBeenCalled();
  });

  it('passes through service errors with their status and detailed code (404 / 409)', async () => {
    mockedRequest.mockRejectedValueOnce(
      new AppError({ code: 'NOT_FOUND', message: 'Media file not found', statusCode: 404, errorCode: 'MEDIA_FILE_NOT_FOUND' })
    );
    let result = asResult(await handler(event({ mediaFileId: 'media-1' })));
    expect(result.statusCode).toBe(404);
    expect(JSON.parse(result.body).error.errorCode).toBe('MEDIA_FILE_NOT_FOUND');

    mockedRequest.mockRejectedValueOnce(
      new AppError({ code: 'CONFLICT', message: 'running', statusCode: 409, errorCode: 'SCREEN_TEXT_JOB_IN_PROGRESS' })
    );
    result = asResult(await handler(event({ mediaFileId: 'media-1' })));
    expect(result.statusCode).toBe(409);
    expect(JSON.parse(result.body).error.errorCode).toBe('SCREEN_TEXT_JOB_IN_PROGRESS');
  });
});
