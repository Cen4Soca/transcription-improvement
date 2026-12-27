import { DeleteCommand, GetCommand, PutCommand, QueryCommand, ScanCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { docClient, TABLE_NAME } from '../utils/dynamodb-client.js';
import {
  MediaFile,
  MediaFileStatus,
  MEDIA_FILE_KEYS,
  MEDIA_FILE_ENTITY_TYPE,
} from '../types/media-file.js';
import type { ScreenTextStats, ScreenTextStatus } from '../types/screen-text.js';

/**
 * Save a new MediaFile record to DynamoDB.
 */
export async function save(record: MediaFile): Promise<void> {
  const item: Record<string, unknown> = {
    PK: MEDIA_FILE_KEYS.pk(record.mediaFileId),
    SK: MEDIA_FILE_KEYS.sk,
    entityType: MEDIA_FILE_ENTITY_TYPE,
    mediaFileId: record.mediaFileId,
    filename: record.filename,
    s3Key: record.s3Key,
    contentType: record.contentType,
    fileSize: record.fileSize,
    uploadedBy: record.uploadedBy,
    teamId: record.teamId,
    status: record.status,
    sessionId: record.sessionId,
    ocrEnabled: record.ocrEnabled,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };

  // Set GSI keys for team-based and user-based querying
  if (record.teamId) {
    item['GSI1PK'] = MEDIA_FILE_KEYS.gsi1pk(record.teamId);
    item['GSI1SK'] = MEDIA_FILE_KEYS.gsi1sk(record.createdAt, record.mediaFileId);
  }

  item['GSI2PK'] = MEDIA_FILE_KEYS.gsi2pk(record.uploadedBy);
  item['GSI2SK'] = MEDIA_FILE_KEYS.gsi2sk(record.createdAt, record.mediaFileId);

  await docClient.send(
    new PutCommand({
      TableName: TABLE_NAME,
      Item: item,
    })
  );
}

/**
 * Get a MediaFile by its mediaFileId.
 */
export async function getById(mediaFileId: string): Promise<MediaFile | null> {
  const result = await docClient.send(
    new GetCommand({
      TableName: TABLE_NAME,
      Key: {
        PK: MEDIA_FILE_KEYS.pk(mediaFileId),
        SK: MEDIA_FILE_KEYS.sk,
      },
    })
  );

  if (!result.Item) {
    return null;
  }

  return mapItemToMediaFile(result.Item);
}

/**
 * Get a MediaFile by its associated sessionId.
 * Note: sessionId is not a key attribute, so this uses a Scan with FilterExpression.
 * For high-volume usage, consider adding a GSI on sessionId.
 */
export async function getBySessionId(sessionId: string): Promise<MediaFile | null> {
  // A Scan reads at most 1 MB per call and applies the filter afterwards, so the match can be
  // on a later page once the table grows (screen-text lines made it grow quickly). Follow
  // LastEvaluatedKey until the MediaFile is found or the table is exhausted.
  let exclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const result = await docClient.send(
      new ScanCommand({
        TableName: TABLE_NAME,
        FilterExpression: 'entityType = :entityType AND sessionId = :sessionId',
        ExpressionAttributeValues: {
          ':entityType': MEDIA_FILE_ENTITY_TYPE,
          ':sessionId': sessionId,
        },
        ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
      })
    );

    if (result.Items && result.Items.length > 0) {
      return mapItemToMediaFile(result.Items[0]);
    }
    exclusiveStartKey = result.LastEvaluatedKey as Record<string, unknown> | undefined;
  } while (exclusiveStartKey);

  return null;
}

/**
 * Update the sessionId associated with a MediaFile.
 * Used when a (re-)transcription creates a new ReviewSession for the media file,
 * so that the media file points at its current session.
 */
export async function updateSessionId(
  mediaFileId: string,
  sessionId: string
): Promise<void> {
  await docClient.send(
    new UpdateCommand({
      TableName: TABLE_NAME,
      Key: {
        PK: MEDIA_FILE_KEYS.pk(mediaFileId),
        SK: MEDIA_FILE_KEYS.sk,
      },
      UpdateExpression: 'SET sessionId = :sessionId, updatedAt = :now',
      ExpressionAttributeValues: {
        ':sessionId': sessionId,
        ':now': new Date().toISOString(),
      },
    })
  );
}

/**
 * Update the processing status of a MediaFile.
 * Used to reflect transcription progress on the media file:
 * - PROCESSING when a transcription job starts.
 * - COMPLETED when the transcription job finishes successfully.
 */
export async function updateStatus(
  mediaFileId: string,
  status: MediaFileStatus
): Promise<void> {
  await docClient.send(
    new UpdateCommand({
      TableName: TABLE_NAME,
      Key: {
        PK: MEDIA_FILE_KEYS.pk(mediaFileId),
        SK: MEDIA_FILE_KEYS.sk,
      },
      UpdateExpression: 'SET #status = :status, updatedAt = :now',
      ExpressionAttributeNames: {
        '#status': 'status',
      },
      ExpressionAttributeValues: {
        ':status': status,
        ':now': new Date().toISOString(),
      },
    })
  );
}

/**
 * Delete a MediaFile record by its mediaFileId.
 */
export async function deleteById(mediaFileId: string): Promise<void> {
  await docClient.send(
    new DeleteCommand({
      TableName: TABLE_NAME,
      Key: {
        PK: MEDIA_FILE_KEYS.pk(mediaFileId),
        SK: MEDIA_FILE_KEYS.sk,
      },
    })
  );
}

/**
 * List all MediaFiles uploaded by a specific user, sorted by createdAt descending.
 * Uses GSI2 with GSI2PK=USER#{uploadedBy} and GSI2SK begins_with MEDIA#.
 */
export async function listByUploader(uploadedBy: string): Promise<MediaFile[]> {
  const result = await docClient.send(
    new QueryCommand({
      TableName: TABLE_NAME,
      IndexName: 'GSI2',
      KeyConditionExpression: 'GSI2PK = :gsi2pk AND begins_with(GSI2SK, :prefix)',
      ExpressionAttributeValues: {
        ':gsi2pk': MEDIA_FILE_KEYS.gsi2pk(uploadedBy),
        ':prefix': 'MEDIA#',
      },
      ScanIndexForward: false,
    })
  );

  return (result.Items ?? []).map(mapItemToMediaFile);
}

/**
 * List all MediaFiles (for ADMIN), paginating through all Scan pages.
 */
export async function listAll(): Promise<MediaFile[]> {
  const items: Record<string, unknown>[] = [];
  let lastEvaluatedKey: Record<string, unknown> | undefined;

  do {
    const result = await docClient.send(
      new ScanCommand({
        TableName: TABLE_NAME,
        FilterExpression: 'entityType = :entityType AND SK = :sk',
        ExpressionAttributeValues: {
          ':entityType': MEDIA_FILE_ENTITY_TYPE,
          ':sk': MEDIA_FILE_KEYS.sk,
        },
        ...(lastEvaluatedKey ? { ExclusiveStartKey: lastEvaluatedKey } : {}),
      })
    );

    items.push(...(result.Items ?? []));
    lastEvaluatedKey = result.LastEvaluatedKey as Record<string, unknown> | undefined;
  } while (lastEvaluatedKey);

  return items.map(mapItemToMediaFile);
}

/**
 * List all MediaFiles for a specific team, sorted by createdAt descending.
 * Uses GSI1 with GSI1PK=TEAM#{teamId} and GSI1SK begins_with MEDIA#.
 */
export async function listByTeam(teamId: string): Promise<MediaFile[]> {
  const result = await docClient.send(
    new QueryCommand({
      TableName: TABLE_NAME,
      IndexName: 'GSI1',
      KeyConditionExpression: 'GSI1PK = :gsi1pk AND begins_with(GSI1SK, :prefix)',
      ExpressionAttributeValues: {
        ':gsi1pk': MEDIA_FILE_KEYS.gsi1pk(teamId),
        ':prefix': 'MEDIA#',
      },
      ScanIndexForward: false,
    })
  );

  return (result.Items ?? []).map(mapItemToMediaFile);
}

/**
 * Map a DynamoDB item to a MediaFile entity.
 */
function mapItemToMediaFile(item: Record<string, unknown>): MediaFile {
  return {
    mediaFileId: item['mediaFileId'] as string,
    filename: item['filename'] as string,
    s3Key: item['s3Key'] as string,
    contentType: item['contentType'] as string,
    fileSize: item['fileSize'] as number,
    uploadedBy: item['uploadedBy'] as string,
    teamId: item['teamId'] as string | undefined,
    status: item['status'] as MediaFile['status'],
    scanStatus: item['scanStatus'] as MediaFile['scanStatus'],
    sessionId: item['sessionId'] as string | undefined,
    ocrEnabled: item['ocrEnabled'] as boolean | undefined,
    screenTextStatus: item['screenTextStatus'] as ScreenTextStatus | undefined,
    screenTextJobId: item['screenTextJobId'] as string | undefined,
    screenTextActiveJobId: item['screenTextActiveJobId'] as string | undefined,
    screenTextExecutionArn: item['screenTextExecutionArn'] as string | undefined,
    screenTextErrorCode: item['screenTextErrorCode'] as string | undefined,
    screenTextUpdatedAt: item['screenTextUpdatedAt'] as string | undefined,
    screenTextStats: item['screenTextStats'] as ScreenTextStats | undefined,
    createdAt: item['createdAt'] as string,
    updatedAt: item['updatedAt'] as string,
  };
}

// ============================================================
// Screen-text (slide OCR) state
//
// All transitions are conditional so that:
//  - two requests cannot start the same job twice (Requirement 1.6),
//  - a stale pipeline run can never overwrite a newer one,
//  - nothing is written for a media file that has been deleted meanwhile.
// ============================================================

const mediaKey = (mediaFileId: string) => ({
  PK: MEDIA_FILE_KEYS.pk(mediaFileId),
  SK: MEDIA_FILE_KEYS.sk,
});

function isConditionalCheckFailed(error: unknown): boolean {
  return error instanceof Error && error.name === 'ConditionalCheckFailedException';
}

/**
 * Record that OCR is disabled for this media (nothing has run yet).
 * Returns false when the media already has a screen-text state (never overwritten)
 * or does not exist.
 */
export async function markScreenTextDisabled(mediaFileId: string): Promise<boolean> {
  const now = new Date().toISOString();
  try {
    await docClient.send(
      new UpdateCommand({
        TableName: TABLE_NAME,
        Key: mediaKey(mediaFileId),
        UpdateExpression:
          'SET screenTextStatus = :disabled, ocrEnabled = :false, screenTextUpdatedAt = :now',
        ConditionExpression: 'attribute_exists(PK) AND attribute_not_exists(screenTextStatus)',
        ExpressionAttributeValues: { ':disabled': 'DISABLED', ':false': false, ':now': now },
      })
    );
    return true;
  } catch (error: unknown) {
    if (isConditionalCheckFailed(error)) return false;
    throw error;
  }
}

/**
 * Claim the right to run a new extraction: PENDING + the new jobId, and OCR enabled.
 *
 * Returns false when the media does not exist or a job is already PENDING/IN_PROGRESS.
 * A PENDING/IN_PROGRESS state that has not been touched since `staleBeforeIso` is
 * treated as abandoned (the pipeline died without reporting) and may be restarted.
 */
export async function tryStartScreenTextJob(
  mediaFileId: string,
  jobId: string,
  staleBeforeIso: string
): Promise<boolean> {
  const now = new Date().toISOString();
  try {
    await docClient.send(
      new UpdateCommand({
        TableName: TABLE_NAME,
        Key: mediaKey(mediaFileId),
        UpdateExpression:
          'SET screenTextStatus = :pending, screenTextJobId = :jobId, ocrEnabled = :true, screenTextUpdatedAt = :now REMOVE screenTextErrorCode, screenTextExecutionArn',
        ConditionExpression:
          'attribute_exists(PK) AND (attribute_not_exists(screenTextStatus) OR NOT (screenTextStatus IN (:pending, :inProgress)) OR screenTextUpdatedAt < :staleBefore)',
        ExpressionAttributeValues: {
          ':pending': 'PENDING',
          ':inProgress': 'IN_PROGRESS',
          ':true': true,
          ':jobId': jobId,
          ':now': now,
          ':staleBefore': staleBeforeIso,
        },
      })
    );
    return true;
  } catch (error: unknown) {
    if (isConditionalCheckFailed(error)) return false;
    throw error;
  }
}

/** Move the current run (matching jobId) to IN_PROGRESS and remember its execution. */
export async function markScreenTextInProgress(
  mediaFileId: string,
  jobId: string,
  executionArn: string
): Promise<boolean> {
  try {
    await docClient.send(
      new UpdateCommand({
        TableName: TABLE_NAME,
        Key: mediaKey(mediaFileId),
        UpdateExpression:
          'SET screenTextStatus = :inProgress, screenTextExecutionArn = :arn, screenTextUpdatedAt = :now',
        ConditionExpression: 'attribute_exists(PK) AND screenTextJobId = :jobId',
        ExpressionAttributeValues: {
          ':inProgress': 'IN_PROGRESS',
          ':arn': executionArn,
          ':jobId': jobId,
          ':now': new Date().toISOString(),
        },
      })
    );
    return true;
  } catch (error: unknown) {
    if (isConditionalCheckFailed(error)) return false;
    throw error;
  }
}

/**
 * Publish a finished run: it becomes the generation readers see, and the state is
 * COMPLETED. Only succeeds while `jobId` is still the latest run and the media exists.
 *
 * @returns `{ published: false }` when the run is stale or the media is gone;
 *   otherwise `{ published: true, previousActiveJobId }` so the caller can delete the
 *   superseded generation.
 */
export async function publishScreenTextGeneration(
  mediaFileId: string,
  jobId: string,
  stats: ScreenTextStats
): Promise<{ published: boolean; previousActiveJobId?: string }> {
  try {
    const result = await docClient.send(
      new UpdateCommand({
        TableName: TABLE_NAME,
        Key: mediaKey(mediaFileId),
        UpdateExpression:
          'SET screenTextStatus = :completed, screenTextActiveJobId = :jobId, screenTextStats = :stats, screenTextUpdatedAt = :now REMOVE screenTextErrorCode',
        ConditionExpression: 'attribute_exists(PK) AND screenTextJobId = :jobId',
        ExpressionAttributeValues: {
          ':completed': 'COMPLETED',
          ':jobId': jobId,
          ':stats': stats,
          ':now': new Date().toISOString(),
        },
        ReturnValues: 'UPDATED_OLD',
      })
    );
    const previous = result.Attributes?.['screenTextActiveJobId'] as string | undefined;
    return { published: true, previousActiveJobId: previous && previous !== jobId ? previous : undefined };
  } catch (error: unknown) {
    if (isConditionalCheckFailed(error)) return { published: false };
    throw error;
  }
}

/**
 * Record a failed run. The previously published generation (if any) stays readable.
 * Returns false when the run is stale or the media is gone.
 */
export async function failScreenTextJob(
  mediaFileId: string,
  jobId: string,
  errorCode: string,
  stats?: ScreenTextStats
): Promise<boolean> {
  try {
    await docClient.send(
      new UpdateCommand({
        TableName: TABLE_NAME,
        Key: mediaKey(mediaFileId),
        UpdateExpression: `SET screenTextStatus = :failed, screenTextErrorCode = :errorCode, screenTextUpdatedAt = :now${
          stats ? ', screenTextStats = :stats' : ''
        }`,
        ConditionExpression: 'attribute_exists(PK) AND screenTextJobId = :jobId',
        ExpressionAttributeValues: {
          ':failed': 'FAILED',
          ':errorCode': errorCode,
          ':jobId': jobId,
          ':now': new Date().toISOString(),
          ...(stats ? { ':stats': stats } : {}),
        },
      })
    );
    return true;
  } catch (error: unknown) {
    if (isConditionalCheckFailed(error)) return false;
    throw error;
  }
}
