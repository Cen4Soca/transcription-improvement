import type {
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyResultV2,
} from 'aws-lambda';
import { extractUser } from '../utils/auth-middleware.js';
import { successResponse, errorResponse } from '../utils/response-builder.js';
import { validationError, internalError } from '../utils/error-handler.js';
import { ERROR_CODES } from '../utils/error-codes.js';
import { withResourceName } from '../utils/audit-metadata.js';
import { splitSegment } from '../services/segment-split-service.js';
import { recordAuditLog } from '../services/audit-service.js';

/**
 * POST /sessions/{sessionId}/segments/{segmentId}/split
 * Split a segment into two at a text position (multiple speakers noticed).
 * Any reviewer with access to the session. Records a SEGMENT_SPLIT audit log.
 *
 * Body: { splitIndex: number, splitTime?: number, secondSpeakerLabel: string }
 * Response: { data: { sessionId, originalSegmentId, segments: [first, second] } }
 */
export async function handler(
  event: APIGatewayProxyEventV2WithJWTAuthorizer
): Promise<APIGatewayProxyResultV2> {
  try {
    const user = await extractUser(event);
    const sessionId = event.pathParameters?.sessionId;
    if (!sessionId) {
      throw validationError(
        'The sessionId path parameter is required.',
        undefined,
        ERROR_CODES.SESSION_ID_REQUIRED
      );
    }
    const segmentId = event.pathParameters?.segmentId;
    if (!segmentId) {
      throw validationError(
        'The segmentId path parameter is required.',
        undefined,
        ERROR_CODES.SEGMENT_ID_REQUIRED
      );
    }

    let body: Record<string, unknown> | null = null;
    try {
      body = event.body ? (JSON.parse(event.body) as Record<string, unknown>) : null;
    } catch {
      body = null;
    }
    if (!body || typeof body !== 'object' || typeof body['splitIndex'] !== 'number') {
      throw validationError(
        'The request body must contain a numeric splitIndex.',
        undefined,
        ERROR_CODES.SEGMENT_SPLIT_BODY_INVALID
      );
    }

    let result;
    try {
      result = await splitSegment(user, sessionId, segmentId, {
        splitIndex: body['splitIndex'],
        splitTime: typeof body['splitTime'] === 'number' ? body['splitTime'] : undefined,
        secondSpeakerLabel:
          typeof body['secondSpeakerLabel'] === 'string' ? body['secondSpeakerLabel'] : '',
      });
    } catch (error: unknown) {
      // Keep AppErrors (validation, forbidden, not found) as they are.
      if (error && typeof error === 'object' && 'statusCode' in error) {
        throw error;
      }
      throw internalError(
        'Failed to split the segment.',
        error instanceof Error ? error.message : undefined,
        ERROR_CODES.SEGMENT_SPLIT_FAILED
      );
    }

    await recordAuditLog({
      actorUserId: user.userId,
      actorRole: user.role,
      operationType: 'SEGMENT_SPLIT',
      resourceId: sessionId,
      resourceType: 'ReviewSession',
      metadata: withResourceName(
        {
          action: 'SPLIT',
          segmentId,
          newSegmentIds: result.segments.map((s) => s.segmentId),
          splitIndex: body['splitIndex'],
        },
        result.sessionName
      ),
    });

    return successResponse({
      data: {
        sessionId: result.sessionId,
        originalSegmentId: result.originalSegmentId,
        segments: result.segments,
      },
    });
  } catch (error: unknown) {
    return errorResponse(error);
  }
}
