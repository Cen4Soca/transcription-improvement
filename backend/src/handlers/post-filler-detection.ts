import type {
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyResultV2,
} from 'aws-lambda';
import { extractUser } from '../utils/auth-middleware.js';
import { successResponse, errorResponse } from '../utils/response-builder.js';
import { validationError, internalError } from '../utils/error-handler.js';
import { ERROR_CODES } from '../utils/error-codes.js';
import { withResourceName } from '../utils/audit-metadata.js';
import { checkSessionAccess } from '../services/access-control-service.js';
import { detectFillers } from '../services/filler-detection-service.js';
import { recordAuditLog } from '../services/audit-service.js';

/**
 * POST /sessions/{sessionId}/filler-detection
 * Detect segments that consist only of filler words (Bedrock) and return them as
 * deletion candidates. Results are cached per session and shared by all reviewers.
 *
 * When the time budget runs out the response has `complete: false` with the
 * candidates found so far; the client calls again to continue.
 *
 * Response:
 *   { data: { candidates: string[], complete: boolean, totalChunks: number, resolvedChunks: number } }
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

    await checkSessionAccess(user, sessionId);

    let result;
    try {
      result = await detectFillers(sessionId);
    } catch (error: unknown) {
      // Keep AppErrors (not found, not editable, detection failed) as they are.
      if (error && typeof error === 'object' && 'statusCode' in error) {
        throw error;
      }
      throw internalError(
        'Failed to detect filler segments.',
        error instanceof Error ? error.message : undefined,
        ERROR_CODES.FILLER_DETECTION_FAILED
      );
    }

    const { sessionName, ...data } = result;
    await recordAuditLog({
      actorUserId: user.userId,
      actorRole: user.role,
      operationType: 'FILLER_DETECTION_EXECUTED',
      resourceId: sessionId,
      resourceType: 'ReviewSession',
      metadata: withResourceName(
        {
          candidateCount: String(data.candidates.length),
          complete: String(data.complete),
        },
        sessionName
      ),
    });

    return successResponse({ data });
  } catch (error: unknown) {
    return errorResponse(error);
  }
}
