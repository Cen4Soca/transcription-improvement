import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sanitizeMetadata } from '../utils/metadata-sanitizer.js';
import type { GlossaryTerm, ScreenTerm, ScreenTermSource } from '../types/screen-text.js';

// In-memory stand-ins for the repositories, so the tests exercise the service's decisions
// (permissions, eligibility, duplicates, lazy creation) rather than call sequences.
const state = vi.hoisted(() => ({
  screenTerms: new Map<string, import('../types/screen-text.js').ScreenTerm>(),
  glossary: new Map<string, import('../types/screen-text.js').GlossaryTerm>(),
  sources: [] as import('../types/screen-text.js').ScreenTermSource[],
  sessionTeams: [] as string[],
  userTeams: [] as string[],
  segments: [] as Array<{ segmentId: string; startTime: number; originalText: string }>,
  media: null as null | { mediaFileId: string; screenTextActiveJobId?: string },
  accessDenied: false,
}));

vi.mock('../repositories/screen-term-repository.js', () => ({
  listScreenTerms: vi.fn(async () => [...state.screenTerms.values()]),
  createScreenTerm: vi.fn(async (term: ScreenTerm) => {
    if (state.screenTerms.has(term.termKey)) return false;
    state.screenTerms.set(term.termKey, term);
    return true;
  }),
  getScreenTerm: vi.fn(async (_sessionId: string, termKey: string) => state.screenTerms.get(termKey) ?? null),
  approveScreenTermForTeam: vi.fn(async (_s: string, termKey: string, teamId: string) => {
    const term = state.screenTerms.get(termKey);
    if (!term) return false;
    if (!term.approvedTeamIds.includes(teamId)) term.approvedTeamIds = [...term.approvedTeamIds, teamId];
    term.status = 'APPROVED';
    return true;
  }),
  setScreenTermStatus: vi.fn(async (_s: string, termKey: string, status: ScreenTerm['status']) => {
    const term = state.screenTerms.get(termKey);
    if (!term) return false;
    term.status = status;
    return true;
  }),
  editScreenTerm: vi.fn(async (_s: string, termKey: string, edit: Record<string, string | undefined>) => {
    const term = state.screenTerms.get(termKey);
    if (!term) return false;
    Object.assign(term, Object.fromEntries(Object.entries(edit).filter(([, v]) => v !== undefined)));
    return true;
  }),
}));
vi.mock('../repositories/screen-text-repository.js', () => ({
  listScreenTermSources: vi.fn(async () => state.sources),
}));
vi.mock('../repositories/media-file-repository.js', () => ({
  getById: vi.fn(async () => state.media),
}));
vi.mock('../repositories/glossary-repository.js', () => ({
  getGlossaryTerm: vi.fn(async (teamId: string, termKey: string) => state.glossary.get(`${teamId}/${termKey}`) ?? null),
  countGlossaryTerms: vi.fn(async (teamId: string) =>
    [...state.glossary.values()].filter((t) => t.teamId === teamId).length
  ),
  createGlossaryTerm: vi.fn(async (term: GlossaryTerm) => {
    const key = `${term.teamId}/${term.termKey}`;
    if (state.glossary.has(key)) return false;
    state.glossary.set(key, term);
    return true;
  }),
}));
vi.mock('../repositories/segment-repository.js', () => ({
  getSessionSegments: vi.fn(async () => state.segments),
}));
vi.mock('../repositories/team-repository.js', () => ({
  getTeamById: vi.fn(async (teamId: string) => ({ teamId, name: `Team ${teamId}` })),
  getTeamIdsForSession: vi.fn(async () => state.sessionTeams),
}));
vi.mock('./access-control-service.js', () => ({
  checkSessionAccess: vi.fn(async () => {
    if (state.accessDenied) {
      const { notFoundError } = await import('../utils/error-handler.js');
      throw notFoundError('Resource not found');
    }
  }),
  getUserTeamIds: vi.fn(async () => state.userTeams),
}));
vi.mock('./audit-service.js', () => ({ recordAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock('./screen-text-service.js', () => ({
  resolveMediaFileIdForSession: vi.fn(async () => (state.media ? state.media.mediaFileId : null)),
}));

import { listScreenTermsForSession, updateScreenTerm } from './screen-term-service.js';
import { recordAuditLog } from './audit-service.js';
import { computeTermKey } from '../utils/glossary-term.js';
import type { AuthUser } from '../utils/auth-middleware.js';

const leader = { userId: 'leader', email: 'l@x.com', displayName: 'L', role: 'TEAM_LEADER' } as AuthUser;
const reviewer = { ...leader, userId: 'rev', role: 'REVIEWER' } as AuthUser;
const admin = { ...leader, userId: 'adm', role: 'ADMIN' } as AuthUser;

function source(term: string, intervals = 1, lineCount = 1, familiarity?: number): ScreenTermSource {
  return {
    ...(familiarity !== undefined ? { familiarity } : {}),
    mediaFileId: 'm1',
    jobId: 'job1',
    termKey: computeTermKey(term),
    term,
    intervals: Array.from({ length: intervals }, (_, i) => ({ startSec: i * 10, endSec: i * 10 + 5 })),
    lineCount,
  };
}

beforeEach(() => {
  state.screenTerms.clear();
  state.glossary.clear();
  state.sources = [source('ゼロトラスト'), source('売上予測', 3)];
  state.sessionTeams = ['teamA', 'teamB'];
  state.userTeams = ['teamA'];
  state.segments = [{ segmentId: 's1', startTime: 0, originalText: '売上予測の話です' }];
  state.media = { mediaFileId: 'm1', screenTextActiveJobId: 'job1' };
  state.accessDenied = false;
  vi.mocked(recordAuditLog).mockClear();
});

describe('listScreenTermsForSession', () => {
  it('Reviewer は 403 で拒否する', async () => {
    await expect(listScreenTermsForSession(reviewer, 'sess')).rejects.toMatchObject({ statusCode: 403 });
  });

  it('セッションにアクセスできなければ 404', async () => {
    state.accessDenied = true;
    await expect(listScreenTermsForSession(leader, 'sess')).rejects.toMatchObject({ statusCode: 404 });
  });

  it('抽出結果から候補を遅延作成し、承認できるチームは共通部分だけ返す', async () => {
    const view = await listScreenTermsForSession(leader, 'sess');
    expect(view.terms.map((t) => t.term).sort()).toEqual(['ゼロトラスト', '売上予測']);
    expect(view.eligibleTeams).toEqual([{ teamId: 'teamA', name: 'Team teamA' }]);
    expect(state.screenTerms.size).toBe(2);
  });

  it('Admin は割り当てられた全チームが承認先になる', async () => {
    const view = await listScreenTermsForSession(admin, 'sess');
    expect(view.eligibleTeams.map((t) => t.teamId)).toEqual(['teamA', 'teamB']);
  });

  it('2回目の取得は、既存の状態を変えず、重複して作らない', async () => {
    await listScreenTermsForSession(leader, 'sess');
    state.screenTerms.get(computeTermKey('ゼロトラスト'))!.status = 'REJECTED';
    await listScreenTermsForSession(leader, 'sess');
    expect(state.screenTerms.size).toBe(2);
    expect(state.screenTerms.get(computeTermKey('ゼロトラスト'))!.status).toBe('REJECTED');
  });

  it('優先度: 複数のスライドに出る語は高く、本文に現れない語は低い。未処理を先、却下を後に並べる', async () => {
    const view = await listScreenTermsForSession(leader, 'sess');
    const byTerm = Object.fromEntries(view.terms.map((t) => [t.term, t.priority]));
    expect(byTerm['売上予測']).toBe('HIGH'); // 3 intervals
    expect(byTerm['ゼロトラスト']).toBe('LOW'); // not in the transcript
    expect(view.terms[0].term).toBe('売上予測');

    state.screenTerms.get(computeTermKey('売上予測'))!.status = 'REJECTED';
    const again = await listScreenTermsForSession(leader, 'sess');
    expect(again.terms.map((t) => t.status)).toEqual(['CANDIDATE', 'REJECTED']);
  });

  describe('一般的な用語（isGeneral）', () => {
    const generalOf = async () => {
      const view = await listScreenTermsForSession(leader, 'sess');
      return Object.fromEntries(view.terms.map((t) => [t.term, t.isGeneral]));
    };
    it('点数が基準以上の用語だけを一般的とする。6文字以上は3点、5文字以下は4点から', async () => {
      state.sources = [
        source('Snowflake', 1, 1, 3), // 9 chars, 3 -> general
        source('Slack', 1, 1, 3), // 5 chars, 3 -> not enough for a short term
        source('Teams', 1, 1, 4), // 5 chars, 4 -> general
        source('GNKK', 1, 1, 1), // organisation specific
        source('ゼロトラスト'), // no score
      ];
      expect(await generalOf()).toEqual({
        Snowflake: true,
        Slack: false,
        Teams: true,
        GNKK: false,
        ゼロトラスト: false,
      });
    });
    it('点数は、最新の抽出結果から取る（セッションに作成済みの候補にも効く）', async () => {
      state.sources = [source('Snowflake')];
      expect(await generalOf()).toEqual({ Snowflake: false });
      state.sources = [source('Snowflake', 1, 1, 5)];
      expect(await generalOf()).toEqual({ Snowflake: true });
    });
    it('文字起こしに似た別表記がある用語（誤認識の疑い）は、点数が高くても一般的としない', async () => {
      state.segments = [{ segmentId: 's1', startTime: 0, originalText: 'スノーフレイクとスノーフレクの話' }];
      state.sources = [source('スノーフレーク', 1, 1, 5)];
      const view = await listScreenTermsForSession(leader, 'sess');
      expect(view.terms[0]).toMatchObject({ priority: 'HIGH', isGeneral: false });
    });
    it('複数のスライドに出るだけで優先度が高い用語は、点数が基準以上なら一般的とする', async () => {
      state.sources = [source('Snowflake', 3, 1, 5)]; // 3 intervals -> HIGH, no similar spelling
      const view = await listScreenTermsForSession(leader, 'sess');
      expect(view.terms[0]).toMatchObject({ priority: 'HIGH', isGeneral: true });
    });
    it('承認済み・却下済み、表記を編集した候補は、一般的としない', async () => {
      state.sources = [source('Snowflake', 1, 1, 5), source('QuickSight', 1, 1, 5), source('Redshift', 1, 1, 5)];
      await listScreenTermsForSession(leader, 'sess');
      state.screenTerms.get(computeTermKey('Snowflake'))!.status = 'APPROVED';
      state.screenTerms.get(computeTermKey('QuickSight'))!.status = 'REJECTED';
      state.screenTerms.get(computeTermKey('Redshift'))!.editedTerm = 'Amazon Redshift';
      expect(await generalOf()).toEqual({ Snowflake: false, QuickSight: false, Redshift: false });
    });
    it('点数を一覧に含める（ない用語は含めない）', async () => {
      state.sources = [source('Snowflake', 1, 1, 4), source('ゼロトラスト')];
      const view = await listScreenTermsForSession(leader, 'sess');
      expect(view.terms.find((t) => t.term === 'Snowflake')?.familiarity).toBe(4);
      expect(view.terms.find((t) => t.term === 'ゼロトラスト')).not.toHaveProperty('familiarity');
    });
  });
  it('メディアに公開済みの抽出結果がなければ、空の一覧', async () => {
    state.media = { mediaFileId: 'm1' };
    const view = await listScreenTermsForSession(leader, 'sess');
    expect(view.terms).toEqual([]);
  });

  it('他チームの承認状態を返さない', async () => {
    await listScreenTermsForSession(leader, 'sess');
    const key = computeTermKey('売上予測');
    state.screenTerms.get(key)!.approvedTeamIds = ['teamA', 'teamB'];
    const view = await listScreenTermsForSession(leader, 'sess');
    expect(view.terms.find((t) => t.termKey === key)!.approvedTeamIds).toEqual(['teamA']);
  });
});

describe('updateScreenTerm - approve', () => {
  const key = computeTermKey('売上予測');

  it('Reviewer は 403', async () => {
    await expect(
      updateScreenTerm(reviewer, 'sess', key, { action: 'approve', teamId: 'teamA' })
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('承認先が必須', async () => {
    await expect(updateScreenTerm(leader, 'sess', key, { action: 'approve' })).rejects.toMatchObject({
      statusCode: 400,
      errorCode: 'SCREEN_TERM_ACTION_INVALID',
    });
  });

  it('EligibleTeams に含まれないチームへは 403 で、何も作らない', async () => {
    await expect(
      updateScreenTerm(leader, 'sess', key, { action: 'approve', teamId: 'teamB' })
    ).rejects.toMatchObject({ statusCode: 403, errorCode: 'SCREEN_TERM_TEAM_NOT_ELIGIBLE' });
    expect(state.glossary.size).toBe(0);
    expect(recordAuditLog).not.toHaveBeenCalled();
  });

  it('存在しない候補は 404', async () => {
    await expect(
      updateScreenTerm(leader, 'sess', 'nope', { action: 'approve', teamId: 'teamA' })
    ).rejects.toMatchObject({ statusCode: 404, errorCode: 'SCREEN_TERM_NOT_FOUND' });
  });

  it('GlossaryTerm を作成し、候補を承認済みにして、監査ログを残す', async () => {
    const result = await updateScreenTerm(leader, 'sess', key, { action: 'approve', teamId: 'teamA' });
    expect(result.glossaryTermCreated).toBe(true);
    expect(result.term.status).toBe('APPROVED');
    expect(result.term.approvedTeamIds).toEqual(['teamA']);
    const created = state.glossary.get(`teamA/${key}`)!;
    expect(created).toMatchObject({ term: '売上予測', source: 'SCREEN', approvedBy: 'leader' });
    const log = vi.mocked(recordAuditLog).mock.calls.map((c) => c[0]).find((l) => l.operationType === 'SCREEN_TERM_APPROVED')!;
    // What is actually stored, after the metadata sanitizer (Requirement 14.22):
    const stored = sanitizeMetadata(log.metadata)!;
    expect(stored.resourceName).toBe('売上予測');
    expect(stored.reason).toBe('GLOSSARY_TERM_CREATED');
    expect(JSON.parse(stored.newValue)).toEqual({ sessionId: 'sess', teamId: 'teamA' });
  });

  it('同じチームに同じ用語があれば、既存を維持して重複を作らない', async () => {
    const existing: GlossaryTerm = {
      teamId: 'teamA', termKey: key, term: '売上予測', note: '既存のメモ', source: 'MANUAL',
      approvedBy: 'someone', createdAt: '2025-01-01T00:00:00.000Z', updatedAt: '2025-01-01T00:00:00.000Z',
    };
    state.glossary.set(`teamA/${key}`, existing);
    const result = await updateScreenTerm(leader, 'sess', key, { action: 'approve', teamId: 'teamA' });
    expect(result.glossaryTermCreated).toBe(false);
    expect(state.glossary.get(`teamA/${key}`)).toBe(existing);
    expect(result.term.status).toBe('APPROVED');
  });

  it('編集後の表記・読み・カテゴリで GlossaryTerm を作る', async () => {
    await updateScreenTerm(leader, 'sess', key, { action: 'edit', term: '売上予測値', reading: 'うりあげよそくち' });
    await updateScreenTerm(leader, 'sess', key, { action: 'approve', teamId: 'teamA', category: '財務' });
    const created = state.glossary.get(`teamA/${computeTermKey('売上予測値')}`)!;
    expect(created).toMatchObject({ term: '売上予測値', reading: 'うりあげよそくち', category: '財務' });
  });

  it('複数のチームが、それぞれ同じ候補を承認できる', async () => {
    state.userTeams = ['teamA', 'teamB'];
    await updateScreenTerm(leader, 'sess', key, { action: 'approve', teamId: 'teamA' });
    const result = await updateScreenTerm(leader, 'sess', key, { action: 'approve', teamId: 'teamB' });
    expect(result.term.approvedTeamIds).toEqual(['teamA', 'teamB']);
    expect(state.glossary.has(`teamA/${key}`)).toBe(true);
    expect(state.glossary.has(`teamB/${key}`)).toBe(true);
  });

  it('文字数の上限を超える表記は 400', async () => {
    await expect(
      updateScreenTerm(leader, 'sess', key, { action: 'approve', teamId: 'teamA', term: 'あ'.repeat(101) })
    ).rejects.toMatchObject({ statusCode: 400, errorCode: 'GLOSSARY_TERM_INVALID' });
  });

  it('チームの上限に達していれば 429 で、作らない', async () => {
    vi.stubEnv('GLOSSARY_MAX_TERMS_PER_TEAM', '1');
    try {
      state.glossary.set('teamA/other', {
        teamId: 'teamA', termKey: 'other', term: '別', source: 'MANUAL', approvedBy: 'x',
        createdAt: '', updatedAt: '',
      });
      await expect(
        updateScreenTerm(leader, 'sess', key, { action: 'approve', teamId: 'teamA' })
      ).rejects.toMatchObject({ statusCode: 429, errorCode: 'GLOSSARY_LIMIT_EXCEEDED' });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('updateScreenTerm - reject / edit', () => {
  const key = computeTermKey('ゼロトラスト');

  it('却下すると状態が REJECTED になり、監査ログを残す', async () => {
    const result = await updateScreenTerm(leader, 'sess', key, { action: 'reject' });
    expect(result.term.status).toBe('REJECTED');
    expect(recordAuditLog).toHaveBeenCalledWith(expect.objectContaining({ operationType: 'SCREEN_TERM_REJECTED' }));
  });

  it('承認済みの候補は却下できない', async () => {
    await updateScreenTerm(leader, 'sess', key, { action: 'approve', teamId: 'teamA' });
    await expect(updateScreenTerm(leader, 'sess', key, { action: 'reject' })).rejects.toMatchObject({
      statusCode: 400,
      errorCode: 'SCREEN_TERM_ACTION_INVALID',
    });
  });

  it('編集は表記・読み・カテゴリを保存し、監査ログを残す', async () => {
    const result = await updateScreenTerm(leader, 'sess', key, { action: 'edit', term: 'ゼロトラスト型', category: 'セキュリティ' });
    expect(result.term.editedTerm).toBe('ゼロトラスト型');
    expect(result.term.category).toBe('セキュリティ');
    expect(recordAuditLog).toHaveBeenCalledWith(expect.objectContaining({ operationType: 'SCREEN_TERM_EDITED' }));
  });

  it('編集する項目がなければ 400', async () => {
    await expect(updateScreenTerm(leader, 'sess', key, { action: 'edit' })).rejects.toMatchObject({ statusCode: 400 });
  });

  it('未知の操作は 400', async () => {
    await expect(
      updateScreenTerm(leader, 'sess', key, { action: 'explode' as never })
    ).rejects.toMatchObject({ statusCode: 400, errorCode: 'SCREEN_TERM_ACTION_INVALID' });
  });
});
