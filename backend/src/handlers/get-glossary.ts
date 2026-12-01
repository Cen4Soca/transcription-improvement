import type {
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyResultV2,
} from 'aws-lambda';
import { extractUser } from '../utils/auth-middleware.js';
import { successResponse, errorResponse } from '../utils/response-builder.js';
import { listGlossary } from '../services/glossary-service.js';

/**
 * GET /glossary?teamId=
 *
 * The glossary of the caller's team(s). Open to every role (read-only for Reviewers).
 * Non-admin users get their own teams only (a `teamId` outside their teams is a 404);
 * an ADMIN must name the team.
 */
export async function handler(
  event: APIGatewayProxyEventV2WithJWTAuthorizer
): Promise<APIGatewayProxyResultV2> {
  try {
    const user = await extractUser(event);
    const view = await listGlossary(user, event.queryStringParameters?.teamId);
    return successResponse({ data: view });
  } catch (error: unknown) {
    return errorResponse(error);
  }
}
