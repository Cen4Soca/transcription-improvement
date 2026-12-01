import type {
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyResultV2,
} from 'aws-lambda';
import { extractUser } from '../utils/auth-middleware.js';
import { successResponse, errorResponse } from '../utils/response-builder.js';
import { AppError } from '../utils/error-handler.js';
import { ERROR_CODES } from '../utils/error-codes.js';
import {
  validateUpload,
  generatePresignedUrl,
  generateMediaFileId,
} from '../services/upload-service.js';
import * as mediaFileRepository from '../repositories/media-file-repository.js';
import type { MediaFile } from '../types/media-file.js';
import { isVideoContentType } from '../utils/media-type.js';

/**
 * POST /upload-url
 *
 * Generates a presigned URL for media file upload to S3.
 * - Validates JWT and extracts user
 * - Validates request body (filename, contentType, fileSize)
 * - Validates file format and size
 * - Generates a presigned URL for S3 PutObject
 * - Returns the presigned URL with mediaFileId and s3Key
 */
export async function handler(
  event: APIGatewayProxyEventV2WithJWTAuthorizer
): Promise<APIGatewayProxyResultV2> {
  try {
    const user = await extractUser(event);

    // Parse request body
    const body = parseRequestBody(event.body);

    // Validate upload (file format and size)
    const validation = validateUpload({
      filename: body.filename,
      fileSize: body.fileSize,
    });

    if (!validation.valid) {
      const errorBody: Record<string, unknown> = {
        code: validation.errorCode ?? 'VALIDATION_ERROR',
        message: validation.error ?? 'A validation error occurred.',
      };

      if (validation.supportedFormats) {
        errorBody.details = `Supported formats: ${validation.supportedFormats.join(', ')}`;
        errorBody.supportedFormats = validation.supportedFormats;
      }

      if (validation.maxFileSize) {
        errorBody.details = `Maximum file size: ${validation.maxFileSize}`;
        errorBody.maxFileSize = validation.maxFileSize;
      }

      return {
        statusCode: 400,
        headers: {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': process.env.ALLOWED_ORIGIN ?? '*',
          'Access-Control-Allow-Headers': 'Content-Type,Authorization',
          'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
        },
        body: JSON.stringify({ error: errorBody }),
      };
    }

    // Generate mediaFileId
    const mediaFileId = generateMediaFileId();

    // Extract teamId from JWT claims (optional)
    const teamId = event.requestContext.authorizer.jwt.claims['custom:teamId'] as string | undefined;

    // Generate presigned URL
    const result = await generatePresignedUrl({
      mediaFileId,
      filename: body.filename,
      contentType: body.contentType,
      userId: user.userId,
      teamId: teamId || undefined,
    });

    // Pre-create the MediaFile metadata record so that the uploader (uploadedBy)
    // is recorded. The S3 ObjectCreated event (process-upload) is idempotent and
    // will not overwrite this record, so uploadedBy is preserved.
    await createInitialMediaFileRecord({
      mediaFileId,
      filename: body.filename,
      s3Key: result.s3Key,
      contentType: body.contentType,
      fileSize: body.fileSize,
      uploadedBy: user.userId,
      teamId: teamId || undefined,
      // On-screen text extraction applies to video only; it defaults to on.
      ocrEnabled: isVideoContentType(body.contentType) ? (body.ocrEnabled ?? true) : undefined,
    });

    return successResponse(result);
  } catch (error: unknown) {
    return errorResponse(error);
  }
}

interface UploadUrlRequestBody {
  filename: string;
  contentType: string;
  fileSize: number;
  /** Extract on-screen text after the upload (video only). Defaults to true. */
  ocrEnabled?: boolean;
}

function parseRequestBody(rawBody: string | undefined): UploadUrlRequestBody {
  if (!rawBody) {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      message: 'A request body is required.',
      statusCode: 400,
      errorCode: ERROR_CODES.REQUEST_BODY_REQUIRED,
    });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      message: 'The request body is not valid JSON.',
      statusCode: 400,
      errorCode: ERROR_CODES.REQUEST_BODY_INVALID,
    });
  }

  const body = parsed as Record<string, unknown>;

  if (!body.filename || typeof body.filename !== 'string') {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      message: 'filename is required.',
      statusCode: 400,
      errorCode: ERROR_CODES.REQUEST_BODY_INVALID,
    });
  }

  if (!body.contentType || typeof body.contentType !== 'string') {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      message: 'contentType is required.',
      statusCode: 400,
      errorCode: ERROR_CODES.REQUEST_BODY_INVALID,
    });
  }

  if (body.fileSize === undefined || typeof body.fileSize !== 'number') {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      message: 'fileSize is required.',
      statusCode: 400,
      errorCode: ERROR_CODES.REQUEST_BODY_INVALID,
    });
  }

  if (body.ocrEnabled !== undefined && typeof body.ocrEnabled !== 'boolean') {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      message: 'ocrEnabled must be a boolean.',
      statusCode: 400,
      errorCode: ERROR_CODES.REQUEST_BODY_INVALID,
    });
  }

  return {
    filename: body.filename,
    contentType: body.contentType,
    fileSize: body.fileSize,
    ocrEnabled: body.ocrEnabled,
  };
}

/**
 * Pre-create the MediaFile metadata record at presigned-URL issue time so that
 * the uploader (uploadedBy) and team are recorded. Uses status UPLOADING until
 * the S3 upload completes and the malware scan / process-upload flow updates it.
 */
async function createInitialMediaFileRecord(input: {
  mediaFileId: string;
  filename: string;
  s3Key: string;
  contentType: string;
  fileSize: number;
  uploadedBy: string;
  teamId?: string;
  ocrEnabled?: boolean;
}): Promise<void> {
  const now = new Date().toISOString();

  const record: MediaFile = {
    mediaFileId: input.mediaFileId,
    filename: input.filename,
    s3Key: input.s3Key,
    contentType: input.contentType,
    fileSize: input.fileSize,
    uploadedBy: input.uploadedBy,
    teamId: input.teamId,
    status: 'UPLOADING',
    scanStatus: 'PENDING',
    ocrEnabled: input.ocrEnabled,
    createdAt: now,
    updatedAt: now,
  };

  await mediaFileRepository.save(record);
}
