import { beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import {
  clearSuggestionContextCaches,
  generateSuggestions,
  getSuggestionContext,
  mergeSuggestions,
  type BedrockSuggestionProvider,
  type ComprehendSuggestionProvider,
  type ReferenceResolutionProvider,
  type SuggestionCandidate,
} from './suggestion-service.js';
import type { AuthUser } from '../utils/auth-middleware.js';
import type { ScreenLine } from '../types/screen-text.js';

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

const reviewer = { userId: 'u1', email: 'u1@example.com', displayName: 'U1', role: 'REVIEWER' } as AuthUser;
const TEXT = 'これを見てください';

function screenLine(text: string, startSec: number, endSec: number): ScreenLine {
  return { mediaFileId: 'media-1', jobId: 'job-1', text, textKey: text.replace(/\s/g, ''), startSec, endSec, confidence: 99 };
}

function setup(lines: ScreenLine[] = [screenLine('売上予測モデル', 98, 130)], text = TEXT) {
  vi.mocked(getSessionById).mockResolvedValue({ sessionId: 'session1', mediaFileId: 'media-1' } as never);
  vi.mocked(getSessionSegments).mockResolvedValue([
    { segmentId: 'seg1', startTime: 0, endTime: 10, originalText: '最初の発言' },
    { segmentId: 'seg2', startTime: 100, endTime: 110, originalText: text },
  ]);
  vi.mocked(mediaFileRepository.getById).mockResolvedValue({
    mediaFileId: 'media-1',
    screenTextActiveJobId: 'job-1',
  } as never);
  vi.mocked(screenTextRepository.listScreenLines).mockResolvedValue(lines);
  vi.mocked(glossaryRepository.listGlossaryTerms).mockResolvedValue([]);
  vi.mocked(getTeamIdsForSession).mockResolvedValue([]);
  vi.mocked(getUserTeamIds).mockResolvedValue([]);
  vi.mocked(resolveMediaFileIdForSession).mockResolvedValue(null);
}

const comprehend: ComprehendSuggestionProvider = { getSuggestions: vi.fn().mockResolvedValue([]) };

function bedrockReturning(...texts: string[]): BedrockSuggestionProvider {
  return {
    getSuggestions: vi.fn().mockResolvedValue(texts.map((text) => ({ text, source: 'bedrock' as const }))),
  };
}

function referenceReturning(...answers: Array<{ id: number; term: string; confidence: number }>): ReferenceResolutionProvider {
  return { resolve: vi.fn().mockResolvedValue(answers) };
}

beforeEach(() => {
  vi.resetAllMocks();
  clearSuggestionContextCaches();
  vi.mocked(docClient.send).mockResolvedValue({ Items: [] } as never);
  vi.mocked(comprehend.getSuggestions).mockResolvedValue([]);
  setup();
});

describe('getSuggestionContext - referenceMaterial', () => {
  it('プロンプトに入れた画面内テキストを、検証用の材料として返す', async () => {
    const { referenceMaterial } = await getSuggestionContext('session1', 'seg2', reviewer);
    expect(referenceMaterial.screenTexts).toEqual(['売上予測モデル']);
    expect(referenceMaterial.glossaryTerms).toEqual([]);
  });
});

describe('generateSuggestions - 指示語の補完', () => {
  it('指示語と画面内テキストがあれば、補完候補を source=screen-reference で返す', async () => {
    const reference = referenceReturning({ id: 1, term: '売上予測モデル', confidence: 0.9 });
    const result = await generateSuggestions('session1', 'seg2', TEXT, reviewer, bedrockReturning('これを見てください。'), comprehend, reference);

    const candidate = result.suggestions.find((s) => s.source === 'screen-reference');
    expect(candidate).toEqual({
      text: 'これ（売上予測モデル）を見てください',
      source: 'screen-reference',
      annotations: [{ surface: 'これ', term: '売上予測モデル' }],
    });
    expect(result.hasExternalApiError).toBe(false);
  });

  it('モデルには、指示語の一覧と画面内テキストの文脈を渡す', async () => {
    const reference = referenceReturning();
    await generateSuggestions('session1', 'seg2', TEXT, reviewer, bedrockReturning(), comprehend, reference);

    const params = vi.mocked(reference.resolve).mock.calls[0][0];
    expect(params.text).toBe(TEXT);
    expect(params.matches).toEqual([{ surface: 'これ', index: 0 }]);
    expect(params.context).toContain('- 売上予測モデル');
  });

  it('指示語がないセグメントでは、モデルを呼ばない', async () => {
    const reference = referenceReturning({ id: 1, term: '売上予測モデル', confidence: 0.9 });
    const result = await generateSuggestions('session1', 'seg2', '売上について話します', reviewer, bedrockReturning(), comprehend, reference);

    expect(reference.resolve).not.toHaveBeenCalled();
    expect(result.suggestions.some((s) => s.source === 'screen-reference')).toBe(false);
  });

  it('時刻付近に画面内テキストがなければ、モデルを呼ばない', async () => {
    setup([screenLine('無関係な古いスライド', 0, 20)]);
    const reference = referenceReturning({ id: 1, term: '無関係な古いスライド', confidence: 0.9 });
    const result = await generateSuggestions('session1', 'seg2', TEXT, reviewer, bedrockReturning(), comprehend, reference);

    expect(reference.resolve).not.toHaveBeenCalled();
    expect(result.suggestions.some((s) => s.source === 'screen-reference')).toBe(false);
  });

  it('画面内テキストにも用語集にもない語は、候補にしない', async () => {
    const reference = referenceReturning({ id: 1, term: '存在しない用語', confidence: 0.99 });
    const result = await generateSuggestions('session1', 'seg2', TEXT, reviewer, bedrockReturning(), comprehend, reference);
    expect(result.suggestions.some((s) => s.source === 'screen-reference')).toBe(false);
  });

  it('確信度が閾値未満なら、候補にしない', async () => {
    const reference = referenceReturning({ id: 1, term: '売上予測モデル', confidence: 0.5 });
    const result = await generateSuggestions('session1', 'seg2', TEXT, reviewer, bedrockReturning(), comprehend, reference);
    expect(result.suggestions.some((s) => s.source === 'screen-reference')).toBe(false);
  });

  it('補完が失敗しても、他の候補は返り、エラーフラグも立たない', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const reference: ReferenceResolutionProvider = { resolve: vi.fn().mockRejectedValue(new Error('Bedrock down')) };
      const result = await generateSuggestions('session1', 'seg2', TEXT, reviewer, bedrockReturning('修正案A'), comprehend, reference);

      expect(result.suggestions).toEqual([{ text: '修正案A', source: 'bedrock' }]);
      expect(result.hasExternalApiError).toBe(false);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Reference resolution failed'), expect.any(Error));
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('他の候補が多くても、補完候補は5件の上限で押し出されない', async () => {
    const reference = referenceReturning({ id: 1, term: '売上予測モデル', confidence: 0.9 });
    vi.mocked(comprehend.getSuggestions).mockResolvedValue(
      ['a', 'b', 'c', 'd', 'e', 'f'].map((text) => ({ text, source: 'comprehend' as const }))
    );
    const result = await generateSuggestions('session1', 'seg2', TEXT, reviewer, bedrockReturning('x', 'y', 'z'), comprehend, reference);

    expect(result.suggestions).toHaveLength(5);
    expect(result.suggestions[0].source).toBe('screen-reference');
  });
});

describe('Feature: demonstrative-resolution, Property 5: mergeSuggestions は補完候補の注釈を保ち、重複せず、履歴の次に並べる', () => {
  /**
   * **Validates: Requirements R1.3, R2.5**
   */
  it('keeps annotations, has no duplicate text, and ranks references after history', () => {
    const candidate = (source: SuggestionCandidate['source']) =>
      fc.record({ text: fc.constantFrom('a', 'b', 'c', 'd', 'e', ' a '), source: fc.constant(source) });
    const reference = fc.record({
      text: fc.constantFrom('a', 'b', 'c', 'd', 'e'),
      source: fc.constant('screen-reference' as const),
      annotations: fc.constant([{ surface: 'これ', term: 'モデル' }]),
    });
    fc.assert(
      fc.property(
        fc.array(candidate('history'), { maxLength: 4 }),
        fc.array(candidate('bedrock'), { maxLength: 4 }),
        fc.array(candidate('comprehend'), { maxLength: 4 }),
        fc.array(reference, { maxLength: 3 }),
        (history, bedrock, comprehendCandidates, references) => {
          const merged = mergeSuggestions(history, bedrock, comprehendCandidates, references);
          const texts = merged.map((s) => s.text);
          expect(new Set(texts).size).toBe(texts.length);
          for (const s of merged) {
            if (s.source === 'screen-reference') expect(s.annotations).toEqual([{ surface: 'これ', term: 'モデル' }]);
          }
          const order = merged.map((s) => s.source);
          const lastHistory = order.lastIndexOf('history');
          const firstReference = order.indexOf('screen-reference');
          if (lastHistory >= 0 && firstReference >= 0) expect(lastHistory).toBeLessThan(firstReference);
          const firstBedrock = order.indexOf('bedrock');
          const lastReference = order.lastIndexOf('screen-reference');
          if (firstBedrock >= 0 && lastReference >= 0) expect(lastReference).toBeLessThan(firstBedrock);
        }
      ),
      { numRuns: 100 }
    );
  });
});
