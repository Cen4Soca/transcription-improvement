import type {
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyResultV2,
} from 'aws-lambda';
import { extractUser } from '../utils/auth-middleware.js';
import { successResponse, errorResponse } from '../utils/response-builder.js';
import { validationError } from '../utils/error-handler.js';
import { ERROR_CODES } from '../utils/error-codes.js';
import { optionalString, parseJsonObjectBody } from '../utils/request-body.js';
import { updateScreenTerm, type ScreenTermAction } from '../services/screen-term-service.js';

/**
 * PATCH /sessions/{sessionId}/screen-terms/{termKey}
 *
 * Approve (into a team's glossary), reject or edit a candidate term.
 * TEAM_LEADER or above, with access to the session.
 *
 * Request body:
 *   { "action": "approve" | "reject" | "edit", "teamId"?: string,
 *     "term"?: string, "reading"?: string, "category"?: string }
 */
export async function handler(
  event: APIGatewayProxyEventV2WithJWTAuthorizer
): Promise<APIGatewayProxyResultV2> {
  try {
    const user = await extractUser(event);
    const sessionId = event.pathParameters?.sessionId;
    const termKey = event.pathParameters?.termKey;
    if (!sessionId) {
      throw validationError(
        'The sessionId path parameter is required.',
        undefined,
        ERROR_CODES.SESSION_ID_REQUIRED
      );
    }
    if (!termKey) {
      throw validationError('The termKey path parameter is required.', undefined, ERROR_CODES.REQUEST_BODY_INVALID);
    }
    const body = parseJsonObjectBody(event);
    const result = await updateScreenTerm(user, sessionId, termKey, {
      action: optionalString(body, 'action') as ScreenTermAction,
      teamId: optionalString(body, 'teamId'),
      term: optionalString(body, 'term'),
      reading: optionalString(body, 'reading'),
      category: optionalString(body, 'category'),
    });
    return successResponse({ data: result });
  } catch (error: unknown) {
    return errorResponse(error);
  }
}
