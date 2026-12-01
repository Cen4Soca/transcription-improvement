/**
 * Glossary Repository
 *
 * Team-scoped glossary terms.
 *
 * Key design (design.md §3):
 *   PK: TEAM#{teamId}        (same partition as team metadata / assignments)
 *   SK: GLOSSARY#{termKey}   (termKey = hash of the normalised term, unique per team)
 *
 * Every read is scoped to ONE team partition, which is what keeps one team's
 * terms from ever being returned for another team.
 */
import {
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { docClient, TABLE_NAME } from '../utils/dynamodb-client.js';
import { queryAllItems } from '../utils/dynamodb-batch.js';
import {
  GLOSSARY_KEYS,
  GLOSSARY_TERM_ENTITY_TYPE,
  type GlossarySource,
  type GlossaryTerm,
} from '../types/screen-text.js';

function toItem(term: GlossaryTerm): Record<string, unknown> {
  return {
    PK: GLOSSARY_KEYS.pk(term.teamId),
    SK: GLOSSARY_KEYS.sk(term.termKey),
    entityType: GLOSSARY_TERM_ENTITY_TYPE,
    teamId: term.teamId,
    termKey: term.termKey,
    term: term.term,
    reading: term.reading,
    category: term.category,
    note: term.note,
    source: term.source,
    approvedBy: term.approvedBy,
    createdAt: term.createdAt,
    updatedAt: term.updatedAt,
  };
}

function fromItem(item: Record<string, unknown>): GlossaryTerm {
  return {
    teamId: item['teamId'] as string,
    termKey: item['termKey'] as string,
    term: item['term'] as string,
    reading: item['reading'] as string | undefined,
    category: item['category'] as string | undefined,
    note: item['note'] as string | undefined,
    source: item['source'] as GlossarySource,
    approvedBy: item['approvedBy'] as string,
    createdAt: item['createdAt'] as string,
    updatedAt: item['updatedAt'] as string,
  };
}

function isConditionalCheckFailed(error: unknown): boolean {
  return error instanceof Error && error.name === 'ConditionalCheckFailedException';
}

/** Create a term. Returns false (and keeps the existing term) when the key already exists. */
export async function createGlossaryTerm(term: GlossaryTerm): Promise<boolean> {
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

export async function getGlossaryTerm(teamId: string, termKey: string): Promise<GlossaryTerm | null> {
  const result = await docClient.send(
    new GetCommand({
      TableName: TABLE_NAME,
      Key: { PK: GLOSSARY_KEYS.pk(teamId), SK: GLOSSARY_KEYS.sk(termKey) },
    })
  );
  return result.Item ? fromItem(result.Item as Record<string, unknown>) : null;
}

/** All terms of one team, sorted by term key (stable, not alphabetical). */
export async function listGlossaryTerms(teamId: string): Promise<GlossaryTerm[]> {
  const items = await queryAllItems({
    TableName: TABLE_NAME,
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
    ExpressionAttributeValues: { ':pk': GLOSSARY_KEYS.pk(teamId), ':prefix': GLOSSARY_KEYS.prefix },
  });
  return items.map(fromItem);
}

/** Number of terms of a team (strongly consistent, so the limit check is accurate). */
export async function countGlossaryTerms(teamId: string): Promise<number> {
  let count = 0;
  let startKey: Record<string, unknown> | undefined;
  do {
    const result = await docClient.send(
      new QueryCommand({
        TableName: TABLE_NAME,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
        ExpressionAttributeValues: { ':pk': GLOSSARY_KEYS.pk(teamId), ':prefix': GLOSSARY_KEYS.prefix },
        Select: 'COUNT',
        ConsistentRead: true,
        ExclusiveStartKey: startKey,
      })
    );
    count += result.Count ?? 0;
    startKey = result.LastEvaluatedKey as Record<string, unknown> | undefined;
  } while (startKey);
  return count;
}

export interface GlossaryFieldsUpdate {
  /** New spelling. The caller guarantees it maps to the SAME term key. */
  term: string;
  reading?: string;
  category?: string;
  note?: string;
}

/**
 * Update a term in place. Optional fields that are undefined are REMOVED, so the
 * update expresses the full desired state. Returns false when the term is gone.
 */
export async function updateGlossaryTermFields(
  teamId: string,
  termKey: string,
  update: GlossaryFieldsUpdate
): Promise<boolean> {
  const sets = ['#term = :term', 'updatedAt = :now'];
  const removes: string[] = [];
  const names: Record<string, string> = { '#term': 'term' };
  const values: Record<string, unknown> = { ':term': update.term, ':now': new Date().toISOString() };
  for (const field of ['reading', 'category', 'note'] as const) {
    if (update[field] !== undefined) {
      sets.push(`#${field} = :${field}`);
      names[`#${field}`] = field;
      values[`:${field}`] = update[field];
    } else {
      removes.push(`#${field}`);
      names[`#${field}`] = field;
    }
  }
  const expression = `SET ${sets.join(', ')}${removes.length > 0 ? ` REMOVE ${removes.join(', ')}` : ''}`;
  try {
    await docClient.send(
      new UpdateCommand({
        TableName: TABLE_NAME,
        Key: { PK: GLOSSARY_KEYS.pk(teamId), SK: GLOSSARY_KEYS.sk(termKey) },
        UpdateExpression: expression,
        ConditionExpression: 'attribute_exists(PK)',
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
      })
    );
    return true;
  } catch (error: unknown) {
    if (isConditionalCheckFailed(error)) return false;
    throw error;
  }
}

export type ReplaceGlossaryResult = 'REPLACED' | 'DUPLICATE' | 'NOT_FOUND';

/**
 * Re-key a term (its normalised spelling changed): atomically create the new
 * item and delete the old one.
 */
export async function replaceGlossaryTerm(
  teamId: string,
  oldTermKey: string,
  replacement: GlossaryTerm
): Promise<ReplaceGlossaryResult> {
  try {
    await docClient.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Put: {
              TableName: TABLE_NAME,
              Item: toItem(replacement),
              ConditionExpression: 'attribute_not_exists(PK)',
            },
          },
          {
            Delete: {
              TableName: TABLE_NAME,
              Key: { PK: GLOSSARY_KEYS.pk(teamId), SK: GLOSSARY_KEYS.sk(oldTermKey) },
              ConditionExpression: 'attribute_exists(PK)',
            },
          },
        ],
      })
    );
    return 'REPLACED';
  } catch (error: unknown) {
    if (error instanceof Error && error.name === 'TransactionCanceledException') {
      const reasons =
        (error as Error & { CancellationReasons?: { Code?: string }[] }).CancellationReasons ?? [];
      if (reasons[0]?.Code === 'ConditionalCheckFailed') return 'DUPLICATE';
      if (reasons[1]?.Code === 'ConditionalCheckFailed') return 'NOT_FOUND';
    }
    throw error;
  }
}

/** Delete a term. Returns false when it did not exist. */
export async function deleteGlossaryTerm(teamId: string, termKey: string): Promise<boolean> {
  try {
    await docClient.send(
      new DeleteCommand({
        TableName: TABLE_NAME,
        Key: { PK: GLOSSARY_KEYS.pk(teamId), SK: GLOSSARY_KEYS.sk(termKey) },
        ConditionExpression: 'attribute_exists(PK)',
      })
    );
    return true;
  } catch (error: unknown) {
    if (isConditionalCheckFailed(error)) return false;
    throw error;
  }
}
