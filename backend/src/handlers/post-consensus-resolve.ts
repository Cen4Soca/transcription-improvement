/**
 * POST /consensus/{sessionId}/resolve
 *
 * Admin-only endpoint for manual conflict resolution.
 * Saves ConsensusResult with confirmedBy = admin userId.
 * Only allowed for CONFLICT status segments (not auto-confirmed ones per Req 10.5).
 *
 * Request body: { segmentId: string, selectedText: string }
 *
 * Requirements: 10.8
 */

import type {
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyResultV2,
} from 'aws-lambda';
import { PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { extractUser, requireRole } from '../utils/auth-middleware.js';
import { successResponse, errorResponse } from '../utils/response-builder.js';
import { validationError, notFoundError, internalError } from '../utils/error-handler.js';
import { ERROR_CODES } from '../utils/error-codes.js';
import { docClient, TABLE_NAME } from '../utils/dynamodb-client.js';
import { isDeletionConsensus } from '../utils/consensus-votes.js';
import { getSessionById } from '../repositories/session-repository.js';
import { assertSessionEditable } from '../utils/session-guard.js';

interface ResolveRequestBody {
  segmentId: string;
  selectedText: string;
}

export async function handler(
  event: APIGatewayProxyEventV2WithJWTAuthorizer
): Promise<APIGatewayProxyResultV2> {
  try {
    const user = await extractUser(event);
    requireRole(user, 'ADMIN');

    const sessionId = event.pathParameters?.sessionId;
    if (!sessionId) {
      throw validationError(
        'The sessionId parameter is required.',
        undefined,
        ERROR_CODES.SESSION_ID_REQUIRED
      );
    }

    // Parse and validate request body
    const body = parseRequestBody(event.body);

    try {
      // A COMPLETED session is confirmed and must not accept conflict resolution.
      const session = await getSessionById(sessionId);
      if (!session) {
        throw notFoundError(
          'Session not found',
          undefined,
          ERROR_CODES.SESSION_NOT_FOUND
        );
      }
      assertSessionEditable(session);

      // Verify segment exists and is in CONFLICT status
      const segment = await getSegment(sessionId, body.segmentId);
      if (!segment) {
        throw notFoundError(
          'Segment not found',
          undefined,
          ERROR_CODES.SEGMENT_NOT_FOUND
        );
      }

      if (segment.consensusStatus !== 'CONFLICT') {
        throw validationError(
          'Conflict resolution can only be performed on segments awaiting conflict resolution.',
          `Current status: ${segment.consensusStatus}`,
          ERROR_CODES.CONFLICT_RESOLUTION_NOT_PENDING
        );
      }

      // Save ConsensusResult with admin as confirmedBy
      const now = new Date().toISOString();
      await saveManualConsensusResult(sessionId, body.segmentId, body.selectedText, user.userId, now);

      // Update segment status to CONFIRMED
      await updateSegmentStatus(segment.pk, segment.sk, body.selectedText, now);

      return successResponse(
        {
          data: {
            sessionId,
            segmentId: body.segmentId,
            consensusText: body.selectedText,
            confirmedBy: user.userId,
            confirmedAt: now,
          },
        },
        200
      );
    } catch (error: unknown) {
      // Re-throw AppErrors (validation, not found)
      if (error && typeof error === 'object' && 'statusCode' in error) {
        throw error;
      }
      throw internalError(
        'Failed to save the conflict resolution.',
        error instanceof Error ? error.message : undefined,
        ERROR_CODES.CONFLICT_RESOLUTION_SAVE_FAILED
      );
    }
  } catch (error: unknown) {
    return errorResponse(error);
  }
}

function parseRequestBody(body: string | undefined): ResolveRequestBody {
  if (!body) {
    throw validationError(
      'A request body is required.',
      undefined,
      ERROR_CODES.REQUEST_BODY_REQUIRED
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw validationError(
      'The request body is not valid JSON.',
      undefined,
      ERROR_CODES.REQUEST_BODY_INVALID
    );
  }

  const { segmentId, selectedText } = parsed as Record<string, unknown>;

  if (!segmentId || typeof segmentId !== 'string') {
    throw validationError(
      'segmentId is a required string parameter.',
      undefined,
      ERROR_CODES.SEGMENT_ID_REQUIRED
    );
  }

  if (selectedText === undefined || selectedText === null || typeof selectedText !== 'string') {
    throw validationError(
      'selectedText is a required string parameter.',
      undefined,
      ERROR_CODES.SELECTED_TEXT_REQUIRED
    );
  }

  return { segmentId, selectedText };
}

interface SegmentRecord {
  pk: string;
  sk: string;
  consensusStatus: string;
}

/**
 * Get a segment by sessionId and segmentId.
 * Returns the segment record with its PK/SK for subsequent updates.
 */
async function getSegment(sessionId: string, segmentId: string): Promise<SegmentRecord | null> {
  const result = await docClient.send(
    new QueryCommand({
      TableName: TABLE_NAME,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
      FilterExpression: 'segmentId = :segmentId',
      ExpressionAttributeValues: {
        ':pk': `SESSION#${sessionId}`,
        ':prefix': 'SEGMENT#',
        ':segmentId': segmentId,
      },
    })
  );

  const item = result.Items?.[0];
  if (!item) {
    return null;
  }

  return {
    pk: item['PK'] as string,
    sk: item['SK'] as string,
    consensusStatus: (item['consensusStatus'] as string) ?? 'UNDECIDED',
  };
}

/**
 * Save manual ConsensusResult to DynamoDB.
 * Uses a condition to prevent overwriting auto-confirmed results (Req 10.5).
 */
async function saveManualConsensusResult(
  sessionId: string,
  segmentId: string,
  consensusText: string,
  adminUserId: string,
  now: string
): Promise<void> {
  await docClient.send(
    new PutCommand({
      TableName: TABLE_NAME,
      Item: {
        PK: `SESSION#${sessionId}`,
        SK: `CONSENSUS#${segmentId}`,
        entityType: 'ConsensusResult',
        sessionId,
        segmentId,
        consensusText,
        ...(isDeletionConsensus(consensusText) ? { deleted: true } : {}),
        status: 'CONFIRMED',
        confirmedAt: now,
        confirmedBy: adminUserId,
        createdAt: now,
        updatedAt: now,
      },
      // Only allow writing if no auto-confirmed result exists
      // (CONFLICT segments won't have a SYSTEM-confirmed result)
      ConditionExpression:
        'attribute_not_exists(PK) OR (attribute_exists(PK) AND confirmedBy <> :system)',
      ExpressionAttributeValues: {
        ':system': 'SYSTEM',
      },
    })
  );
}

/**
 * Update segment consensus status to CONFIRMED after manual resolution.
 */
async function updateSegmentStatus(
  pk: string,
  sk: string,
  consensusText: string,
  now: string
): Promise<void> {
  await docClient.send(
    new UpdateCommand({
      TableName: TABLE_NAME,
      Key: { PK: pk, SK: sk },
      // Resolving a conflict to the deletion marker deletes the segment.
      UpdateExpression: isDeletionConsensus(consensusText)
        ? 'SET consensusStatus = :status, consensusText = :text, updatedAt = :now, deleted = :deleted'
        : 'SET consensusStatus = :status, consensusText = :text, updatedAt = :now',
      ExpressionAttributeValues: {
        ':status': 'CONFIRMED',
        ':text': consensusText,
        ':now': now,
        ...(isDeletionConsensus(consensusText) ? { ':deleted': true } : {}),
      },
    })
  );
}
