import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AuthUser } from '../utils/auth-middleware.js';

vi.mock('../repositories/session-repository.js', () => ({ getSessionById: vi.fn() }));
vi.mock('../repositories/segment-repository.js', () => ({
  getSegmentRecord: vi.fn(),
  splitSegmentRecord: vi.fn(),
  unsplitSegmentRecord: vi.fn(),
}));
vi.mock('../repositories/correction-repository.js', () => ({
  getCorrectionsForSegment: vi.fn(),
}));
vi.mock('./access-control-service.js', () => ({ checkSessionAccess: vi.fn() }));

import { splitSegment, unsplitSegment } from './segment-split-service.js';
import { getSessionById } from '../repositories/session-repository.js';
import {
  getSegmentRecord,
  splitSegmentRecord,
  unsplitSegmentRecord,
} from '../repositories/segment-repository.js';
import { getCorrectionsForSegment } from '../repositories/correction-repository.js';
import { checkSessionAccess } from './access-control-service.js';

/** A correction that changes the text, and one that leaves it as it is. */
const changing = [{ userId: 'u2', correctionType: 'TEXT', afterText: 'changed', createdAt: '2025-01-01T00:00:00Z' }];
const unchanged = (text: string) => [
  { userId: 'u2', correctionType: 'TEXT', afterText: text, createdAt: '2025-01-01T00:00:00Z' },
];

const reviewer: AuthUser = {
  userId: 'u1',
  email: 'r@example.com',
  displayName: 'Reviewer',
  role: 'REVIEWER',
};
const segment = {
  pk: 'SESSION#s1',
  sk: 'SEGMENT#00010.000#seg-1',
  segmentId: 'seg-1',
  originalText: 'こんにちは。はいどうも。',
  consensusStatus: 'UNDECIDED' as const,
  deleted: false,
  startTime: 10,
  endTime: 22,
  speakerLabel: 'spk_0',
};

describe('splitSegment', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getSessionById).mockResolvedValue({ sessionId: 's1', name: 'S', status: 'IN_PROGRESS' } as never);
    vi.mocked(getSegmentRecord).mockResolvedValue(segment);
    vi.mocked(getCorrectionsForSegment).mockResolvedValue([]);
    vi.mocked(splitSegmentRecord).mockResolvedValue(true);
  });

  it('splits at the playback time and keeps the first speaker', async () => {
    const result = await splitSegment(reviewer, 's1', 'seg-1', {
      splitIndex: 6,
      splitTime: 15.25,
      secondSpeakerLabel: 'spk_1',
    });
    const [first, second] = result.segments;
    expect(first).toMatchObject({ startTime: 10, endTime: 15.25, originalText: 'こんにちは。', speakerLabel: 'spk_0' });
    expect(second).toMatchObject({ startTime: 15.25, endTime: 22, originalText: 'はいどうも。', speakerLabel: 'spk_1' });
    expect(checkSessionAccess).toHaveBeenCalledWith(reviewer, 's1');
  });

  it('estimates the time from the text position when the playback time is outside the segment', async () => {
    const result = await splitSegment(reviewer, 's1', 'seg-1', {
      splitIndex: 6,
      splitTime: 99,
      secondSpeakerLabel: 'spk_1',
    });
    expect(result.segments[0]!.endTime).toBe(16); // 10 + 12 * 6/12
  });

  it.each([0, 12, -1, 3.5])('rejects split index %s', async (splitIndex) => {
    await expect(
      splitSegment(reviewer, 's1', 'seg-1', { splitIndex, secondSpeakerLabel: 'spk_1' })
    ).rejects.toMatchObject({ errorCode: 'SEGMENT_SPLIT_POSITION_INVALID' });
  });

  it('requires a second speaker label', async () => {
    await expect(
      splitSegment(reviewer, 's1', 'seg-1', { splitIndex: 6, secondSpeakerLabel: '  ' })
    ).rejects.toMatchObject({ errorCode: 'SEGMENT_SPLIT_SPEAKER_REQUIRED' });
  });

  it('rejects a segment with corrections', async () => {
    vi.mocked(getCorrectionsForSegment).mockResolvedValue(changing as never);
    await expect(
      splitSegment(reviewer, 's1', 'seg-1', { splitIndex: 6, secondSpeakerLabel: 'spk_1' })
    ).rejects.toMatchObject({ errorCode: 'SEGMENT_SPLIT_HAS_CORRECTIONS' });
    expect(splitSegmentRecord).not.toHaveBeenCalled();
  });

  it('rejects a confirmed segment', async () => {
    vi.mocked(getSegmentRecord).mockResolvedValue({ ...segment, consensusStatus: 'CONFIRMED' });
    await expect(
      splitSegment(reviewer, 's1', 'seg-1', { splitIndex: 6, secondSpeakerLabel: 'spk_1' })
    ).rejects.toMatchObject({ errorCode: 'SEGMENT_SPLIT_NOT_ALLOWED' });
  });

  it('rejects a completed session', async () => {
    vi.mocked(getSessionById).mockResolvedValue({ sessionId: 's1', name: 'S', status: 'COMPLETED' } as never);
    await expect(
      splitSegment(reviewer, 's1', 'seg-1', { splitIndex: 6, secondSpeakerLabel: 'spk_1' })
    ).rejects.toMatchObject({ errorCode: 'SESSION_NOT_EDITABLE' });
  });

  it('reports a lost race as not allowed', async () => {
    vi.mocked(splitSegmentRecord).mockResolvedValue(false);
    await expect(
      splitSegment(reviewer, 's1', 'seg-1', { splitIndex: 6, secondSpeakerLabel: 'spk_1' })
    ).rejects.toMatchObject({ errorCode: 'SEGMENT_SPLIT_NOT_ALLOWED' });
  });

  it('returns 404 when the segment does not exist', async () => {
    vi.mocked(getSegmentRecord).mockResolvedValue(null);
    await expect(
      splitSegment(reviewer, 's1', 'seg-x', { splitIndex: 6, secondSpeakerLabel: 'spk_1' })
    ).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('splitSegment - corrections that do not change the text', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getSessionById).mockResolvedValue({ sessionId: 's1', name: 'S', status: 'IN_PROGRESS' } as never);
    vi.mocked(getSegmentRecord).mockResolvedValue(segment);
    vi.mocked(splitSegmentRecord).mockResolvedValue(true);
  });

  it('splits a segment that was confirmed without a change', async () => {
    vi.mocked(getCorrectionsForSegment).mockResolvedValue(unchanged(segment.originalText) as never);
    await expect(
      splitSegment(reviewer, 's1', 'seg-1', { splitIndex: 6, secondSpeakerLabel: 'spk_1' })
    ).resolves.toBeDefined();
    expect(unsplitSegmentRecord).not.toHaveBeenCalled();
  });

  it('splits a segment that was edited and then reverted to the original text', async () => {
    vi.mocked(getCorrectionsForSegment).mockResolvedValue([
      { userId: 'u2', correctionType: 'TEXT', afterText: 'changed', createdAt: '2025-01-01T00:00:00Z' },
      { userId: 'u2', correctionType: 'TEXT', afterText: segment.originalText, createdAt: '2025-01-01T00:01:00Z' },
    ] as never);
    await expect(
      splitSegment(reviewer, 's1', 'seg-1', { splitIndex: 6, secondSpeakerLabel: 'spk_1' })
    ).resolves.toBeDefined();
  });

  it('splits a segment whose speaker was changed', async () => {
    vi.mocked(getCorrectionsForSegment).mockResolvedValue([
      { userId: 'u2', correctionType: 'SPEAKER', afterText: segment.originalText, afterSpeaker: 'spk_9', createdAt: '2025-01-01T00:00:00Z' },
    ] as never);
    const result = await splitSegment(reviewer, 's1', 'seg-1', { splitIndex: 6, secondSpeakerLabel: 'spk_1' });
    // The first part keeps the shared (original) speaker, not the reviewer's personal change.
    expect(result.segments[0]!.speakerLabel).toBe('spk_0');
  });

  it('still rejects a deletion vote', async () => {
    vi.mocked(getCorrectionsForSegment).mockResolvedValue([
      { userId: 'u2', correctionType: 'DELETE', afterText: segment.originalText, createdAt: '2025-01-01T00:00:00Z' },
    ] as never);
    await expect(
      splitSegment(reviewer, 's1', 'seg-1', { splitIndex: 6, secondSpeakerLabel: 'spk_1' })
    ).rejects.toMatchObject({ errorCode: 'SEGMENT_SPLIT_HAS_CORRECTIONS' });
  });
});

describe('splitSegment - rollback on a late correction', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getSessionById).mockResolvedValue({ sessionId: 's1', name: 'S', status: 'IN_PROGRESS' } as never);
    vi.mocked(splitSegmentRecord).mockResolvedValue(true);
    vi.mocked(unsplitSegmentRecord).mockResolvedValue(true);
  });

  it('undoes the split when a correction shows up after the split committed', async () => {
    vi.mocked(getSegmentRecord)
      .mockResolvedValueOnce(segment) // the segment being split
      .mockResolvedValue({ ...segment, segmentId: 'half' } as never); // the halves
    vi.mocked(getCorrectionsForSegment)
      .mockResolvedValueOnce([]) // before the split
      .mockResolvedValueOnce(changing as never); // after the split
    await expect(
      splitSegment(reviewer, 's1', 'seg-1', { splitIndex: 6, secondSpeakerLabel: 'spk_1' })
    ).rejects.toMatchObject({ errorCode: 'SEGMENT_SPLIT_HAS_CORRECTIONS' });
    expect(unsplitSegmentRecord).toHaveBeenCalledTimes(1);
  });
});

describe('unsplitSegment', () => {
  const original = {
    ...segment,
    segmentId: 'orig',
    deleted: true,
    consensusStatus: 'CONFIRMED' as const,
    splitInto: ['h1', 'h2'] as [string, string],
  };
  const halfOf = (id: string) => ({
    ...segment,
    segmentId: id,
    sk: `SEGMENT#x#${id}`,
    splitFrom: 'orig',
  });
  const byId: Record<string, unknown> = { orig: original, h1: halfOf('h1'), h2: halfOf('h2') };

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getSessionById).mockResolvedValue({ sessionId: 's1', name: 'S', status: 'IN_PROGRESS' } as never);
    vi.mocked(getSegmentRecord).mockImplementation(async (_s, id) => (byId[id] ?? null) as never);
    vi.mocked(getCorrectionsForSegment).mockResolvedValue([]);
    vi.mocked(unsplitSegmentRecord).mockResolvedValue(true);
  });

  it('restores the original from either half', async () => {
    for (const half of ['h1', 'h2']) {
      const result = await unsplitSegment(reviewer, 's1', half);
      expect(result.removedSegmentIds).toEqual(['h1', 'h2']);
      expect(result.segment).toMatchObject({ segmentId: 'orig', originalText: segment.originalText });
    }
  });

  it('undoes a split whose halves were confirmed without a change', async () => {
    vi.mocked(getCorrectionsForSegment).mockImplementation(
      async () => unchanged(segment.originalText) as never
    );
    await expect(unsplitSegment(reviewer, 's1', 'h1')).resolves.toBeDefined();
    expect(unsplitSegmentRecord).toHaveBeenCalledTimes(1);
  });

  it('rejects a segment that is not a half of a split', async () => {
    byId['plain'] = { ...segment, segmentId: 'plain' };
    await expect(unsplitSegment(reviewer, 's1', 'plain')).rejects.toMatchObject({
      errorCode: 'SEGMENT_NOT_SPLIT',
    });
  });

  it('rejects when a half has corrections', async () => {
    vi.mocked(getCorrectionsForSegment).mockImplementation(async (id) => (id === 'h2' ? (changing as never) : []));
    await expect(unsplitSegment(reviewer, 's1', 'h1')).rejects.toMatchObject({
      errorCode: 'SEGMENT_UNSPLIT_NOT_ALLOWED',
    });
    expect(unsplitSegmentRecord).not.toHaveBeenCalled();
  });

  it('rejects when a half is confirmed, deleted or split again', async () => {
    for (const change of [{ consensusStatus: 'CONFIRMED' }, { deleted: true }, { splitInto: ['x', 'y'] }]) {
      byId['h2'] = { ...halfOf('h2'), ...change };
      await expect(unsplitSegment(reviewer, 's1', 'h1')).rejects.toMatchObject({
        errorCode: 'SEGMENT_UNSPLIT_NOT_ALLOWED',
      });
    }
    byId['h2'] = halfOf('h2');
  });

  it('rejects a lost race and a completed session', async () => {
    vi.mocked(unsplitSegmentRecord).mockResolvedValue(false);
    await expect(unsplitSegment(reviewer, 's1', 'h1')).rejects.toMatchObject({
      errorCode: 'SEGMENT_UNSPLIT_NOT_ALLOWED',
    });
    vi.mocked(getSessionById).mockResolvedValue({ sessionId: 's1', name: 'S', status: 'COMPLETED' } as never);
    await expect(unsplitSegment(reviewer, 's1', 'h1')).rejects.toMatchObject({
      errorCode: 'SESSION_NOT_EDITABLE',
    });
  });
});

describe('splitting a segment that came from a split', () => {
  // orig -> [h1, h2]; h1 -> [h1a, h1b]
  const live = (id: string, extra: Record<string, unknown> = {}) => ({
    ...segment,
    segmentId: id,
    sk: `SEGMENT#x#${id}`,
    ...extra,
  });
  let store: Record<string, ReturnType<typeof live>>;

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getSessionById).mockResolvedValue({ sessionId: 's1', name: 'S', status: 'IN_PROGRESS' } as never);
    vi.mocked(getSegmentRecord).mockImplementation(async (_s, id) => (store[id] ?? null) as never);
    vi.mocked(getCorrectionsForSegment).mockResolvedValue([]);
    vi.mocked(splitSegmentRecord).mockResolvedValue(true);
    vi.mocked(unsplitSegmentRecord).mockResolvedValue(true);
    store = {
      orig: live('orig', { deleted: true, consensusStatus: 'CONFIRMED', splitInto: ['h1', 'h2'] }),
      h1: live('h1', { splitFrom: 'orig' }),
      h2: live('h2', { splitFrom: 'orig' }),
    };
  });

  it('allows a half to be split again and passes that half as the segment being replaced', async () => {
    await splitSegment(reviewer, 's1', 'h1', { splitIndex: 6, secondSpeakerLabel: 'spk_1' });
    const call = vi.mocked(splitSegmentRecord).mock.calls[0]![0];
    expect(call.original.segmentId).toBe('h1');
    expect(call.original.splitFrom).toBe('orig');
  });

  it('blocks undoing the outer split while one half is split again', async () => {
    store['h1'] = live('h1', { splitFrom: 'orig', deleted: true, consensusStatus: 'CONFIRMED', splitInto: ['h1a', 'h1b'] });
    store['h1a'] = live('h1a', { splitFrom: 'h1' });
    store['h1b'] = live('h1b', { splitFrom: 'h1' });
    await expect(unsplitSegment(reviewer, 's1', 'h2')).rejects.toMatchObject({
      errorCode: 'SEGMENT_UNSPLIT_NOT_ALLOWED',
    });
    expect(unsplitSegmentRecord).not.toHaveBeenCalled();
  });

  it('undoes the inner split first and then the outer split', async () => {
    store['h1'] = live('h1', { splitFrom: 'orig', deleted: true, consensusStatus: 'CONFIRMED', splitInto: ['h1a', 'h1b'] });
    store['h1a'] = live('h1a', { splitFrom: 'h1' });
    store['h1b'] = live('h1b', { splitFrom: 'h1' });

    const inner = await unsplitSegment(reviewer, 's1', 'h1a');
    expect(inner.segment.segmentId).toBe('h1');
    expect(inner.removedSegmentIds).toEqual(['h1a', 'h1b']);

    // Apply what the repository does for the inner undo: h1 is live again, its halves are gone.
    store['h1'] = live('h1', { splitFrom: 'orig' });
    delete store['h1a'];
    delete store['h1b'];

    const outer = await unsplitSegment(reviewer, 's1', 'h2');
    expect(outer.segment.segmentId).toBe('orig');
    expect(outer.removedSegmentIds).toEqual(['h1', 'h2']);
  });
});
