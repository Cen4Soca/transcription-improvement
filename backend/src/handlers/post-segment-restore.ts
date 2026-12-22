import type {
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyResultV2,
} from 'aws-lambda';
import { extractUser, requireRole } from '../utils/auth-middleware.js';
import { successResponse, errorResponse } from '../utils/response-builder.js';
import { validationError, internalError } from '../utils/error-handler.js';
import { ERROR_CODES } from '../utils/error-codes.js';
import { withResourceName } from '../utils/audit-metadata.js';
import { restoreSegment } from '../services/segment-restore-service.js';
import { recordAuditLog } from '../services/audit-service.js';

/**
 * POST /sessions/{sessionId}/segments/{segmentId}/restore
 * Restore a segment whose deletion was confirmed by consensus.
 * TEAM_LEADER or above; a TEAM_LEADER is limited to their own team's sessions.
 * Records a CONSENSUS_MANUAL_CONFIRM audit log (metadata.action = RESTORE).
 *
 * Response:
 *   { data: { sessionId, segmentId, consensusText } }
 */
export async function handler(
  event: APIGatewayProxyEventV2WithJWTAuthorizer
): Promise<APIGatewayProxyResultV2> {
  try {
    const user = await extractUser(event);
    requireRole(user, 'TEAM_LEADER');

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
      result = await restoreSegment(user, sessionId, segmentId);
    } catch (error: unknown) {
      // Keep AppErrors (validation, forbidden, not found) as they are.
      if (error && typeof error === 'object' && 'statusCode' in error) {
        throw error;
      }
      throw internalError(
        'Failed to restore the segment.',
        error instanceof Error ? error.message : undefined,
        ERROR_CODES.SEGMENT_RESTORE_FAILED
      );
    }

    await recordAuditLog({
      actorUserId: user.userId,
      actorRole: user.role,
      operationType: 'CONSENSUS_MANUAL_CONFIRM',
      resourceId: sessionId,
      resourceType: 'ReviewSession',
      metadata: withResourceName(
        { action: 'RESTORE', segmentId },
        result.sessionName
      ),
    });

    return successResponse({
      data: {
        sessionId: result.sessionId,
        segmentId: result.segmentId,
        consensusText: result.restoredText,
      },
    });
  } catch (error: unknown) {
    return errorResponse(error);
  }
}
