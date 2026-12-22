import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import { SegmentBulkActionBar } from './SegmentBulkActionBar';

const baseProps = {
  selectedCount: 3,
  selectableCount: 10,
  onDeleteSelected: vi.fn(),
  onSelectAll: vi.fn(),
  onClear: vi.fn(),
};

describe('SegmentBulkActionBar', () => {
  it('renders nothing when nothing is selected', () => {
    const { container } = render(<SegmentBulkActionBar {...baseProps} selectedCount={0} />);

    expect(container).toBeEmptyDOMElement();
  });

  it('shows the selection size and calls the actions', async () => {
    const user = userEvent.setup();
    const onDeleteSelected = vi.fn();
    const onSelectAll = vi.fn();
    const onClear = vi.fn();
    render(
      <SegmentBulkActionBar
        {...baseProps}
        onDeleteSelected={onDeleteSelected}
        onSelectAll={onSelectAll}
        onClear={onClear}
      />
    );

    expect(screen.getByText('3 件選択中')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '選択したセグメントを削除' }));
    await user.click(screen.getByRole('button', { name: 'すべて選択（10 件）' }));
    await user.click(screen.getByRole('button', { name: '選択を解除' }));

    expect(onDeleteSelected).toHaveBeenCalledTimes(1);
    expect(onSelectAll).toHaveBeenCalledTimes(1);
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it('hides "select all" when everything is already selected', () => {
    render(<SegmentBulkActionBar {...baseProps} selectedCount={10} />);

    expect(screen.queryByRole('button', { name: /すべて選択/ })).not.toBeInTheDocument();
  });

  it('disables the actions while deleting', () => {
    render(<SegmentBulkActionBar {...baseProps} isDeleting />);

    expect(screen.getByRole('button', { name: '選択したセグメントを削除' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '選択を解除' })).toBeDisabled();
    expect(screen.getByText('削除中…')).toBeInTheDocument();
  });

  it('announces how many deletions failed', () => {
    render(<SegmentBulkActionBar {...baseProps} failedCount={2} />);

    expect(screen.getByRole('alert')).toHaveTextContent('2 件の削除に失敗しました');
  });

  it('has no accessibility violations', async () => {
    const { container } = render(<SegmentBulkActionBar {...baseProps} failedCount={1} />);

    expect(await axe(container)).toHaveNoViolations();
  });
});
