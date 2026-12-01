import type {
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyResultV2,
} from 'aws-lambda';
import { extractUser } from '../utils/auth-middleware.js';
import { successResponse, errorResponse } from '../utils/response-builder.js';
import { validationError, internalError, AppError } from '../utils/error-handler.js';
import { ERROR_CODES } from '../utils/error-codes.js';
import { getScreenTextForSession } from '../services/screen-text-service.js';

/**
 * GET /sessions/{sessionId}/screen-text
 *
 * Returns the extraction state and every on-screen text line (with its display interval)
 * of the session's video. The review screen fetches this once and filters by the playhead.
 * Requires access to the session.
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

    try {
      const view = await getScreenTextForSession(user, sessionId);
      return successResponse({ data: view });
    } catch (error: unknown) {
      if (error instanceof AppError) throw error;
      throw internalError(
        'Failed to retrieve the on-screen text.',
        error instanceof Error ? error.message : undefined,
        ERROR_CODES.SCREEN_TEXT_FETCH_FAILED
      );
    }
  } catch (error: unknown) {
    return errorResponse(error);
  }
}
