import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { SegmentSplitDialog } from './SegmentSplitDialog';
import type { Segment } from '../types/segment';

const segment: Segment = {
  segmentId: 'seg-1',
  sessionId: 's1',
  startTime: 10,
  endTime: 22,
  originalText: 'こんにちは。はいどうも。',
  speakerLabel: 'spk_0',
  consensusStatus: 'UNDECIDED',
};

function setup(overrides: Partial<React.ComponentProps<typeof SegmentSplitDialog>> = {}) {
  const onSubmit = vi.fn().mockResolvedValue(null);
  const onClose = vi.fn();
  const utils = render(
    <SegmentSplitDialog
      segment={segment}
      availableSpeakerLabels={['spk_0', 'spk_1']}
      playbackTime={15}
      onSubmit={onSubmit}
      onClose={onClose}
      {...overrides}
    />
  );
  return { ...utils, onSubmit, onClose };
}

function placeCursor(position: number) {
  const textarea = screen.getByLabelText('分割するテキスト（クリックで分割位置を指定）') as HTMLTextAreaElement;
  textarea.setSelectionRange(position, position);
  fireEvent.click(textarea);
}

describe('SegmentSplitDialog', () => {
  it('has no accessibility violations', async () => {
    const { container } = setup();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('disables the submit button until a valid split position is chosen', () => {
    setup();
    const submit = screen.getByRole('button', { name: '分割する' });
    expect(submit).toBeDisabled();
    placeCursor(0);
    expect(submit).toBeDisabled();
    placeCursor(6);
    expect(submit).toBeEnabled();
  });

  it('submits the split index, the playback time and the default second speaker', async () => {
    const { onSubmit, onClose } = setup();
    placeCursor(6);
    fireEvent.click(screen.getByRole('button', { name: '分割する' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onSubmit).toHaveBeenCalledWith({
      splitIndex: 6,
      splitTime: 15,
      secondSpeakerLabel: 'spk_1',
    });
  });

  it('omits the split time when the playback position is outside the segment', async () => {
    const { onSubmit } = setup({ playbackTime: 99 });
    placeCursor(6);
    fireEvent.click(screen.getByRole('button', { name: '分割する' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0]![0]).not.toHaveProperty('splitTime');
  });

  it('requires a new speaker label when "new" is chosen', async () => {
    const { onSubmit } = setup({ availableSpeakerLabels: ['spk_0'] });
    placeCursor(6);
    const submit = screen.getByRole('button', { name: '分割する' });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText('新しい話者ラベル'), { target: { value: 'ゲスト' } });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0]![0].secondSpeakerLabel).toBe('ゲスト');
  });

  it('shows the error message and stays open when the split fails', async () => {
    const { onClose } = setup({ onSubmit: vi.fn().mockResolvedValue('分割できません') });
    placeCursor(6);
    fireEvent.click(screen.getByRole('button', { name: '分割する' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('分割できません');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('warns that the first part returns to the original speaker when the shown speaker was changed', () => {
    setup({ segment: { ...segment, speakerLabel: 'Alice', originalSpeakerLabel: 'spk_0' } });
    expect(screen.getByText(/前半の話者は元の話者（spk_0）になります/)).toHaveTextContent('Alice');
  });

  it('shows no speaker warning when the shown speaker is the original one', () => {
    setup();
    expect(screen.queryByText(/前半の話者は元の話者/)).not.toBeInTheDocument();
  });
});
