import type {
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyResultV2,
} from 'aws-lambda';
import { extractUser } from '../utils/auth-middleware.js';
import { successResponse, errorResponse } from '../utils/response-builder.js';
import { validationError } from '../utils/error-handler.js';
import { ERROR_CODES } from '../utils/error-codes.js';
import { deleteTerm } from '../services/glossary-service.js';

/**
 * DELETE /glossary/{termKey}?teamId=
 *
 * Delete a glossary term. TEAM_LEADER or above, member of the team (ADMIN exempt).
 * A team the caller does not belong to answers 404.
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
    await deleteTerm(user, event.queryStringParameters?.teamId, termKey);
    return successResponse({ data: { deleted: true } });
  } catch (error: unknown) {
    return errorResponse(error);
  }
}
