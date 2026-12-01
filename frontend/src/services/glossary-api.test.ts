import { describe, expect, it, vi } from 'vitest';
import { GlossaryApi } from './glossary-api';
import type { ApiClient } from './api-client';

function makeClient() {
  const ok = { ok: true, value: { data: {} } };
  const client = {
    get: vi.fn().mockResolvedValue(ok),
    post: vi.fn().mockResolvedValue(ok),
    put: vi.fn().mockResolvedValue(ok),
    patch: vi.fn().mockResolvedValue(ok),
    delete: vi.fn().mockResolvedValue(ok),
  };
  return { client, api: new GlossaryApi(client as unknown as ApiClient) };
}

describe('GlossaryApi', () => {
  it('getMyTeams / listGlossary', async () => {
    const { client, api } = makeClient();
    await api.getMyTeams();
    await api.listGlossary('team 1');
    await api.listGlossary();
    expect(client.get).toHaveBeenNthCalledWith(1, '/me/teams');
    expect(client.get).toHaveBeenNthCalledWith(2, '/glossary?teamId=team%201');
    expect(client.get).toHaveBeenNthCalledWith(3, '/glossary');
  });

  it('createTerm はボディに teamId を含める', async () => {
    const { client, api } = makeClient();
    await api.createTerm('t1', { term: '売上予測', reading: 'うりあげ' });
    expect(client.post).toHaveBeenCalledWith('/glossary', { teamId: 't1', term: '売上予測', reading: 'うりあげ' });
  });

  it('updateTerm は PUT で termKey をエンコードする', async () => {
    const { client, api } = makeClient();
    await api.updateTerm('t1', 'k/1', { term: '新' });
    expect(client.put).toHaveBeenCalledWith('/glossary/k%2F1', { teamId: 't1', term: '新' });
  });

  it('deleteTerm は teamId をクエリで渡す', async () => {
    const { client, api } = makeClient();
    await api.deleteTerm('t1', 'k1');
    expect(client.delete).toHaveBeenCalledWith('/glossary/k1?teamId=t1');
  });

  it('importCsv / exportCsv', async () => {
    const { client, api } = makeClient();
    await api.importCsv('t1', 'term\r\nx');
    await api.exportCsv('t1');
    expect(client.post).toHaveBeenCalledWith('/glossary/import', { teamId: 't1', csv: 'term\r\nx' });
    expect(client.get).toHaveBeenCalledWith('/glossary/export?teamId=t1');
  });

  it('用語候補の一覧と操作', async () => {
    const { client, api } = makeClient();
    await api.listScreenTerms('s 1');
    await api.actOnScreenTerm('s 1', 'k1', { action: 'approve', teamId: 't1' });
    expect(client.get).toHaveBeenCalledWith('/sessions/s%201/screen-terms');
    expect(client.patch).toHaveBeenCalledWith('/sessions/s%201/screen-terms/k1', { action: 'approve', teamId: 't1' });
  });
});
