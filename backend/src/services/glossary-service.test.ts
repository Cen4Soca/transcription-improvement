import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sanitizeMetadata } from '../utils/metadata-sanitizer.js';
import type { GlossaryTerm } from '../types/screen-text.js';

const state = vi.hoisted(() => ({
  glossary: new Map<string, import('../types/screen-text.js').GlossaryTerm>(),
  userTeams: [] as string[],
  teams: new Set<string>(),
}));

const k = (teamId: string, termKey: string) => `${teamId}/${termKey}`;

vi.mock('../repositories/glossary-repository.js', () => ({
  createGlossaryTerm: vi.fn(async (term: GlossaryTerm) => {
    if (state.glossary.has(k(term.teamId, term.termKey))) return false;
    state.glossary.set(k(term.teamId, term.termKey), term);
    return true;
  }),
  getGlossaryTerm: vi.fn(async (teamId: string, termKey: string) => state.glossary.get(k(teamId, termKey)) ?? null),
  listGlossaryTerms: vi.fn(async (teamId: string) => [...state.glossary.values()].filter((t) => t.teamId === teamId)),
  countGlossaryTerms: vi.fn(async (teamId: string) => [...state.glossary.values()].filter((t) => t.teamId === teamId).length),
  updateGlossaryTermFields: vi.fn(async (teamId: string, termKey: string, update: Partial<GlossaryTerm>) => {
    const current = state.glossary.get(k(teamId, termKey));
    if (!current) return false;
    state.glossary.set(k(teamId, termKey), { ...current, ...update });
    return true;
  }),
  replaceGlossaryTerm: vi.fn(async (teamId: string, oldKey: string, replacement: GlossaryTerm) => {
    if (!state.glossary.has(k(teamId, oldKey))) return 'NOT_FOUND';
    if (state.glossary.has(k(teamId, replacement.termKey))) return 'DUPLICATE';
    state.glossary.delete(k(teamId, oldKey));
    state.glossary.set(k(teamId, replacement.termKey), replacement);
    return 'REPLACED';
  }),
  deleteGlossaryTerm: vi.fn(async (teamId: string, termKey: string) => state.glossary.delete(k(teamId, termKey))),
}));
vi.mock('../repositories/team-repository.js', () => ({
  getTeamById: vi.fn(async (teamId: string) =>
    state.teams.has(teamId) ? { teamId, name: `Team ${teamId}` } : null
  ),
}));
vi.mock('./access-control-service.js', () => ({
  getUserTeamIds: vi.fn(async () => state.userTeams),
}));
vi.mock('./audit-service.js', () => ({ recordAuditLog: vi.fn().mockResolvedValue(undefined) }));

import {
  createTerm,
  deleteTerm,
  exportCsv,
  importCsv,
  listGlossary,
  updateTerm,
} from './glossary-service.js';
import { recordAuditLog } from './audit-service.js';
import { computeTermKey } from '../utils/glossary-term.js';
import type { AuthUser } from '../utils/auth-middleware.js';

const leader = { userId: 'leader', email: 'l@x.com', displayName: 'L', role: 'TEAM_LEADER' } as AuthUser;
const reviewer = { ...leader, userId: 'rev', role: 'REVIEWER' } as AuthUser;
const admin = { ...leader, userId: 'adm', role: 'ADMIN' } as AuthUser;

function put(teamId: string, term: string, extra: Partial<GlossaryTerm> = {}): GlossaryTerm {
  const item: GlossaryTerm = {
    teamId,
    termKey: computeTermKey(term),
    term,
    source: 'MANUAL',
    approvedBy: 'u',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...extra,
  };
  state.glossary.set(k(teamId, item.termKey), item);
  return item;
}

beforeEach(() => {
  state.glossary.clear();
  state.userTeams = ['teamA'];
  state.teams = new Set(['teamA', 'teamB']);
  vi.mocked(recordAuditLog).mockClear();
});

describe('listGlossary', () => {
  beforeEach(() => {
    put('teamA', '売上予測');
    put('teamB', '他チームの用語');
  });

  it('Reviewer も、所属チームの用語だけを読める', async () => {
    const view = await listGlossary(reviewer);
    expect(view.terms.map((t) => t.term)).toEqual(['売上予測']);
    expect(view.teams).toEqual([{ teamId: 'teamA', name: 'Team teamA' }]);
  });

  it('所属していないチームを指定すると 404 で、内容を含めない', async () => {
    const error = await listGlossary(leader, 'teamB').catch((e) => e);
    expect(error.statusCode).toBe(404);
    expect(JSON.stringify(error)).not.toContain('他チームの用語');
  });

  it('Admin は teamId が必須', async () => {
    await expect(listGlossary(admin)).rejects.toMatchObject({ statusCode: 400, errorCode: 'GLOSSARY_TEAM_REQUIRED' });
  });

  it('Admin は指定したチームの用語だけを読める', async () => {
    const view = await listGlossary(admin, 'teamB');
    expect(view.terms.map((t) => t.term)).toEqual(['他チームの用語']);
  });

  it('存在しないチームは 404', async () => {
    await expect(listGlossary(admin, 'ghost')).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('createTerm', () => {
  it('Reviewer は 403', async () => {
    await expect(createTerm(reviewer, { teamId: 'teamA', term: 'x用語' })).rejects.toMatchObject({ statusCode: 403 });
  });

  it('所属していないチームへの追加は 403', async () => {
    await expect(createTerm(leader, { teamId: 'teamB', term: 'x用語' })).rejects.toMatchObject({ statusCode: 403 });
  });

  it('Admin は所属していなくても追加できる', async () => {
    const created = await createTerm(admin, { teamId: 'teamB', term: 'x用語' });
    expect(created.teamId).toBe('teamB');
  });

  it('追加して監査ログを残す（前後の空白は除く）', async () => {
    const created = await createTerm(leader, { teamId: 'teamA', term: '  売上予測 ', reading: ' うりあげ ' });
    expect(created).toMatchObject({ term: '売上予測', reading: 'うりあげ', source: 'MANUAL', approvedBy: 'leader' });
    expect(state.glossary.size).toBe(1);
    expect(recordAuditLog).toHaveBeenCalledWith(expect.objectContaining({ operationType: 'GLOSSARY_TERM_CREATED' }));
  });

  it('表記ゆれ（全角・半角、大文字・小文字、空白）の重複は 409', async () => {
    await createTerm(leader, { teamId: 'teamA', term: 'SLA 管理' });
    await expect(createTerm(leader, { teamId: 'teamA', term: 'ＳＬＡ管理' })).rejects.toMatchObject({
      statusCode: 409,
      errorCode: 'GLOSSARY_TERM_DUPLICATE',
    });
  });

  it.each([
    ['空の用語', { term: '  ' }],
    ['長すぎる用語', { term: 'あ'.repeat(101) }],
    ['長すぎるメモ', { term: 'ok', note: 'あ'.repeat(501) }],
  ])('%s は 400', async (_name, input) => {
    await expect(createTerm(leader, { teamId: 'teamA', ...input })).rejects.toMatchObject({
      statusCode: 400,
      errorCode: 'GLOSSARY_TERM_INVALID',
    });
  });

  it('teamId が必須', async () => {
    await expect(createTerm(leader, { term: 'x用語' })).rejects.toMatchObject({ errorCode: 'GLOSSARY_TEAM_REQUIRED' });
  });

  it('件数の上限に達していれば 429', async () => {
    vi.stubEnv('GLOSSARY_MAX_TERMS_PER_TEAM', '1');
    try {
      put('teamA', '既存');
      await expect(createTerm(leader, { teamId: 'teamA', term: '新規用語' })).rejects.toMatchObject({
        statusCode: 429,
        errorCode: 'GLOSSARY_LIMIT_EXCEEDED',
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('updateTerm', () => {
  it('同じキーのままなら、その場で更新する', async () => {
    const existing = put('teamA', 'ゼロトラスト');
    const updated = await updateTerm(leader, existing.termKey, {
      teamId: 'teamA',
      term: 'ゼロトラスト',
      reading: 'ぜろとらすと',
    });
    expect(updated.reading).toBe('ぜろとらすと');
    expect(state.glossary.size).toBe(1);
    expect(recordAuditLog).toHaveBeenCalledWith(expect.objectContaining({ operationType: 'GLOSSARY_TERM_UPDATED' }));
  });

  it('表記が変わりキーが変わるときは、移し替える', async () => {
    const existing = put('teamA', '旧表記');
    const updated = await updateTerm(leader, existing.termKey, { teamId: 'teamA', term: '新表記' });
    expect(updated.termKey).toBe(computeTermKey('新表記'));
    expect(state.glossary.has(k('teamA', existing.termKey))).toBe(false);
    expect(state.glossary.has(k('teamA', computeTermKey('新表記')))).toBe(true);
  });

  it('移し替え先に同じ用語があれば 409', async () => {
    const existing = put('teamA', '旧表記');
    put('teamA', '新表記');
    await expect(updateTerm(leader, existing.termKey, { teamId: 'teamA', term: '新表記' })).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  it('所属していないチームは 404（存在を隠す）', async () => {
    const other = put('teamB', '他チーム用語');
    await expect(updateTerm(leader, other.termKey, { teamId: 'teamB', term: '改' })).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(state.glossary.get(k('teamB', other.termKey))!.term).toBe('他チーム用語');
  });

  it('存在しない用語は 404', async () => {
    await expect(updateTerm(leader, 'nope', { teamId: 'teamA', term: '改' })).rejects.toMatchObject({
      statusCode: 404,
      errorCode: 'GLOSSARY_TERM_NOT_FOUND',
    });
  });

  it('Reviewer は 403', async () => {
    const existing = put('teamA', 'x用語');
    await expect(updateTerm(reviewer, existing.termKey, { teamId: 'teamA', term: '改' })).rejects.toMatchObject({
      statusCode: 403,
    });
  });
});

describe('deleteTerm', () => {
  it('削除して監査ログを残す', async () => {
    const existing = put('teamA', 'x用語');
    await deleteTerm(leader, 'teamA', existing.termKey);
    expect(state.glossary.size).toBe(0);
    expect(recordAuditLog).toHaveBeenCalledWith(expect.objectContaining({ operationType: 'GLOSSARY_TERM_DELETED' }));
  });

  it('所属していないチームの用語は 404 で、削除しない', async () => {
    const other = put('teamB', '他');
    await expect(deleteTerm(leader, 'teamB', other.termKey)).rejects.toMatchObject({ statusCode: 404 });
    expect(state.glossary.size).toBe(1);
  });

  it('Reviewer は 403', async () => {
    const existing = put('teamA', 'x用語');
    await expect(deleteTerm(reviewer, 'teamA', existing.termKey)).rejects.toMatchObject({ statusCode: 403 });
  });
});

describe('importCsv', () => {
  const header = 'term,reading,category,note\r\n';

  it('Reviewer は 403、所属していないチームも 403', async () => {
    await expect(importCsv(reviewer, 'teamA', header)).rejects.toMatchObject({ statusCode: 403 });
    await expect(importCsv(leader, 'teamB', header)).rejects.toMatchObject({ statusCode: 403 });
  });

  it('行ごとの結果（成功、重複、失敗）を返す', async () => {
    put('teamA', '既存用語');
    const csv =
      header +
      '新規用語,しんき,,\r\n' + // row 2: created
      '既存用語,,,\r\n' + // row 3: already in the team
      ',,,メモだけ\r\n' + // row 4: term missing
      '新規用語,,,\r\n' + // row 5: duplicate in the file
      `${'あ'.repeat(101)},,,\r\n`; // row 6: too long
    const result = await importCsv(leader, 'teamA', csv);

    expect(result).toMatchObject({ created: 1, duplicates: 2, failed: 2 });
    expect(result.rows).toEqual([
      { rowNumber: 2, status: 'CREATED' },
      { rowNumber: 3, status: 'DUPLICATE', reason: 'EXISTS' },
      { rowNumber: 4, status: 'FAILED', reason: 'TERM_REQUIRED' },
      { rowNumber: 5, status: 'DUPLICATE', reason: 'DUPLICATE_IN_FILE' },
      { rowNumber: 6, status: 'FAILED', reason: 'TERM_TOO_LONG' },
    ]);
    expect(state.glossary.get(k('teamA', computeTermKey('新規用語')))).toMatchObject({ source: 'CSV', reading: 'しんき' });
    const log = vi.mocked(recordAuditLog).mock.calls.map((c) => c[0]).find((l) => l.operationType === 'GLOSSARY_CSV_IMPORTED')!;
    // What is actually stored, after the metadata sanitizer (Requirement 14.22):
    const stored = sanitizeMetadata(log.metadata)!;
    expect(stored.count).toBe('1');
    expect(JSON.parse(stored.newValue)).toEqual({ teamId: 'teamA', created: 1, duplicates: 2, failed: 2 });
  });

  it('既存の用語は上書きしない', async () => {
    const existing = put('teamA', '既存用語', { note: '元のメモ' });
    await importCsv(leader, 'teamA', `${header}既存用語,,,新しいメモ\r\n`);
    expect(state.glossary.get(k('teamA', existing.termKey))!.note).toBe('元のメモ');
  });

  it('BOM 付きの CSV も読める', async () => {
    const result = await importCsv(leader, 'teamA', `\uFEFF${header}語彙,,,\r\n`);
    expect(result.created).toBe(1);
  });

  it('件数の上限を超える行は、失敗として報告する', async () => {
    vi.stubEnv('GLOSSARY_MAX_TERMS_PER_TEAM', '2');
    try {
      put('teamA', '既存用語');
      const result = await importCsv(leader, 'teamA', `${header}語A,,,\r\n語B,,,\r\n語C,,,\r\n`);
      expect(result.created).toBe(1);
      expect(result.rows.filter((r) => r.reason === 'LIMIT_EXCEEDED')).toHaveLength(2);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('ヘッダーに term 列がなければ、全体を 400 で拒否する', async () => {
    await expect(importCsv(leader, 'teamA', 'name\r\nx\r\n')).rejects.toMatchObject({
      statusCode: 400,
      errorCode: 'GLOSSARY_CSV_INVALID',
    });
  });

  it('サイズと行数の上限を超えるときは 400', async () => {
    vi.stubEnv('GLOSSARY_CSV_MAX_ROWS', '2');
    try {
      await expect(importCsv(leader, 'teamA', `${header}a1,,,\r\na2,,,\r\na3,,,\r\n`)).rejects.toMatchObject({
        errorCode: 'GLOSSARY_CSV_TOO_MANY_ROWS',
      });
    } finally {
      vi.unstubAllEnvs();
    }
    vi.stubEnv('GLOSSARY_CSV_MAX_BYTES', '1024');
    try {
      await expect(importCsv(leader, 'teamA', `${header}${'あ'.repeat(2000)},,,\r\n`)).rejects.toMatchObject({
        errorCode: 'GLOSSARY_CSV_TOO_LARGE',
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('exportCsv', () => {
  it('チームの用語だけを、BOM 付きの CSV で返す。数式になりうるセルは無効化する', async () => {
    put('teamA', '売上予測', { reading: 'うりあげ' });
    put('teamA', '=SUM(A1)');
    put('teamB', '他チーム用語');
    const result = await exportCsv(leader, 'teamA');

    expect(result.csv.startsWith('\uFEFFterm,reading,category,note\r\n')).toBe(true);
    expect(result.csv).toContain("'=SUM(A1)");
    expect(result.csv).toContain('売上予測,うりあげ');
    expect(result.csv).not.toContain('他チーム用語');
    expect(recordAuditLog).toHaveBeenCalledWith(expect.objectContaining({ operationType: 'GLOSSARY_CSV_EXPORTED' }));
  });

  it('所属していないチームは 404、Reviewer は 403', async () => {
    await expect(exportCsv(leader, 'teamB')).rejects.toMatchObject({ statusCode: 404 });
    await expect(exportCsv(reviewer, 'teamA')).rejects.toMatchObject({ statusCode: 403 });
  });

  it('書き出した CSV を取り込むと、同じ用語が得られる（往復）', async () => {
    put('teamA', '売上予測', { reading: 'うりあげ', category: '財務', note: 'メモ, "引用"' });
    const { csv } = await exportCsv(leader, 'teamA');
    state.glossary.clear();
    const result = await importCsv(leader, 'teamA', csv);
    expect(result.created).toBe(1);
    expect(state.glossary.get(k('teamA', computeTermKey('売上予測')))).toMatchObject({
      reading: 'うりあげ',
      category: '財務',
      note: 'メモ, "引用"',
    });
  });
});
