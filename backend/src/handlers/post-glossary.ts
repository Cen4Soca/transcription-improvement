import type {
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyResultV2,
} from 'aws-lambda';
import { extractUser } from '../utils/auth-middleware.js';
import { successResponse, errorResponse } from '../utils/response-builder.js';
import { optionalString, parseJsonObjectBody } from '../utils/request-body.js';
import { createTerm } from '../services/glossary-service.js';

/**
 * POST /glossary
 *
 * Add a term to a team's glossary. TEAM_LEADER or above, member of the team (ADMIN exempt).
 *
 * Request body:
 *   { "teamId": string, "term": string, "reading"?: string, "category"?: string, "note"?: string }
 */
export async function handler(
  event: APIGatewayProxyEventV2WithJWTAuthorizer
): Promise<APIGatewayProxyResultV2> {
  try {
    const user = await extractUser(event);
    const body = parseJsonObjectBody(event);
    const term = await createTerm(user, {
      teamId: optionalString(body, 'teamId'),
      term: optionalString(body, 'term') ?? '',
      reading: optionalString(body, 'reading'),
      category: optionalString(body, 'category'),
      note: optionalString(body, 'note'),
    });
    return successResponse({ data: term }, 201);
  } catch (error: unknown) {
    return errorResponse(error);
  }
}
