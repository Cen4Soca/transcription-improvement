import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import { FillerCandidatesPanel, type FillerCandidatesPanelProps } from './FillerCandidatesPanel';
import type { Segment } from '../types/segment';

const seg = (n: number, text: string): Segment => ({
  segmentId: `seg-${n}`,
  sessionId: 's1',
  startTime: n * 10,
  endTime: n * 10 + 5,
  originalText: text,
  consensusStatus: 'UNDECIDED',
});

const candidates = [seg(1, 'えーと'), seg(2, 'あのー')];

function renderPanel(overrides: Partial<FillerCandidatesPanelProps> = {}) {
  const props: FillerCandidatesPanelProps = {
    status: 'done',
    candidates,
    checkedIds: new Set(['seg-1', 'seg-2']),
    progress: { resolved: 1, total: 1 },
    onToggle: vi.fn(),
    onSelectAll: vi.fn(),
    onClearAll: vi.fn(),
    onDeleteChecked: vi.fn(),
    onJump: vi.fn(),
    onRerun: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
  return { props, ...render(<FillerCandidatesPanel {...props} />) };
}

describe('FillerCandidatesPanel', () => {
  it('lists the candidates with their time and text, checked as given', () => {
    renderPanel({ checkedIds: new Set(['seg-1']) });

    expect(screen.getByText('えーと')).toBeInTheDocument();
    expect(screen.getByText('あのー')).toBeInTheDocument();
    expect(screen.getByText('00:00:10')).toBeInTheDocument();

    const boxes = screen.getAllByRole('checkbox', { name: 'この候補を削除対象にする' });
    expect(boxes[0]).toBeChecked();
    expect(boxes[1]).not.toBeChecked();
    expect(screen.getByText('1 件を選択中')).toBeInTheDocument();
  });

  it('reports toggles, jumps and the delete / select / close actions', async () => {
    const user = userEvent.setup();
    const { props } = renderPanel({ checkedIds: new Set(['seg-1']) });

    await user.click(screen.getAllByRole('checkbox')[1]);
    expect(props.onToggle).toHaveBeenCalledWith('seg-2');

    await user.click(screen.getAllByRole('button', { name: 'このセグメントの位置へ移動' })[1]);
    expect(props.onJump).toHaveBeenCalledWith('seg-2');

    await user.click(screen.getByRole('button', { name: 'チェックした候補を削除' }));
    expect(props.onDeleteChecked).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'すべて選択' }));
    expect(props.onSelectAll).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'すべて解除' }));
    expect(props.onClearAll).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'フィラー候補を閉じる' }));
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('disables deletion when nothing is checked', () => {
    renderPanel({ checkedIds: new Set() });

    expect(screen.getByRole('button', { name: 'チェックした候補を削除' })).toBeDisabled();
  });

  it('disables the controls while deleting', () => {
    renderPanel({ isDeleting: true });

    expect(screen.getByRole('button', { name: 'チェックした候補を削除' })).toBeDisabled();
    expect(screen.getAllByRole('checkbox')[0]).toBeDisabled();
    expect(screen.getByText('削除中…')).toBeInTheDocument();
  });

  it('shows the progress while running', () => {
    renderPanel({ status: 'running', candidates: [], progress: { resolved: 2, total: 5 } });

    expect(screen.getByText('検出中…（2 / 5）')).toBeInTheDocument();
  });

  it('shows an empty-result message', () => {
    renderPanel({ candidates: [], checkedIds: new Set() });

    expect(screen.getByText('削除候補は見つかりませんでした。')).toBeInTheDocument();
  });

  it('offers to run again when the run was incomplete', async () => {
    const user = userEvent.setup();
    const { props } = renderPanel({ incomplete: true });

    expect(screen.getByText(/一部の区間は判定できませんでした/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'もう一度検出' }));
    expect(props.onRerun).toHaveBeenCalledTimes(1);
  });

  it('shows an error with a retry button', async () => {
    const user = userEvent.setup();
    const { props } = renderPanel({
      status: 'error',
      candidates: [],
      errorMessage: 'フィラーの検出に失敗しました。',
    });

    expect(screen.getByRole('alert')).toHaveTextContent('フィラーの検出に失敗しました。');
    await user.click(screen.getByRole('button', { name: 'もう一度検出' }));
    expect(props.onRerun).toHaveBeenCalledTimes(1);
  });

  it('announces failed deletions', () => {
    renderPanel({ failedCount: 2 });

    expect(screen.getByRole('alert')).toHaveTextContent('2 件の削除に失敗しました');
  });

  it('has no accessibility violations', async () => {
    const { container } = renderPanel({ incomplete: true, failedCount: 1 });

    expect(await axe(container)).toHaveNoViolations();
  });
});
