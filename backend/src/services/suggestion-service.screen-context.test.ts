import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearSuggestionContextCaches,
  generateSuggestions,
  getSuggestionContext,
  type BedrockSuggestionProvider,
  type ComprehendSuggestionProvider,
} from './suggestion-service.js';
import type { AuthUser } from '../utils/auth-middleware.js';
import type { GlossaryTerm, ScreenLine } from '../types/screen-text.js';

vi.mock('../utils/dynamodb-client.js', () => ({
  docClient: { send: vi.fn().mockResolvedValue({ Items: [] }) },
  TABLE_NAME: 'TestTable',
}));
vi.mock('../repositories/segment-repository.js', () => ({ getSessionSegments: vi.fn() }));
vi.mock('../repositories/session-repository.js', () => ({ getSessionById: vi.fn() }));
vi.mock('../repositories/media-file-repository.js', () => ({ getById: vi.fn() }));
vi.mock('../repositories/screen-text-repository.js', () => ({ listScreenLines: vi.fn() }));
vi.mock('../repositories/glossary-repository.js', () => ({ listGlossaryTerms: vi.fn() }));
vi.mock('../repositories/team-repository.js', () => ({ getTeamIdsForSession: vi.fn() }));
vi.mock('./access-control-service.js', () => ({ getUserTeamIds: vi.fn() }));
vi.mock('./screen-text-service.js', () => ({ resolveMediaFileIdForSession: vi.fn() }));

import { docClient } from '../utils/dynamodb-client.js';
import { getSessionSegments } from '../repositories/segment-repository.js';
import { getSessionById } from '../repositories/session-repository.js';
import * as mediaFileRepository from '../repositories/media-file-repository.js';
import * as screenTextRepository from '../repositories/screen-text-repository.js';
import * as glossaryRepository from '../repositories/glossary-repository.js';
import { getTeamIdsForSession } from '../repositories/team-repository.js';
import { getUserTeamIds } from './access-control-service.js';
import { resolveMediaFileIdForSession } from './screen-text-service.js';

const reviewer: AuthUser = {
  userId: 'u1',
  email: 'u1@example.com',
  displayName: 'U1',
  role: 'REVIEWER',
} as AuthUser;
const admin: AuthUser = { ...reviewer, userId: 'admin', role: 'ADMIN' } as AuthUser;

function screenLine(text: string, startSec: number, endSec: number): ScreenLine {
  return {
    mediaFileId: 'media-1',
    jobId: 'job-1',
    text,
    textKey: text.replace(/\s/g, ''),
    startSec,
    endSec,
    confidence: 99,
  };
}

function glossaryTerm(teamId: string, term: string, updatedAt = '2026-01-01T00:00:00.000Z'): GlossaryTerm {
  return {
    teamId,
    termKey: `${teamId}-${term}`,
    term,
    source: 'MANUAL',
    approvedBy: 'u1',
    createdAt: updatedAt,
    updatedAt,
  };
}

const segments = [
  { segmentId: 'seg1', startTime: 0, endTime: 10, originalText: '最初の発言' },
  { segmentId: 'seg2', startTime: 100, endTime: 110, originalText: '売上よそくについて' },
];

function setupBase(options: { mediaFileId?: string | undefined } = { mediaFileId: 'media-1' }) {
  vi.mocked(getSessionById).mockResolvedValue({
    sessionId: 'session1',
    mediaFileId: options.mediaFileId,
  } as never);
  vi.mocked(getSessionSegments).mockResolvedValue(segments);
  vi.mocked(mediaFileRepository.getById).mockResolvedValue({
    mediaFileId: 'media-1',
    screenTextActiveJobId: 'job-1',
  } as never);
  vi.mocked(screenTextRepository.listScreenLines).mockResolvedValue([
    screenLine('売上予測', 98, 130),
    screenLine('無関係な古いスライド', 0, 20),
  ]);
  vi.mocked(glossaryRepository.listGlossaryTerms).mockResolvedValue([]);
  vi.mocked(getTeamIdsForSession).mockResolvedValue([]);
  vi.mocked(getUserTeamIds).mockResolvedValue([]);
  vi.mocked(resolveMediaFileIdForSession).mockResolvedValue(null);
}

beforeEach(() => {
  vi.resetAllMocks();
  clearSuggestionContextCaches();
  vi.mocked(docClient.send).mockResolvedValue({ Items: [] } as never);
  setupBase();
});

describe('getSuggestionContext - 画面内テキスト', () => {
  it('セグメントの前後の範囲の行だけを文脈に入れ、evidence.screenText を立てる', async () => {
    const { context, evidence } = await getSuggestionContext('session1', 'seg2', reviewer);
    expect(context).toContain('- 売上予測');
    expect(context).not.toContain('無関係な古いスライド');
    expect(evidence).toEqual({ screenText: true, glossary: false });
    expect(mediaFileRepository.getById).toHaveBeenCalledWith('media-1');
    expect(screenTextRepository.listScreenLines).toHaveBeenCalledWith('media-1', 'job-1');
  });

  it('セッションに mediaFileId がなければ、解決した ID を使う', async () => {
    setupBase({ mediaFileId: undefined });
    vi.mocked(resolveMediaFileIdForSession).mockResolvedValue('media-1');
    const { evidence } = await getSuggestionContext('session1', 'seg2', reviewer);
    expect(resolveMediaFileIdForSession).toHaveBeenCalledWith('session1');
    expect(evidence.screenText).toBe(true);
  });

  it('公開された世代がなければ、画面内テキストの節を出さない', async () => {
    vi.mocked(mediaFileRepository.getById).mockResolvedValue({ mediaFileId: 'media-1' } as never);
    const { context, evidence } = await getSuggestionContext('session1', 'seg2', reviewer);
    expect(context).not.toContain('画面に表示されていた文字');
    expect(evidence.screenText).toBe(false);
    expect(screenTextRepository.listScreenLines).not.toHaveBeenCalled();
  });

  it('取得に失敗しても、その節だけを除いて継続する', async () => {
    vi.mocked(screenTextRepository.listScreenLines).mockRejectedValue(new Error('boom'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { context, evidence } = await getSuggestionContext('session1', 'seg2', reviewer);
      expect(evidence.screenText).toBe(false);
      expect(context).toContain('前後の文脈');
      expect(errorSpy).toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('同じメディアの2回目は、インスタンス内キャッシュを使う', async () => {
    await getSuggestionContext('session1', 'seg2', reviewer);
    await getSuggestionContext('session1', 'seg2', reviewer);
    expect(screenTextRepository.listScreenLines).toHaveBeenCalledTimes(1);
  });
});

describe('getSuggestionContext - 用語集', () => {
  it('ユーザーなしのときは用語集を使わない（チームの解決もしない）', async () => {
    const { evidence } = await getSuggestionContext('session1', 'seg2');
    expect(evidence.glossary).toBe(false);
    expect(getTeamIdsForSession).not.toHaveBeenCalled();
    expect(glossaryRepository.listGlossaryTerms).not.toHaveBeenCalled();
  });

  it('EligibleTeams が空のときは用語集を読まない', async () => {
    vi.mocked(getTeamIdsForSession).mockResolvedValue(['teamA']);
    vi.mocked(getUserTeamIds).mockResolvedValue(['teamB']);
    const { evidence } = await getSuggestionContext('session1', 'seg2', reviewer);
    expect(evidence.glossary).toBe(false);
    expect(glossaryRepository.listGlossaryTerms).not.toHaveBeenCalled();
  });

  it('セッションの割り当てチームとユーザーの所属チームの共通部分だけの用語を使う', async () => {
    vi.mocked(getTeamIdsForSession).mockResolvedValue(['teamA', 'teamB']);
    vi.mocked(getUserTeamIds).mockResolvedValue(['teamA', 'teamC']);
    vi.mocked(glossaryRepository.listGlossaryTerms).mockImplementation(async (teamId: string) =>
      teamId === 'teamA' ? [glossaryTerm('teamA', '売上予測')] : [glossaryTerm(teamId, '他チームの用語')]
    );
    const { context, evidence } = await getSuggestionContext('session1', 'seg2', reviewer);
    expect(evidence.glossary).toBe(true);
    expect(context).toContain('- 売上予測');
    expect(context).not.toContain('他チームの用語');
    expect(glossaryRepository.listGlossaryTerms).toHaveBeenCalledTimes(1);
    expect(glossaryRepository.listGlossaryTerms).toHaveBeenCalledWith('teamA');
  });

  it('管理者は、セッションの割り当てチームすべての用語を使う（所属チームは引かない）', async () => {
    vi.mocked(getTeamIdsForSession).mockResolvedValue(['teamA', 'teamB']);
    vi.mocked(glossaryRepository.listGlossaryTerms).mockImplementation(async (teamId: string) => [
      glossaryTerm(teamId, `${teamId}の用語`),
    ]);
    const { context } = await getSuggestionContext('session1', 'seg2', admin);
    expect(context).toContain('teamAの用語');
    expect(context).toContain('teamBの用語');
    expect(getUserTeamIds).not.toHaveBeenCalled();
  });

  it('用語は上限の件数までにし、本文に現れる用語を先に入れる', async () => {
    vi.stubEnv('SUGGESTION_GLOSSARY_MAX_TERMS', '2');
    try {
      vi.mocked(getTeamIdsForSession).mockResolvedValue(['teamA']);
      vi.mocked(getUserTeamIds).mockResolvedValue(['teamA']);
      vi.mocked(glossaryRepository.listGlossaryTerms).mockResolvedValue([
        glossaryTerm('teamA', '無関係その1', '2026-09-01T00:00:00.000Z'),
        glossaryTerm('teamA', '無関係その2', '2026-08-01T00:00:00.000Z'),
        glossaryTerm('teamA', '売上予測', '2020-01-01T00:00:00.000Z'),
      ]);
      const { context } = await getSuggestionContext('session1', 'seg2', reviewer);
      const glossaryRows = context
        .split('用語集（')[1]
        .split('\n')
        .filter((row) => row.startsWith('- '));
      // The term that appears in the segment text comes first; the cap is 2.
      expect(glossaryRows).toHaveLength(2);
      expect(glossaryRows[0]).toBe('- 売上予測');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('用語集の取得に失敗しても、その節だけを除いて継続する', async () => {
    vi.mocked(getTeamIdsForSession).mockResolvedValue(['teamA']);
    vi.mocked(getUserTeamIds).mockResolvedValue(['teamA']);
    vi.mocked(glossaryRepository.listGlossaryTerms).mockRejectedValue(new Error('boom'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { context, evidence } = await getSuggestionContext('session1', 'seg2', reviewer);
      expect(evidence).toEqual({ screenText: true, glossary: false });
      expect(context).toContain('- 売上予測');
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe('generateSuggestions - evidence', () => {
  it('プロンプトの文脈と evidence を返す', async () => {
    vi.mocked(getTeamIdsForSession).mockResolvedValue(['teamA']);
    vi.mocked(getUserTeamIds).mockResolvedValue(['teamA']);
    vi.mocked(glossaryRepository.listGlossaryTerms).mockResolvedValue([glossaryTerm('teamA', '売上予測')]);
    const bedrock: BedrockSuggestionProvider = {
      getSuggestions: vi.fn().mockResolvedValue([{ text: '売上予測について', source: 'bedrock' }]),
    };
    const comprehend: ComprehendSuggestionProvider = { getSuggestions: vi.fn().mockResolvedValue([]) };

    const result = await generateSuggestions('session1', 'seg2', '売上よそくについて', reviewer, bedrock, comprehend);

    expect(result.evidence).toEqual({ screenText: true, glossary: true });
    const context = vi.mocked(bedrock.getSuggestions).mock.calls[0][1] as string;
    expect(context).toContain('用語集（正しい表記');
    expect(context).toContain('UIの文言は無視する');
  });
});
