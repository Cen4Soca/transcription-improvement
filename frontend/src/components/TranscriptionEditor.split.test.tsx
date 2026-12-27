import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { TranscriptionEditor } from './TranscriptionEditor';
import type { Segment } from '../types/segment';

const segment: Segment = {
  segmentId: 'seg-1',
  sessionId: 'session-1',
  startTime: 0,
  endTime: 5,
  originalText: 'テストテキスト',
  consensusStatus: 'UNDECIDED',
  splitFrom: 'orig',
};

const splitButton = () => screen.queryByRole('button', { name: 'このセグメントを話者ごとに分割' });
const unsplitButton = () =>
  screen.queryByRole('button', { name: '分割を取り消して元のセグメントに戻す' });

function renderEditor(props: Partial<React.ComponentProps<typeof TranscriptionEditor>> = {}) {
  return render(
    <TranscriptionEditor
      segments={[segment]}
      onSplit={vi.fn()}
      onUnsplit={vi.fn()}
      {...props}
    />
  );
}

describe('TranscriptionEditor - split and undo split availability', () => {
  it('offers both actions on an untouched segment', () => {
    renderEditor();
    expect(splitButton()).toBeInTheDocument();
    expect(unsplitButton()).toBeInTheDocument();
  });

  it('offers both actions on a segment confirmed without a text change', () => {
    renderEditor({ correctedSegmentIds: new Set(['seg-1']) });
    expect(splitButton()).toBeInTheDocument();
    expect(unsplitButton()).toBeInTheDocument();
  });

  it('hides both actions on a segment whose text was actually changed', () => {
    renderEditor({
      correctedSegmentIds: new Set(['seg-1']),
      displayCorrections: new Map([['seg-1', { originalText: 'テストテキスト', correctedText: '修正後' }]]),
    });
    expect(splitButton()).not.toBeInTheDocument();
    expect(unsplitButton()).not.toBeInTheDocument();
  });

  it('hides both actions on a confirmed segment', () => {
    renderEditor({ segments: [{ ...segment, consensusStatus: 'CONFIRMED' }] });
    expect(splitButton()).not.toBeInTheDocument();
    expect(unsplitButton()).not.toBeInTheDocument();
  });
});
