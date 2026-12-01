import type {
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyResultV2,
} from 'aws-lambda';
import { extractUser } from '../utils/auth-middleware.js';
import { successResponse, errorResponse } from '../utils/response-builder.js';
import { exportCsv } from '../services/glossary-service.js';

/**
 * GET /glossary/export?teamId=
 *
 * Export a team's glossary as CSV (UTF-8 with BOM, columns term, reading, category, note).
 * The CSV is returned inside the JSON body so the API client needs no special handling.
 * TEAM_LEADER or above, member of the team (ADMIN exempt).
 */
export async function handler(
  event: APIGatewayProxyEventV2WithJWTAuthorizer
): Promise<APIGatewayProxyResultV2> {
  try {
    const user = await extractUser(event);
    const result = await exportCsv(user, event.queryStringParameters?.teamId);
    return successResponse({ data: result });
  } catch (error: unknown) {
    return errorResponse(error);
  }
}
