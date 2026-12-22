import { describe, it, expect, vi, afterEach } from 'vitest';
import { buildDeleteCorrectionInput } from './corrections';
import { DELETED_SENTINEL } from './deleted-sentinel';

describe('buildDeleteCorrectionInput', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('builds a DELETE correction carrying the deletion marker as afterText', () => {
    vi.stubGlobal('crypto', { randomUUID: () => 'uuid-1' });

    const input = buildDeleteCorrectionInput({ segmentId: 'seg-1', beforeText: 'えーと' });

    expect(input).toEqual({
      correctionId: 'uuid-1',
      segmentId: 'seg-1',
      correctionType: 'DELETE',
      beforeText: 'えーと',
      afterText: DELETED_SENTINEL,
    });
  });

  it('uses the same marker value as the backend', () => {
    expect(DELETED_SENTINEL).toBe('__DELETED__');
  });
});
