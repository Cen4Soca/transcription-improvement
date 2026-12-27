/**
 * Audit Log Handlers
 *
 * Lambda handlers for GET /admin/audit-logs and POST /admin/audit-logs/delete.
 * All operations require ADMIN role.
 */

import type {
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyResultV2,
} from 'aws-lambda';
import { extractUser, requireRole } from '../utils/auth-middleware.js';
import { successResponse, errorResponse } from '../utils/response-builder.js';
import { validationError } from '../utils/error-handler.js';
import { ERROR_CODES } from '../utils/error-codes.js';
import {
  searchAuditLogs,
  removeAuditLogs,
  type AuditOperationType,
} from '../services/audit-service.js';

const VALID_OPERATION_TYPES = [
  'IP_ALLOWLIST_CHANGE',
  'USER_MANAGEMENT',
  'TEAM_MANAGEMENT',
  'REVIEW_ASSIGNMENT_CHANGE',
  'TEAM_ASSIGNMENT_CHANGE',
  'SESSION_COMPLETED',
  'SESSION_NAME_CHANGED',
  'SESSION_MANUAL_AGGREGATED',
  'SESSION_REOPENED',
  'CONSENSUS_MANUAL_CONFIRM',
  'CORRECTION_CONFIRMED',
  'SPEAKER_LABEL_CHANGED',
  'SEGMENT_SPLIT',
  'LOGIN_FAILURE',
  'MEDIA_DELETED',
  'TRANSCRIPTION_DELETED',
  'PARTIAL_DELETION_FAILURE',
  'LANGUAGE_MODEL_CREATED',
  'LANGUAGE_MODEL_DELETED',
  'LANGUAGE_MODEL_TEAM_CHANGED',
  'LANGUAGE_MODEL_NAME_CHANGED',
  'TRANSCRIPTION_JOB_STARTED',
  'USER_AUTO_PROVISIONED',
  'SCREEN_TEXT_EXTRACTION_STARTED',
  'SCREEN_TERM_APPROVED',
  'SCREEN_TERM_REJECTED',
  'SCREEN_TERM_EDITED',
  'GLOSSARY_TERM_CREATED',
  'GLOSSARY_TERM_UPDATED',
  'GLOSSARY_TERM_DELETED',
  'GLOSSARY_CSV_IMPORTED',
  'GLOSSARY_CSV_EXPORTED',
  'FILLER_DETECTION_EXECUTED',
  'AUDIT_LOG_DELETED',
] as const satisfies readonly AuditOperationType[];

// Compile-time guard: adding a value to AuditOperationType without listing it above
// makes this assignment fail, so the filter allow-list can no longer drift.
type MissingOperationTypes = Exclude<AuditOperationType, (typeof VALID_OPERATION_TYPES)[number]>;
const ALL_OPERATION_TYPES_LISTED: MissingOperationTypes extends never ? true : never = true;
void ALL_OPERATION_TYPES_LISTED;

/**
 * GET /admin/audit-logs
 *
 * Retrieves audit log entries with optional filters and pagination.
 * Admin only.
 *
 * Query parameters:
 *   - startDate: ISO 8601 date string (optional)
 *   - endDate: ISO 8601 date string (optional)
 *   - actorUserId: Filter by actor user ID (optional)
 *   - actorName: Filter by actor display name, substring match (optional)
 *   - operationType: Filter by operation type (optional)
 *   - page: Page number, default 1 (optional)
 *
 * Response:
 *   {
 *     data: AuditLogRecord[],
 *     pagination: { page, pageSize, totalCount, totalPages }
 *   }
 */
export async function listAuditLogsHandler(
  event: APIGatewayProxyEventV2WithJWTAuthorizer
): Promise<APIGatewayProxyResultV2> {
  try {
    const user = await extractUser(event);
    requireRole(user, 'ADMIN');

    const queryParams = event.queryStringParameters ?? {};

    const startDate = queryParams['startDate'];
    const endDate = queryParams['endDate'];
    const actorUserId = queryParams['actorUserId'];
    const actorName = queryParams['actorName'];
    const operationType = queryParams['operationType'];
    const pageStr = queryParams['page'];

    // Validate operationType if provided
    if (operationType && !isValidOperationType(operationType)) {
      throw validationError(
        'Invalid operation type.',
        `Valid values: ${VALID_OPERATION_TYPES.join(', ')}`,
        ERROR_CODES.AUDIT_ACTION_INVALID
      );
    }

    // Validate page number
    let page = 1;
    if (pageStr) {
      page = parseInt(pageStr, 10);
      if (isNaN(page) || page < 1) {
        throw validationError(
          'The page number must be an integer of at least 1.',
          undefined,
          ERROR_CODES.PAGE_NUMBER_INVALID
        );
      }
    }

    // Validate date formats
    if (startDate && !isValidISODate(startDate)) {
      throw validationError(
        'startDate must be in ISO 8601 format.',
        undefined,
        ERROR_CODES.START_DATE_INVALID
      );
    }
    if (endDate && !isValidISODate(endDate)) {
      throw validationError(
        'endDate must be in ISO 8601 format.',
        undefined,
        ERROR_CODES.END_DATE_INVALID
      );
    }

    const result = await searchAuditLogs({
      startDate,
      endDate,
      actorUserId,
      actorName,
      operationType: operationType as AuditOperationType | undefined,
      page,
    });

    return successResponse({
      data: result.items,
      pagination: {
        page: result.page,
        pageSize: result.pageSize,
        totalCount: result.totalCount,
        totalPages: result.totalPages,
      },
    });
  } catch (error: unknown) {
    return errorResponse(error);
  }
}

/**
 * POST /admin/audit-logs/delete
 *
 * Deletes audit log entries matching the given filter criteria.
 * Admin only.
 *
 * Request body:
 *   {
 *     startDate?: string,
 *     endDate?: string,
 *     actorUserId?: string,
 *     actorName?: string,
 *     operationType?: string
 *   }
 *
 * At least one filter must be provided.
 *
 * Response:
 *   { data: { deletedCount: number } }
 */
export async function deleteAuditLogsHandler(
  event: APIGatewayProxyEventV2WithJWTAuthorizer
): Promise<APIGatewayProxyResultV2> {
  try {
    const user = await extractUser(event);
    requireRole(user, 'ADMIN');

    const body = parseBody(event.body);

    const startDate = body['startDate'] as string | undefined;
    const endDate = body['endDate'] as string | undefined;
    const actorUserId = body['actorUserId'] as string | undefined;
    const actorName = body['actorName'] as string | undefined;
    const operationType = body['operationType'] as string | undefined;

    // Require at least one filter
    if (!startDate && !endDate && !actorUserId && !actorName && !operationType) {
      throw validationError(
        'Specify at least one deletion criterion (date range, actor, or operation type).',
        undefined,
        ERROR_CODES.DELETE_CRITERIA_REQUIRED
      );
    }

    // Validate operationType if provided
    if (operationType && !isValidOperationType(operationType)) {
      throw validationError(
        'Invalid operation type.',
        `Valid values: ${VALID_OPERATION_TYPES.join(', ')}`,
        ERROR_CODES.AUDIT_ACTION_INVALID
      );
    }

    // Validate date formats
    if (startDate && !isValidISODate(startDate)) {
      throw validationError(
        'startDate must be in ISO 8601 format.',
        undefined,
        ERROR_CODES.START_DATE_INVALID
      );
    }
    if (endDate && !isValidISODate(endDate)) {
      throw validationError(
        'endDate must be in ISO 8601 format.',
        undefined,
        ERROR_CODES.END_DATE_INVALID
      );
    }

    const deletedCount = await removeAuditLogs(
      {
        startDate,
        endDate,
        actorUserId,
        actorName,
        operationType: operationType as AuditOperationType | undefined,
      },
      { userId: user.userId, role: user.role }
    );

    return successResponse({ data: { deletedCount } });
  } catch (error: unknown) {
    return errorResponse(error);
  }
}

/**
 * Validate that a string is a valid AuditOperationType.
 */
function isValidOperationType(value: string): value is AuditOperationType {
  return VALID_OPERATION_TYPES.includes(value as AuditOperationType);
}

/**
 * Validate that a string is a valid ISO 8601 date.
 */
function isValidISODate(value: string): boolean {
  const date = new Date(value);
  return !isNaN(date.getTime());
}

/**
 * Parse JSON body from event.
 */
function parseBody(body: string | undefined): Record<string, unknown> {
  if (!body) {
    return {};
  }
  try {
    return JSON.parse(body) as Record<string, unknown>;
  } catch {
    throw validationError(
      'The request body is not valid JSON.',
      undefined,
      ERROR_CODES.REQUEST_BODY_INVALID
    );
  }
}
