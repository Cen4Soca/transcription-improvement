import { describe, it, expect, vi, beforeEach } from 'vitest';

const sendMock = vi.hoisted(() => vi.fn());
const putAuditLogMock = vi.hoisted(() => vi.fn());

vi.mock('../utils/dynamodb-client.js', () => ({
  docClient: { send: sendMock },
  TABLE_NAME: 'TestTable',
}));
vi.mock('../repositories/audit-repository.js', () => ({
  putAuditLog: putAuditLogMock,
}));
vi.mock('@aws-sdk/client-wafv2', () => ({
  WAFV2Client: class {
    send = vi.fn();
  },
  GetIPSetCommand: vi.fn(),
  UpdateIPSetCommand: vi.fn(),
}));

import { addEntry, deleteEntry } from './ip-allowlist-service.js';

const actor = { userId: 'admin-001', role: 'ADMIN' } as never;

describe('ip-allowlist-service audit metadata resourceName', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('sets resourceName to the CIDR when adding an entry', async () => {
    sendMock.mockResolvedValueOnce({ Items: [] }).mockResolvedValue({});
    await addEntry({ cidr: '192.168.1.0/24', createdBy: 'admin-001', actor });

    const log = putAuditLogMock.mock.calls[0][0];
    expect(log.operationType).toBe('IP_ALLOWLIST_CHANGE');
    expect(log.metadata.resourceName).toBe('192.168.1.0/24');
    expect(log.metadata.action).toBe('ADD');
  });

  it('sets resourceName to the CIDR when deleting an entry', async () => {
    sendMock
      .mockResolvedValueOnce({
        Items: [{ entryId: 'e1', cidr: '10.0.0.0/8', createdAt: 't', createdBy: 'u' }],
      })
      .mockResolvedValue({});
    await deleteEntry('e1', actor);

    const log = putAuditLogMock.mock.calls[0][0];
    expect(log.metadata.resourceName).toBe('10.0.0.0/8');
    expect(log.metadata.action).toBe('DELETE');
  });
});
