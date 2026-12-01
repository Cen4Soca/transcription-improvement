/**
 * Screen Term Repository
 *
 * Per-session review state of the terms extracted from a video's on-screen text.
 *
 * Key design (design.md §3):
 *   PK: SESSION#{sessionId}
 *   SK: SCREENTERM#{termKey}
 *
 * Approval is per team: `approvedTeamIds` lists the teams that already copied the
 * term into their glossary, so several teams can approve the same candidate.
 */
import { GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { docClient, TABLE_NAME } from '../utils/dynamodb-client.js';
import { batchWriteAll, queryAllItems } from '../utils/dynamodb-batch.js';
import {
  SCREEN_TEXT_KEYS,
  SCREEN_TERM_ENTITY_TYPE,
  type ScreenTerm,
  type ScreenTermStatus,
} from '../types/screen-text.js';

function toItem(term: ScreenTerm): Record<string, unknown> {
  return {
    PK: SCREEN_TEXT_KEYS.sessionPk(term.sessionId),
    SK: SCREEN_TEXT_KEYS.screenTermSk(term.termKey),
    entityType: SCREEN_TERM_ENTITY_TYPE,
    sessionId: term.sessionId,
    mediaFileId: term.mediaFileId,
    termKey: term.termKey,
    term: term.term,
    status: term.status,
    approvedTeamIds: term.approvedTeamIds,
    editedTerm: term.editedTerm,
    reading: term.reading,
    category: term.category,
    intervals: term.intervals,
    lineCount: term.lineCount,
    updatedBy: term.updatedBy,
    createdAt: term.createdAt,
    updatedAt: term.updatedAt,
  };
}

function fromItem(item: Record<string, unknown>): ScreenTerm {
  return {
    sessionId: item['sessionId'] as string,
    mediaFileId: item['mediaFileId'] as string,
    termKey: item['termKey'] as string,
    term: item['term'] as string,
    status: item['status'] as ScreenTermStatus,
    approvedTeamIds: (item['approvedTeamIds'] as string[] | undefined) ?? [],
    editedTerm: item['editedTerm'] as string | undefined,
    reading: item['reading'] as string | undefined,
    category: item['category'] as string | undefined,
    intervals: (item['intervals'] as ScreenTerm['intervals'] | undefined) ?? [],
    lineCount: (item['lineCount'] as number | undefined) ?? 0,
    updatedBy: item['updatedBy'] as string | undefined,
    createdAt: item['createdAt'] as string,
    updatedAt: item['updatedAt'] as string,
  };
}

function isConditionalCheckFailed(error: unknown): boolean {
  return error instanceof Error && error.name === 'ConditionalCheckFailedException';
}

/** Create a candidate. Returns false (and writes nothing) when it already exists. */
export async function createScreenTerm(term: ScreenTerm): Promise<boolean> {
  try {
    await docClient.send(
      new PutCommand({
        TableName: TABLE_NAME,
        Item: toItem(term),
        ConditionExpression: 'attribute_not_exists(PK)',
      })
    );
    return true;
  } catch (error: unknown) {
    if (isConditionalCheckFailed(error)) return false;
    throw error;
  }
}

export async function getScreenTerm(sessionId: string, termKey: string): Promise<ScreenTerm | null> {
  const result = await docClient.send(
    new GetCommand({
      TableName: TABLE_NAME,
      Key: { PK: SCREEN_TEXT_KEYS.sessionPk(sessionId), SK: SCREEN_TEXT_KEYS.screenTermSk(termKey) },
    })
  );
  return result.Item ? fromItem(result.Item as Record<string, unknown>) : null;
}

export async function listScreenTerms(sessionId: string): Promise<ScreenTerm[]> {
  const items = await queryAllItems({
    TableName: TABLE_NAME,
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
    ExpressionAttributeValues: {
      ':pk': SCREEN_TEXT_KEYS.sessionPk(sessionId),
      ':prefix': SCREEN_TEXT_KEYS.screenTermPrefix,
    },
  });
  return items.map(fromItem);
}

/**
 * Mark a term approved for a team. Idempotent: approving for a team that is
 * already recorded is a no-op. Returns false when the term does not exist.
 */
export async function approveScreenTermForTeam(
  sessionId: string,
  termKey: string,
  teamId: string,
  userId: string
): Promise<boolean> {
  try {
    await docClient.send(
      new UpdateCommand({
        TableName: TABLE_NAME,
        Key: { PK: SCREEN_TEXT_KEYS.sessionPk(sessionId), SK: SCREEN_TEXT_KEYS.screenTermSk(termKey) },
        UpdateExpression:
          'SET #status = :approved, approvedTeamIds = list_append(if_not_exists(approvedTeamIds, :empty), :team), updatedBy = :user, updatedAt = :now',
        ConditionExpression:
          'attribute_exists(PK) AND (attribute_not_exists(approvedTeamIds) OR NOT contains(approvedTeamIds, :teamId))',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: {
          ':approved': 'APPROVED',
          ':empty': [],
          ':team': [teamId],
          ':teamId': teamId,
          ':user': userId,
          ':now': new Date().toISOString(),
        },
      })
    );
    return true;
  } catch (error: unknown) {
    if (!isConditionalCheckFailed(error)) throw error;
    // Either the term is gone or this team already approved it; distinguish.
    return (await getScreenTerm(sessionId, termKey)) !== null;
  }
}

/** Set the review status (e.g. REJECTED). Returns false when the term does not exist. */
export async function setScreenTermStatus(
  sessionId: string,
  termKey: string,
  status: ScreenTermStatus,
  userId: string
): Promise<boolean> {
  try {
    await docClient.send(
      new UpdateCommand({
        TableName: TABLE_NAME,
        Key: { PK: SCREEN_TEXT_KEYS.sessionPk(sessionId), SK: SCREEN_TEXT_KEYS.screenTermSk(termKey) },
        UpdateExpression: 'SET #status = :status, updatedBy = :user, updatedAt = :now',
        ConditionExpression: 'attribute_exists(PK)',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: { ':status': status, ':user': userId, ':now': new Date().toISOString() },
      })
    );
    return true;
  } catch (error: unknown) {
    if (isConditionalCheckFailed(error)) return false;
    throw error;
  }
}

export interface ScreenTermEdit {
  editedTerm?: string;
  reading?: string;
  category?: string;
}

/** Store pre-approval edits. Returns false when the term does not exist. */
export async function editScreenTerm(
  sessionId: string,
  termKey: string,
  edit: ScreenTermEdit,
  userId: string
): Promise<boolean> {
  const sets: string[] = ['updatedBy = :user', 'updatedAt = :now'];
  const values: Record<string, unknown> = { ':user': userId, ':now': new Date().toISOString() };
  const names: Record<string, string> = {};
  for (const field of ['editedTerm', 'reading', 'category'] as const) {
    if (edit[field] !== undefined) {
      sets.push(`#${field} = :${field}`);
      names[`#${field}`] = field;
      values[`:${field}`] = edit[field];
    }
  }
  try {
    await docClient.send(
      new UpdateCommand({
        TableName: TABLE_NAME,
        Key: { PK: SCREEN_TEXT_KEYS.sessionPk(sessionId), SK: SCREEN_TEXT_KEYS.screenTermSk(termKey) },
        UpdateExpression: `SET ${sets.join(', ')}`,
        ConditionExpression: 'attribute_exists(PK)',
        ...(Object.keys(names).length > 0 ? { ExpressionAttributeNames: names } : {}),
        ExpressionAttributeValues: values,
      })
    );
    return true;
  } catch (error: unknown) {
    if (isConditionalCheckFailed(error)) return false;
    throw error;
  }
}

/**
 * Delete a session's ScreenTerms. With `statuses`, only those states are removed
 * (re-extraction replaces CANDIDATE/REJECTED but keeps APPROVED); without, all.
 * Returns the number deleted.
 */
export async function deleteScreenTerms(
  sessionId: string,
  statuses?: ScreenTermStatus[]
): Promise<number> {
  const terms = await listScreenTerms(sessionId);
  const doomed = statuses ? terms.filter((t) => statuses.includes(t.status)) : terms;
  await batchWriteAll(
    doomed.map((t) => ({
      DeleteRequest: {
        Key: { PK: SCREEN_TEXT_KEYS.sessionPk(sessionId), SK: SCREEN_TEXT_KEYS.screenTermSk(t.termKey) },
      },
    }))
  );
  return doomed.length;
}
