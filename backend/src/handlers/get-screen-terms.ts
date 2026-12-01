import type {
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyResultV2,
} from 'aws-lambda';
import { extractUser } from '../utils/auth-middleware.js';
import { successResponse, errorResponse } from '../utils/response-builder.js';
import { validationError } from '../utils/error-handler.js';
import { ERROR_CODES } from '../utils/error-codes.js';
import { listScreenTermsForSession } from '../services/screen-term-service.js';

/**
 * GET /sessions/{sessionId}/screen-terms
 *
 * Candidate terms extracted from the session video's on-screen text, ranked by priority,
 * with the teams the caller may approve them into. TEAM_LEADER or above, with access to
 * the session.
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
    const view = await listScreenTermsForSession(user, sessionId);
    return successResponse({ data: view });
  } catch (error: unknown) {
    return errorResponse(error);
  }
}
