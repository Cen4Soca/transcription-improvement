import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../repositories/segment-repository.js', () => ({
  listDraftTargetSegments: vi.fn(),
  saveSegmentDraft: vi.fn(),
  markSegmentDraftChecked: vi.fn(),
}));
vi.mock('../repositories/draft-job-repository.js', () => ({
  tryAcquireDraftJob: vi.fn(),
  finishDraftJob: vi.fn(),
  getDraftJob: vi.fn(),
}));
vi.mock('../repositories/user-repository.js', () => ({ getUserById: vi.fn() }));
vi.mock('./suggestion-service.js', async () => {
  const actual = await vi.importActual<typeof import('./suggestion-service.js')>('./suggestion-service.js');
  return { ...actual, resolveEligibleTeams: vi.fn(), loadGlossaryTerms: vi.fn() };
});

import {
  buildBatchPrompt,
  chunkSegments,
  generateDraftSuggestions,
  getDraftConfig,
  hashOriginalText,
  parseBatchResponse,
  selectDraftTargets,
  validateDraft,
  checkDraft,
  DEFAULT_DRAFT_BATCH_SIZE,
  type DraftModelProvider,
} from './draft-suggestion-service.js';
import {
  CORRECTION_TARGET_INSTRUCTION,
  FILLER_AND_MEANING_INSTRUCTION,
  loadGlossaryTerms,
  resolveEligibleTeams,
} from './suggestion-service.js';
import { listDraftTargetSegments, saveSegmentDraft, markSegmentDraftChecked } from '../repositories/segment-repository.js';
import { finishDraftJob, getDraftJob, tryAcquireDraftJob } from '../repositories/draft-job-repository.js';
import { getUserById } from '../repositories/user-repository.js';

const config = getDraftConfig({});

function seg(id: string, text: string, extra: Record<string, unknown> = {}) {
  return { sk: `SEGMENT#${id}`, segmentId: id, startTime: 0, originalText: text, ...extra };
}

describe('getDraftConfig', () => {
  it('uses the provisional defaults', () => {
    expect(config).toEqual({
      batchSize: 30,
      concurrency: 3,
      minLengthRatio: 0.3,
      maxLengthRatio: 1.5,
      batchGlossaryMaxTerms: 50,
      promptVersion: 'v1',
    });
  });

  it('reads overrides and ignores invalid values', () => {
    const c = getDraftConfig({ DRAFT_BATCH_SIZE: '10', DRAFT_CONCURRENCY: 'x', DRAFT_PROMPT_VERSION: 'v2' });
    expect(c.batchSize).toBe(10);
    expect(c.concurrency).toBe(3);
    expect(c.promptVersion).toBe('v2');
  });
});

describe('selectDraftTargets', () => {
  it('skips empty text and segments with a current draft', () => {
    const current = seg('a', 'text a', { draftVersion: 'v1', draftBaseHash: hashOriginalText('text a') });
    const stale = seg('b', 'text b', { draftVersion: 'v1', draftBaseHash: hashOriginalText('old') });
    const oldVersion = seg('c', 'text c', { draftVersion: 'v0', draftBaseHash: hashOriginalText('text c') });
    const { targets, skipped } = selectDraftTargets(
      [current, stale, oldVersion, seg('d', '  '), seg('e', 'text e')],
      'v1'
    );
    expect(targets.map((t) => t.segmentId)).toEqual(['b', 'c', 'e']);
    expect(skipped).toBe(1);
  });
});

describe('chunkSegments', () => {
  it('splits 70 items into batches of 30 keeping order', () => {
    const chunks = chunkSegments(Array.from({ length: 70 }, (_, i) => i), DEFAULT_DRAFT_BATCH_SIZE);
    expect(chunks.map((c) => c.length)).toEqual([30, 30, 10]);
    expect(chunks.flat()[69]).toBe(69);
  });
});

describe('buildBatchPrompt', () => {
  it('includes the shared instructions, ids and glossary', () => {
    const prompt = buildBatchPrompt([seg('a', 'えー、こんにちは')], '用語集:\n- 用語');
    expect(prompt).toContain(CORRECTION_TARGET_INSTRUCTION);
    expect(prompt).toContain(FILLER_AND_MEANING_INSTRUCTION);
    expect(prompt).toContain('"id":"a"');
    expect(prompt).toContain('用語集:');
  });
});

describe('parseBatchResponse', () => {
  const batch = [{ segmentId: 'a' }, { segmentId: 'b' }];

  it('parses a JSON array, also inside a code fence', () => {
    const map = parseBatchResponse('```json\n[{"id":"a","text":"x"},{"id":"b","text":"y"}]\n```', batch);
    expect(map?.get('a')).toBe('x');
    expect(map?.get('b')).toBe('y');
  });

  it('returns null for invalid JSON or unknown ids', () => {
    expect(parseBatchResponse('not json', batch)).toBeNull();
    expect(parseBatchResponse('[{"id":"zzz","text":"x"}]', batch)).toBeNull();
    expect(parseBatchResponse('[{"id":"a"}]', batch)).toBeNull();
  });
});

describe('shared filler and meaning instruction', () => {
  it('removes sentence-initial interjections, keeps meaningful なんか/まあ, and forbids guessing numbers', () => {
    expect(FILLER_AND_MEANING_INSTRUCTION).toContain('「あ、」「あの、」');
    expect(FILLER_AND_MEANING_INSTRUCTION).toContain('「なんか」「まあ」は削除しないで');
    expect(FILLER_AND_MEANING_INSTRUCTION).toContain('数字や固有名詞');
    expect(FILLER_AND_MEANING_INSTRUCTION).toContain('推測で補ったり変更したりしない');
  });
});
describe('buildBatchPrompt (changed segments only)', () => {
  it('asks for the changed segments only, and [] when nothing changed', () => {
    const prompt = buildBatchPrompt([seg('a', 'こんにちは')]);
    expect(prompt).toContain('修正したセグメントだけを出力');
    expect(prompt).toContain('[] だけを出力');
  });
});
describe('checkDraft', () => {
  it('reports the reason a draft is discarded', () => {
    const original = 'a'.repeat(10);
    expect(checkDraft(original, original, config)).toEqual({ reason: 'unchanged' });
    expect(checkDraft(original, '  ', config)).toEqual({ reason: 'empty' });
    expect(checkDraft(original, 'a', config)).toEqual({ reason: 'lengthRatio' });
    expect(checkDraft(original, 'b'.repeat(16), config)).toEqual({ reason: 'lengthRatio' });
    expect(checkDraft('aaaaaaaaaa', ' bbbbbbbb ', config)).toEqual({ text: 'bbbbbbbb' });
  });
});
describe('validateDraft', () => {
  it('discards identical, empty and out-of-range drafts', () => {
    const original = 'a'.repeat(10);
    expect(validateDraft(original, original, config)).toBeNull();
    expect(validateDraft(original, '  ', config)).toBeNull();
    expect(validateDraft(original, 'a', config)).toBeNull(); // 10% < 30%
    expect(validateDraft(original, 'b'.repeat(16), config)).toBeNull(); // 160% > 150%
  });

  it('accepts a draft within bounds (trimmed)', () => {
    expect(validateDraft('aaaaaaaaaa', ' bbbbbbbb ', config)).toBe('bbbbbbbb');
  });
});

describe('generateDraftSuggestions', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(tryAcquireDraftJob).mockResolvedValue(true);
    vi.mocked(saveSegmentDraft).mockResolvedValue(true);
    vi.mocked(markSegmentDraftChecked).mockResolvedValue(true);
    vi.mocked(getUserById).mockResolvedValue(null);
    vi.mocked(finishDraftJob).mockResolvedValue(undefined);
  });

  it('returns BUSY without generating when a live RUNNING run holds the lease (redelivery)', async () => {
    vi.mocked(tryAcquireDraftJob).mockResolvedValue(false);
    vi.mocked(getDraftJob).mockResolvedValue({ status: 'RUNNING' } as never);
    const provider: DraftModelProvider = { generate: vi.fn() };
    const result = await generateDraftSuggestions({ sessionId: 's', startedBy: 'u', provider });
    expect(result.status).toBe('BUSY');
    expect(provider.generate).not.toHaveBeenCalled();
  });
  it('does nothing when the job cannot be acquired', async () => {
    vi.mocked(tryAcquireDraftJob).mockResolvedValue(false);
    vi.mocked(getDraftJob).mockResolvedValue({ status: 'COMPLETED' } as never);
    const provider: DraftModelProvider = { generate: vi.fn() };
    const result = await generateDraftSuggestions({ sessionId: 's', startedBy: 'u', provider });
    expect(result.status).toBe('SKIPPED');
    expect(provider.generate).not.toHaveBeenCalled();
    expect(listDraftTargetSegments).not.toHaveBeenCalled();
  });

  it('saves valid drafts, and sends only segments without a draft on retry', async () => {
    vi.mocked(listDraftTargetSegments).mockResolvedValue([
      seg('a', 'えー、これから会議を始めます', {
        draftVersion: 'v1',
        draftBaseHash: hashOriginalText('えー、これから会議を始めます'),
      }),
      seg('b', 'えーと、議題は予算です'),
    ]);
    const provider: DraftModelProvider = {
      generate: vi.fn().mockResolvedValue('[{"id":"b","text":"議題は予算です"}]'),
    };
    const result = await generateDraftSuggestions({ sessionId: 's', startedBy: 'u', provider });
    expect(result).toMatchObject({ status: 'COMPLETED', generated: 1, skipped: 1, failed: 0 });
    expect(vi.mocked(provider.generate).mock.calls[0]?.[0]).not.toContain('"id":"a"');
    expect(saveSegmentDraft).toHaveBeenCalledTimes(1);
    expect(saveSegmentDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 's',
        sk: 'SEGMENT#b',
        draftText: '議題は予算です',
        draftBaseHash: hashOriginalText('えーと、議題は予算です'),
        draftVersion: 'v1',
      })
    );
  });

  it('does not call Bedrock when every segment already has a draft', async () => {
    vi.mocked(listDraftTargetSegments).mockResolvedValue([
      seg('a', 'text a', { draftVersion: 'v1', draftBaseHash: hashOriginalText('text a') }),
    ]);
    const provider: DraftModelProvider = { generate: vi.fn() };
    const result = await generateDraftSuggestions({ sessionId: 's', startedBy: 'u', provider });
    expect(result.status).toBe('COMPLETED');
    expect(provider.generate).not.toHaveBeenCalled();
  });

  it('treats segments missing from the response as unchanged and counts discards by reason', async () => {
    vi.mocked(listDraftTargetSegments).mockResolvedValue([
      seg('a', 'えーと、議題は予算です'),
      seg('b', '問題ありません'),
      seg('c', 'えー、それでは次の議題に移ります'),
      seg('d', 'うーん、そうですね、ちょっとどうでしょうか'),
    ]);
    const provider: DraftModelProvider = {
      // a: changed, b: omitted (unchanged), c: same text (unchanged), d: empty
      generate: vi.fn().mockResolvedValue(
        JSON.stringify([
          { id: 'a', text: '議題は予算です' },
          { id: 'c', text: 'えー、それでは次の議題に移ります' },
          { id: 'd', text: '' },
        ])
      ),
    };
    const result = await generateDraftSuggestions({ sessionId: 's', startedBy: 'u', provider });
    expect(result).toMatchObject({
      status: 'COMPLETED',
      generated: 1,
      failed: 0,
      discarded: 3,
      discardedByReason: { unchanged: 2, empty: 1, lengthRatio: 0 },
    });
    expect(saveSegmentDraft).toHaveBeenCalledTimes(1);
  });
  it('records segments without a draft as checked, so a retry does not send them again', async () => {
    const unchangedText = '問題ありません';
    vi.mocked(listDraftTargetSegments).mockResolvedValue([
      seg('a', 'えーと、議題は予算です'),
      seg('b', unchangedText),
    ]);
    const provider: DraftModelProvider = {
      generate: vi.fn().mockResolvedValue('[{"id":"a","text":"議題は予算です"}]'),
    };
    await generateDraftSuggestions({ sessionId: 's', startedBy: 'u', provider });
    expect(markSegmentDraftChecked).toHaveBeenCalledTimes(1);
    expect(markSegmentDraftChecked).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 's',
        sk: 'SEGMENT#b',
        draftBaseHash: hashOriginalText(unchangedText),
        draftVersion: 'v1',
      })
    );
    // On the retry, the checked segment is skipped like one with a draft.
    const { targets, skipped } = selectDraftTargets(
      [seg('b', unchangedText, { draftVersion: 'v1', draftBaseHash: hashOriginalText(unchangedText) })],
      'v1'
    );
    expect(targets).toHaveLength(0);
    expect(skipped).toBe(1);
  });
  it('does not record the segments of a failed batch as checked', async () => {
    vi.mocked(listDraftTargetSegments).mockResolvedValue([seg('a', 'テキストです')]);
    const provider: DraftModelProvider = { generate: vi.fn().mockResolvedValue('broken') };
    const result = await generateDraftSuggestions({ sessionId: 's', startedBy: 'u', provider });
    expect(result.failed).toBe(1);
    expect(markSegmentDraftChecked).not.toHaveBeenCalled();
  });
  it('logs the discard breakdown when generation finishes', async () => {
    vi.mocked(listDraftTargetSegments).mockResolvedValue([seg('a', '問題ありません')]);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const provider: DraftModelProvider = { generate: vi.fn().mockResolvedValue('[]') };
    await generateDraftSuggestions({ sessionId: 's', startedBy: 'u', provider });
    const line = log.mock.calls.map((c) => String(c[0])).find((m) => m.includes('draft-generation-finished'));
    log.mockRestore();
    expect(JSON.parse(line ?? '{}')).toMatchObject({
      discarded: 1,
      discardedByReason: { unchanged: 1, empty: 0, lengthRatio: 0 },
    });
  });
  it('retries a batch once on unparsable output, then marks it failed (PARTIAL)', async () => {
    const texts = Array.from({ length: 31 }, (_, i) => seg(`s${i}`, `テキスト${i}番目です`));
    vi.mocked(listDraftTargetSegments).mockResolvedValue(texts);
    const provider: DraftModelProvider = {
      generate: vi
        .fn()
        .mockImplementation(async (prompt: string) =>
          prompt.includes('"id":"s30"') ? 'broken' : JSON.stringify([{ id: 's0', text: '修正後0番目です' }])
        ),
    };
    const result = await generateDraftSuggestions({ sessionId: 's', startedBy: 'u', provider });
    expect(result).toMatchObject({ status: 'PARTIAL', generated: 1, failed: 1 });
    // batch 1 once + batch 2 twice
    expect(provider.generate).toHaveBeenCalledTimes(3);
    expect(finishDraftJob).toHaveBeenCalledWith(expect.objectContaining({ status: 'PARTIAL' }));
  });

  it('ends FAILED when nothing could be generated', async () => {
    vi.mocked(listDraftTargetSegments).mockResolvedValue([seg('a', 'テキストです')]);
    const provider: DraftModelProvider = { generate: vi.fn().mockRejectedValue(new Error('throttled')) };
    const result = await generateDraftSuggestions({ sessionId: 's', startedBy: 'u', provider });
    expect(result.status).toBe('FAILED');
  });

  it('records FAILED and rethrows when listing fails', async () => {
    vi.mocked(listDraftTargetSegments).mockRejectedValue(new Error('ddb down'));
    await expect(
      generateDraftSuggestions({ sessionId: 's', startedBy: 'u', provider: { generate: vi.fn() } })
    ).rejects.toThrow('ddb down');
    expect(finishDraftJob).toHaveBeenCalledWith(expect.objectContaining({ status: 'FAILED' }));
  });

  it('resolves the glossary via the job starter and includes it in the prompt', async () => {
    vi.mocked(listDraftTargetSegments).mockResolvedValue([seg('a', 'クラウドフォーメーションの話')]);
    vi.mocked(getUserById).mockResolvedValue({
      userId: 'u', email: 'u@x', displayName: 'U', role: 'ADMIN', isActive: true, createdAt: '', updatedAt: '',
    });
    vi.mocked(resolveEligibleTeams).mockResolvedValue(['t1']);
    vi.mocked(loadGlossaryTerms).mockResolvedValue([
      { term: 'CloudFormation', updatedAt: '2025-01-01' } as never,
    ]);
    const provider: DraftModelProvider = { generate: vi.fn().mockResolvedValue('[]') };
    await generateDraftSuggestions({ sessionId: 's', startedBy: 'u', provider });
    expect(resolveEligibleTeams).toHaveBeenCalledWith('s', expect.objectContaining({ userId: 'u', role: 'ADMIN' }));
    expect(vi.mocked(provider.generate).mock.calls[0]?.[0]).toContain('CloudFormation');
  });

  it('does not restore a segment removed meanwhile', async () => {
    vi.mocked(listDraftTargetSegments).mockResolvedValue([seg('a', 'テキストです')]);
    vi.mocked(saveSegmentDraft).mockResolvedValue(false);
    const provider: DraftModelProvider = {
      generate: vi.fn().mockResolvedValue('[{"id":"a","text":"修正です"}]'),
    };
    const result = await generateDraftSuggestions({ sessionId: 's', startedBy: 'u', provider });
    expect(result.generated).toBe(0);
  });
});
