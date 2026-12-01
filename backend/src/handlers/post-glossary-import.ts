import type {
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyResultV2,
} from 'aws-lambda';
import { extractUser } from '../utils/auth-middleware.js';
import { successResponse, errorResponse } from '../utils/response-builder.js';
import { validationError } from '../utils/error-handler.js';
import { ERROR_CODES } from '../utils/error-codes.js';
import { optionalString, parseJsonObjectBody } from '../utils/request-body.js';
import { importCsv } from '../services/glossary-service.js';

/**
 * POST /glossary/import
 *
 * Bulk-add terms from CSV text (UTF-8, BOM allowed; columns term, reading, category, note).
 * TEAM_LEADER or above, member of the team (ADMIN exempt). Responds with one result per row.
 *
 * Request body:
 *   { "teamId": string, "csv": string }
 */
export async function handler(
  event: APIGatewayProxyEventV2WithJWTAuthorizer
): Promise<APIGatewayProxyResultV2> {
  try {
    const user = await extractUser(event);
    const body = parseJsonObjectBody(event);
    const csv = optionalString(body, 'csv');
    if (csv === undefined) {
      throw validationError('The csv field is required.', undefined, ERROR_CODES.GLOSSARY_CSV_INVALID);
    }
    const result = await importCsv(user, optionalString(body, 'teamId'), csv);
    return successResponse({ data: result });
  } catch (error: unknown) {
    return errorResponse(error);
  }
}
