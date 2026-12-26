import type {
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyResultV2,
} from 'aws-lambda';
import { extractUser } from '../utils/auth-middleware.js';
import { successResponse, errorResponse } from '../utils/response-builder.js';
import { validationError, internalError } from '../utils/error-handler.js';
import { ERROR_CODES } from '../utils/error-codes.js';
import { withResourceName } from '../utils/audit-metadata.js';
import { unsplitSegment } from '../services/segment-split-service.js';
import { recordAuditLog } from '../services/audit-service.js';

/**
 * POST /sessions/{sessionId}/segments/{segmentId}/unsplit
 * Undo a split. {segmentId} is either half of the split; the original segment
 * becomes live again and both halves are removed.
 * Any reviewer with access to the session. Records a SEGMENT_SPLIT audit log
 * (metadata.action = UNSPLIT).
 *
 * Response:
 *   { data: { sessionId, removedSegmentIds: [first, second], segment } }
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

    let result;
    try {
      result = await unsplitSegment(user, sessionId, segmentId);
    } catch (error: unknown) {
      // Keep AppErrors (validation, forbidden, not found) as they are.
      if (error && typeof error === 'object' && 'statusCode' in error) {
        throw error;
      }
      throw internalError(
        'Failed to undo the split.',
        error instanceof Error ? error.message : undefined,
        ERROR_CODES.SEGMENT_UNSPLIT_FAILED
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
          action: 'UNSPLIT',
          segmentId: result.segment.segmentId,
          removedSegmentIds: result.removedSegmentIds,
        },
        result.sessionName
      ),
    });

    return successResponse({
      data: {
        sessionId: result.sessionId,
        removedSegmentIds: result.removedSegmentIds,
        segment: result.segment,
      },
    });
  } catch (error: unknown) {
    return errorResponse(error);
  }
}
