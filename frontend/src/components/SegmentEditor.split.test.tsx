import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import { SegmentEditor } from './SegmentEditor';
import type { Segment } from '../types/segment';

const createSegment = (overrides?: Partial<Segment>): Segment => ({
  segmentId: 'seg-1',
  sessionId: 'session-1',
  startTime: 10,
  endTime: 20,
  originalText: 'こんにちは。はいどうも。',
  speakerLabel: 'spk_0',
  consensusStatus: 'UNDECIDED',
  ...overrides,
});

describe('SegmentEditor - split and undo split', () => {
  it('shows the split button only when onSplit is given and opens the dialog', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<SegmentEditor segment={createSegment()} />);
    expect(screen.queryByRole('button', { name: 'このセグメントを話者ごとに分割' })).not.toBeInTheDocument();

    rerender(
      <SegmentEditor
        segment={createSegment()}
        availableSpeakerLabels={['spk_0', 'spk_1']}
        onSplit={vi.fn().mockResolvedValue(null)}
        getPlaybackTime={() => 15}
      />
    );
    await user.click(screen.getByRole('button', { name: 'このセグメントを話者ごとに分割' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('shows the undo button only on a segment created by a split', () => {
    const onUnsplit = vi.fn().mockResolvedValue(null);
    const { rerender } = render(<SegmentEditor segment={createSegment()} onUnsplit={onUnsplit} />);
    expect(screen.queryByRole('button', { name: '分割を取り消して元のセグメントに戻す' })).not.toBeInTheDocument();

    rerender(<SegmentEditor segment={createSegment({ splitFrom: 'orig' })} onUnsplit={onUnsplit} />);
    expect(screen.getByRole('button', { name: '分割を取り消して元のセグメントに戻す' })).toBeInTheDocument();
  });

  it('calls onUnsplit with the segment id', async () => {
    const user = userEvent.setup();
    const onUnsplit = vi.fn().mockResolvedValue(null);
    render(<SegmentEditor segment={createSegment({ splitFrom: 'orig' })} onUnsplit={onUnsplit} />);
    await user.click(screen.getByRole('button', { name: '分割を取り消して元のセグメントに戻す' }));
    expect(onUnsplit).toHaveBeenCalledWith('seg-1');
  });

  it('shows the error returned by a failed undo and has no accessibility violations', async () => {
    const user = userEvent.setup();
    const onUnsplit = vi.fn().mockResolvedValue('取り消せません');
    const { container } = render(
      <div role="list">
        <SegmentEditor segment={createSegment({ splitFrom: 'orig' })} onUnsplit={onUnsplit} />
      </div>
    );
    await user.click(screen.getByRole('button', { name: '分割を取り消して元のセグメントに戻す' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('取り消せません'));
    expect(await axe(container)).toHaveNoViolations();
  });
});
