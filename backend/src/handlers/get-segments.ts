import type {
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyResultV2,
} from 'aws-lambda';
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { extractUser } from '../utils/auth-middleware.js';
import { successResponse, errorResponse } from '../utils/response-builder.js';
import { validationError, internalError } from '../utils/error-handler.js';
import { ERROR_CODES } from '../utils/error-codes.js';
import { checkSessionAccess } from '../services/access-control-service.js';
import { docClient, TABLE_NAME } from '../utils/dynamodb-client.js';
import { hashOriginalText } from '../services/draft-suggestion-service.js';

export interface SegmentResponse {
  segmentId: string;
  sessionId: string;
  startTime: number;
  endTime: number;
  originalText: string;
  speakerLabel?: string;
  consensusStatus: 'UNDECIDED' | 'CONFIRMED' | 'CONFLICT';
  consensusText?: string;
  /** True when a consensus confirmed the deletion of this segment. */
  deleted?: boolean;
  /** Set on a segment created by a split: the segmentId it was split from. */
  splitFrom?: string;
  /** AI draft for the input field. Present only while it matches the current originalText. */
  draftText?: string;
}

/**
 * Return the stored AI draft only when it was generated from the current
 * originalText (draftBaseHash matches). The hash, version and timestamp are
 * internal attributes and are never returned.
 */
function draftTextOf(item: Record<string, unknown>): string | undefined {
  const draftText = item['draftText'];
  const baseHash = item['draftBaseHash'];
  const originalText = item['originalText'];
  if (typeof draftText !== 'string' || draftText === '') return undefined;
  if (typeof baseHash !== 'string' || typeof originalText !== 'string') return undefined;
  return baseHash === hashOriginalText(originalText) ? draftText : undefined;
}

/**
 * GET /sessions/{sessionId}/segments
 * Retrieves all segments for a session, sorted by startTime ascending.
 * Access control: user must have access to the session (via team or direct assignment).
 *
 * Response:
 *   { data: { segments: SegmentResponse[] } }
 */
export async function handler(
  event: APIGatewayProxyEventV2WithJWTAuthorizer
): Promise<APIGatewayProxyResultV2> {
  try {
    const user = await extractUser(event);

    const sessionId = event.pathParameters?.sessionId;
    if (!sessionId) {
      throw validationError(
        'The sessionId parameter is required.',
        undefined,
        ERROR_CODES.SESSION_ID_REQUIRED
      );
    }

    // Verify user has access to this session
    await checkSessionAccess(user, sessionId);

    try {
      const result = await docClient.send(
        new QueryCommand({
          TableName: TABLE_NAME,
          KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
          ExpressionAttributeValues: {
            ':pk': `SESSION#${sessionId}`,
            ':prefix': 'SEGMENT#',
          },
          ScanIndexForward: true,
        })
      );

      // A segment replaced by a split is kept for history only; hide it.
      const visibleItems = (result.Items ?? []).filter((item) => !item['splitInto']);
      const segments: SegmentResponse[] = visibleItems.map((item) => {
        const deleted = item['deleted'] === true;
        return {
          segmentId: item['segmentId'] as string,
          sessionId: item['sessionId'] as string,
          startTime: item['startTime'] as number,
          endTime: item['endTime'] as number,
          originalText: item['originalText'] as string,
          speakerLabel: item['speakerLabel'] as string | undefined,
          consensusStatus:
            (item['consensusStatus'] as 'UNDECIDED' | 'CONFIRMED' | 'CONFLICT') ?? 'UNDECIDED',
          // The deletion marker is internal: expose the flag, not the marker text.
          consensusText: deleted ? undefined : (item['consensusText'] as string | undefined),
          ...(deleted ? { deleted: true } : {}),
          ...(draftTextOf(item) !== undefined ? { draftText: draftTextOf(item) } : {}),
          ...(typeof item['splitFrom'] === 'string' ? { splitFrom: item['splitFrom'] as string } : {}),
        };
      });

      return successResponse({ data: { segments } });
    } catch (queryError: unknown) {
      throw internalError(
        'Failed to retrieve the segments.',
        queryError instanceof Error ? queryError.message : undefined,
        ERROR_CODES.SEGMENTS_FETCH_FAILED
      );
    }
  } catch (error: unknown) {
    return errorResponse(error);
  }
}
