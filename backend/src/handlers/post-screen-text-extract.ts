import type {
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyResultV2,
} from 'aws-lambda';
import { extractUser } from '../utils/auth-middleware.js';
import { successResponse, errorResponse } from '../utils/response-builder.js';
import { validationError } from '../utils/error-handler.js';
import { ERROR_CODES } from '../utils/error-codes.js';
import { requestExtraction } from '../services/screen-text-service.js';

/**
 * POST /media-files/{mediaFileId}/screen-text/extract
 *
 * Starts (or restarts) the on-screen text extraction of a video: used to run it later
 * for media uploaded with OCR turned off, and to re-run it.
 * Allowed for users who can access the media file (uploader, their team leader, admin).
 * Responds 202 with the new jobId; 409 when a job is already running.
 */
export async function handler(
  event: APIGatewayProxyEventV2WithJWTAuthorizer
): Promise<APIGatewayProxyResultV2> {
  try {
    const user = await extractUser(event);

    const mediaFileId = event.pathParameters?.mediaFileId;
    if (!mediaFileId) {
      throw validationError(
        'The mediaFileId path parameter is required.',
        undefined,
        ERROR_CODES.REQUEST_BODY_INVALID
      );
    }

    const result = await requestExtraction(user, mediaFileId);
    return successResponse({ data: { jobId: result.jobId } }, 202);
  } catch (error: unknown) {
    return errorResponse(error);
  }
}
