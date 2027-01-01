import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../utils/dynamodb-client.js', () => ({
  docClient: { send: vi.fn() },
  TABLE_NAME: 'TestTable',
}));

import { docClient } from '../utils/dynamodb-client.js';
import { queryAuditLogs, deleteAuditLogs } from './audit-repository.js';

const mockSend = vi.mocked(docClient.send);

function auditItem(logId: string, createdAt: string): Record<string, unknown> {
  return {
    logId,
    createdAt,
    actorUserId: 'admin-1',
    actorRole: 'ADMIN',
    operationType: 'DELETE_TRANSCRIPTION',
    resourceId: 'r-1',
    resourceType: 'ReviewSession',
  };
}

type SentInput = Record<string, unknown>;

/** GSI2 (operation type) Query returns two pages; BatchWrite succeeds. */
function mockTwoPagesByOperation(lastKey: Record<string, unknown>): void {
  mockSend.mockImplementation(((command: { input: SentInput }) => {
    if (command.input['RequestItems']) return Promise.resolve({});
    if (command.input['ExclusiveStartKey']) {
      return Promise.resolve({ Items: [auditItem('log-2', '2025-01-05T00:00:00.000Z')] });
    }
    return Promise.resolve({
      Items: [auditItem('log-1', '2025-01-10T00:00:00.000Z')],
      LastEvaluatedKey: lastKey,
    });
  }) as never);
}

describe('audit-repository pagination', () => {
  beforeEach(() => vi.clearAllMocks());

  it('queryAuditLogs combines every Query page before paginating in memory', async () => {
    const lastKey = { GSI2PK: 'OPERATION#DELETE_TRANSCRIPTION', GSI2SK: 'LOG#2025-01-10' };
    mockTwoPagesByOperation(lastKey);

    const result = await queryAuditLogs({ operationType: 'DELETE_TRANSCRIPTION' as never });

    expect(result.totalCount).toBe(2);
    expect(result.items.map((i) => i.logId)).toEqual(['log-1', 'log-2']);
    const queries = mockSend.mock.calls.map((c) => (c[0] as unknown as { input: SentInput }).input);
    expect(queries).toHaveLength(2);
    expect(queries[1]!['ExclusiveStartKey']).toEqual(lastKey);
  });

  it('deleteAuditLogs deletes the expired logs found beyond the first Query page', async () => {
    mockTwoPagesByOperation({ GSI2PK: 'OPERATION#DELETE_TRANSCRIPTION', GSI2SK: 'LOG#2025-01-10' });

    const deleted = await deleteAuditLogs({ operationType: 'DELETE_TRANSCRIPTION' as never });

    expect(deleted).toBe(2);
    const batchInputs = mockSend.mock.calls
      .map((c) => (c[0] as unknown as { input: SentInput }).input)
      .filter((input) => input['RequestItems']);
    const requests = batchInputs.flatMap(
      (input) => Object.values(input['RequestItems'] as Record<string, unknown[]>).flat() as Array<{
        DeleteRequest: { Key: { PK: string; SK: string } };
      }>
    );
    expect(requests.map((r) => r.DeleteRequest.Key.SK)).toEqual([
      'LOG#2025-01-10T00:00:00.000Z#log-1',
      'LOG#2025-01-05T00:00:00.000Z#log-2',
    ]);
  });
});
