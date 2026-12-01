import type {
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyResultV2,
} from 'aws-lambda';
import { extractUser } from '../utils/auth-middleware.js';
import { successResponse, errorResponse } from '../utils/response-builder.js';
import { validationError } from '../utils/error-handler.js';
import { ERROR_CODES } from '../utils/error-codes.js';
import { optionalString, parseJsonObjectBody } from '../utils/request-body.js';
import { updateTerm } from '../services/glossary-service.js';

/**
 * PUT /glossary/{termKey}
 *
 * Replace a glossary term's fields. TEAM_LEADER or above, member of the team (ADMIN exempt).
 * A team the caller does not belong to answers 404.
 *
 * Request body:
 *   { "teamId": string, "term": string, "reading"?: string, "category"?: string, "note"?: string }
 */
export async function handler(
  event: APIGatewayProxyEventV2WithJWTAuthorizer
): Promise<APIGatewayProxyResultV2> {
  try {
    const user = await extractUser(event);
    const termKey = event.pathParameters?.termKey;
    if (!termKey) {
      throw validationError('The termKey path parameter is required.', undefined, ERROR_CODES.REQUEST_BODY_INVALID);
    }
    const body = parseJsonObjectBody(event);
    const term = await updateTerm(user, termKey, {
      teamId: optionalString(body, 'teamId'),
      term: optionalString(body, 'term') ?? '',
      reading: optionalString(body, 'reading'),
      category: optionalString(body, 'category'),
      note: optionalString(body, 'note'),
    });
    return successResponse({ data: term });
  } catch (error: unknown) {
    return errorResponse(error);
  }
}
