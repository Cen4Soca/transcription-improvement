import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import { TranscriptionEditor } from './TranscriptionEditor';
import type { Segment } from '../types/segment';

function createSegment(overrides: Partial<Segment> = {}): Segment {
  return {
    segmentId: 'seg-1',
    sessionId: 'session-1',
    startTime: 0,
    endTime: 5,
    originalText: 'テストテキスト',
    consensusStatus: 'UNDECIDED',
    ...overrides,
  };
}

describe('TranscriptionEditor', () => {
  describe('rendering segments', () => {
    it('renders all segments', () => {
      const segments = [
        createSegment({ segmentId: 'seg-1', originalText: 'セグメント1' }),
        createSegment({ segmentId: 'seg-2', originalText: 'セグメント2' }),
        createSegment({ segmentId: 'seg-3', originalText: 'セグメント3' }),
      ];

      render(<TranscriptionEditor segments={segments} />);

      expect(screen.getByText('セグメント1')).toBeInTheDocument();
      expect(screen.getByText('セグメント2')).toBeInTheDocument();
      expect(screen.getByText('セグメント3')).toBeInTheDocument();
    });

    it('sorts segments by startTime ascending', () => {
      const segments = [
        createSegment({ segmentId: 'seg-3', startTime: 30, originalText: '三番目' }),
        createSegment({ segmentId: 'seg-1', startTime: 10, originalText: '一番目' }),
        createSegment({ segmentId: 'seg-2', startTime: 20, originalText: '二番目' }),
      ];

      render(<TranscriptionEditor segments={segments} />);

      const rows = screen.getAllByRole('listitem');
      expect(rows[0]).toHaveTextContent('一番目');
      expect(rows[1]).toHaveTextContent('二番目');
      expect(rows[2]).toHaveTextContent('三番目');
    });

    it('renders in a scrollable container', () => {
      const segments = [createSegment()];

      render(<TranscriptionEditor segments={segments} />);

      const list = screen.getByRole('list');
      expect(list.className).toContain('overflow-y-auto');
    });

    it('passes highlightedSegmentId to the correct SegmentRow', () => {
      const segments = [
        createSegment({ segmentId: 'seg-1', originalText: 'テキスト1' }),
        createSegment({ segmentId: 'seg-2', originalText: 'テキスト2' }),
      ];

      render(
        <TranscriptionEditor segments={segments} highlightedSegmentId="seg-2" />
      );

      const rows = screen.getAllByRole('listitem');
      expect(rows[0]).not.toHaveAttribute('aria-current');
      expect(rows[1]).toHaveAttribute('aria-current', 'true');
    });

    it('calls onSegmentClick when a segment is clicked', async () => {
      const user = userEvent.setup();
      const onSegmentClick = vi.fn();
      const segments = [
        createSegment({ segmentId: 'seg-click', originalText: 'クリック対象' }),
      ];

      render(
        <TranscriptionEditor segments={segments} onSegmentClick={onSegmentClick} />
      );

      await user.click(screen.getByRole('listitem'));

      expect(onSegmentClick).toHaveBeenCalledWith('seg-click');
    });
  });

  // force-confirm-consensus-display-fix (Req 2.3): CONFIRMED segments are
  // read-only — editing handlers must not fire, playback click still works.
  describe('CONFIRMED segments are read-only', () => {
    it('does not call onStartEdit when a CONFIRMED segment is clicked', async () => {
      const user = userEvent.setup();
      const onStartEdit = vi.fn();
      const onSegmentClick = vi.fn();
      const segments = [
        createSegment({
          segmentId: 'seg-confirmed',
          originalText: '確定本文',
          consensusStatus: 'CONFIRMED',
          consensusText: '確定本文',
        }),
      ];

      render(
        <TranscriptionEditor
          segments={segments}
          onStartEdit={onStartEdit}
          onSegmentClick={onSegmentClick}
        />
      );

      await user.click(screen.getByRole('listitem'));

      // Read-only: no edit mode. Playback-sync click still fires.
      expect(onStartEdit).not.toHaveBeenCalled();
      expect(onSegmentClick).toHaveBeenCalledWith('seg-confirmed');
    });

    it('calls onStartEdit when a non-CONFIRMED segment is clicked', async () => {
      const user = userEvent.setup();
      const onStartEdit = vi.fn();
      const segments = [
        createSegment({
          segmentId: 'seg-undecided',
          originalText: '編集可能',
          consensusStatus: 'UNDECIDED',
        }),
      ];

      render(<TranscriptionEditor segments={segments} onStartEdit={onStartEdit} />);

      await user.click(screen.getByRole('listitem'));

      expect(onStartEdit).toHaveBeenCalledWith('seg-undecided', '編集可能');
    });
  });

  // reopen-session-confirmed-segments-locked-fix (Req 3.2): in a session that
  // was not reopened, CONFIRMED segments stay read-only while UNDECIDED
  // segments keep every editing handler.
  describe('CONFIRMED vs UNDECIDED handlers (preservation)', () => {
    const segments = [
      createSegment({
        segmentId: 'seg-confirmed',
        startTime: 0,
        originalText: '確定テキスト',
        consensusStatus: 'CONFIRMED',
        consensusText: '確定テキスト',
        speakerLabel: 'spk_0',
      }),
      createSegment({
        segmentId: 'seg-undecided',
        startTime: 10,
        originalText: '未確定テキスト',
        consensusStatus: 'UNDECIDED',
        speakerLabel: 'spk_1',
      }),
    ];
    const displayCorrections = new Map([
      ['seg-confirmed', { originalText: '確定前', correctedText: '確定テキスト' }],
      ['seg-undecided', { originalText: '未確定前', correctedText: '未確定テキスト' }],
    ]);

    it('disables edit, speaker change, suggestion, revert and hover only for CONFIRMED', async () => {
      const user = userEvent.setup();
      const onStartEdit = vi.fn();
      const onSuggestionRequest = vi.fn();
      const onRevert = vi.fn();
      const onSegmentHoverStart = vi.fn();
      const { container } = render(
        <TranscriptionEditor
          segments={segments}
          displayCorrections={displayCorrections}
          availableSpeakerLabels={['spk_0', 'spk_1']}
          onStartEdit={onStartEdit}
          onSuggestionRequest={onSuggestionRequest}
          onRevert={onRevert}
          onSpeakerChange={vi.fn()}
          onSegmentHoverStart={onSegmentHoverStart}
        />
      );
      const [confirmedRow, undecidedRow] = screen.getAllByRole('listitem');

      // CONFIRMED: shows the confirmed text, no action controls
      expect(within(confirmedRow).getByText('確定テキスト')).toBeInTheDocument();
      expect(within(confirmedRow).queryAllByRole('button')).toHaveLength(0);
      await user.click(confirmedRow);
      await user.hover(confirmedRow);
      expect(onStartEdit).not.toHaveBeenCalled();
      expect(onSegmentHoverStart).not.toHaveBeenCalledWith('seg-confirmed', expect.anything());

      // UNDECIDED: action controls and handlers stay enabled
      expect(within(undecidedRow).getAllByRole('button').length).toBeGreaterThanOrEqual(3);
      await user.click(within(undecidedRow).getByRole('button', { name: '修正前に戻す' }));
      expect(onRevert).toHaveBeenCalledWith('seg-undecided');
      await user.click(undecidedRow);
      expect(onStartEdit).toHaveBeenCalledWith('seg-undecided', expect.any(String));
      expect(onSegmentHoverStart).toHaveBeenCalledWith('seg-undecided', expect.any(String));

      expect(await axe(container)).toHaveNoViolations();
    });
  });

  // reopen-session-confirmed-segments-locked-fix (Req 2.2, 2.3, 2.4): after a
  // reopen the segment is UNDECIDED with no consensusText, so every editing
  // handler is wired through exactly like any other unconfirmed segment.
  describe('reopened segments (UNDECIDED, no consensusText)', () => {
    const reopened = createSegment({
      segmentId: 'seg-reopened',
      originalText: '差し戻し後',
      consensusStatus: 'UNDECIDED',
      speakerLabel: 'spk_0',
    });
    const displayCorrections = new Map([
      ['seg-reopened', { originalText: '元の文', correctedText: '差し戻し後' }],
    ]);

    it('forwards edit start, speaker change, suggestion, revert and hover', async () => {
      const user = userEvent.setup();
      const onStartEdit = vi.fn();
      const onSuggestionRequest = vi.fn();
      const onRevert = vi.fn();
      const onSpeakerChange = vi.fn();
      const onSegmentHoverStart = vi.fn();
      const { container } = render(
        <TranscriptionEditor
          segments={[reopened]}
          displayCorrections={displayCorrections}
          availableSpeakerLabels={['spk_0', 'spk_1']}
          onStartEdit={onStartEdit}
          onSuggestionRequest={onSuggestionRequest}
          onRevert={onRevert}
          onSpeakerChange={onSpeakerChange}
          onSegmentHoverStart={onSegmentHoverStart}
        />
      );
      const row = screen.getByRole('listitem');

      await user.hover(row);
      expect(onSegmentHoverStart).toHaveBeenCalledWith('seg-reopened', '差し戻し後');

      await user.click(within(row).getByRole('button', { name: '修正前に戻す' }));
      expect(onRevert).toHaveBeenCalledWith('seg-reopened');

      await user.click(within(row).getByRole('button', { name: '修正候補を表示' }));
      expect(onSuggestionRequest).toHaveBeenCalledWith('seg-reopened', '差し戻し後');

      await user.click(row);
      expect(onStartEdit).toHaveBeenCalledWith('seg-reopened', '差し戻し後');

      // The speaker label is an editable control (not a plain label)
      expect(
        within(row).getByRole('button', { name: '話者ラベル spk_0' })
      ).toBeInTheDocument();
      expect(onSpeakerChange).not.toHaveBeenCalled();

      expect(await axe(container)).toHaveNoViolations();
    });

    it('forwards confirm and cancel while editing', async () => {
      const user = userEvent.setup();
      const onConfirmEdit = vi.fn();
      const onCancelEdit = vi.fn();
      const onUpdateText = vi.fn();
      const { container } = render(
        <TranscriptionEditor
          segments={[reopened]}
          editTexts={new Map([['seg-reopened', '編集中の文']])}
          onStartEdit={vi.fn()}
          onUpdateText={onUpdateText}
          onConfirmEdit={onConfirmEdit}
          onCancelEdit={onCancelEdit}
        />
      );

      await user.type(screen.getByRole('textbox', { name: '編集テキスト' }), 'x');
      expect(onUpdateText).toHaveBeenCalledWith('seg-reopened', expect.any(String));

      await user.click(screen.getByRole('button', { name: '編集を確定' }));
      expect(onConfirmEdit).toHaveBeenCalledWith('seg-reopened', '編集中の文');

      await user.click(screen.getByRole('button', { name: '編集をキャンセル' }));
      expect(onCancelEdit).toHaveBeenCalledWith('seg-reopened');

      expect(await axe(container)).toHaveNoViolations();
    });
  });

  describe('empty state', () => {
    it('displays empty message when segments array is empty', () => {
      render(<TranscriptionEditor segments={[]} />);

      expect(screen.getByText('文字起こし結果がありません')).toBeInTheDocument();
    });

    it('does not render segment list when empty', () => {
      render(<TranscriptionEditor segments={[]} />);

      expect(screen.queryByRole('list')).not.toBeInTheDocument();
    });
  });

  describe('error state', () => {
    it('displays error message with reason', () => {
      const error = { message: 'ネットワーク接続に失敗しました' };

      render(<TranscriptionEditor segments={[]} error={error} />);

      expect(screen.getByText('データの取得に失敗しました')).toBeInTheDocument();
      expect(screen.getByText('ネットワーク接続に失敗しました')).toBeInTheDocument();
    });

    it('has alert role for accessibility', () => {
      const error = { message: 'サーバーエラー' };

      render(<TranscriptionEditor segments={[]} error={error} />);

      expect(screen.getByRole('alert')).toBeInTheDocument();
    });

    it('shows error state instead of segments when error is present', () => {
      const segments = [createSegment({ originalText: '表示されないテキスト' })];
      const error = { message: 'エラーが発生しました' };

      render(<TranscriptionEditor segments={segments} error={error} />);

      expect(screen.queryByText('表示されないテキスト')).not.toBeInTheDocument();
      expect(screen.getByText('エラーが発生しました')).toBeInTheDocument();
    });
  });

  describe('loading state', () => {
    it('displays loading indicator when isLoading is true', () => {
      render(<TranscriptionEditor segments={[]} isLoading />);

      expect(screen.getByRole('status')).toBeInTheDocument();
      expect(screen.getByText('読み込み中...')).toBeInTheDocument();
    });

    it('does not render segments while loading', () => {
      const segments = [createSegment({ originalText: '非表示テキスト' })];

      render(<TranscriptionEditor segments={segments} isLoading />);

      expect(screen.queryByText('非表示テキスト')).not.toBeInTheDocument();
    });

    it('has proper aria-label for loading state', () => {
      render(<TranscriptionEditor segments={[]} isLoading />);

      expect(screen.getByLabelText('読み込み中')).toBeInTheDocument();
    });
  });

  describe('inline suggestion popup (Req 8.x)', () => {
    function createSuggestionProp(
      overrides: Partial<{
        isVisible: boolean;
        segmentId: string | null;
        suggestions: Array<{ text: string; source: string }>;
        isLoading: boolean;
        hasError: boolean;
        onSelect: (text: string) => void;
        onClose: () => void;
        onEditMode: () => void;
      }> = {}
    ) {
      return {
        isVisible: true,
        segmentId: 'seg-2',
        suggestions: [{ text: '修正候補A', source: '履歴' }],
        isLoading: false,
        hasError: false,
        onSelect: vi.fn(),
        onClose: vi.fn(),
        onEditMode: vi.fn(),
        ...overrides,
      };
    }

    it('renders the suggestion popup directly under the target segment', () => {
      const segments = [
        createSegment({ segmentId: 'seg-1', startTime: 10, originalText: '一番目' }),
        createSegment({ segmentId: 'seg-2', startTime: 20, originalText: '二番目' }),
        createSegment({ segmentId: 'seg-3', startTime: 30, originalText: '三番目' }),
      ];

      render(
        <TranscriptionEditor
          segments={segments}
          suggestion={createSuggestionProp({ segmentId: 'seg-2' })}
        />
      );

      const dialog = screen.getByRole('dialog', { name: '修正候補' });
      expect(dialog).toBeInTheDocument();

      // list の子要素を辿り、対象セグメント(seg-2)の直後に dialog が来ることを確認
      const list = screen.getByRole('list');
      const children = Array.from(list.children);
      const targetIndex = children.findIndex(
        (el) => el.getAttribute('data-segment-id') === 'seg-2'
      );
      expect(targetIndex).toBeGreaterThanOrEqual(0);
      const next = children[targetIndex + 1];
      // popup は listitem ラッパー内に置かれる (aria-required-children 対策)
      expect(next).toBe(dialog.parentElement);
      expect(next).toHaveAttribute('role', 'listitem');
    });

    it('has no axe violations while the suggestion popup is open', async () => {
      const segments = [
        createSegment({ segmentId: 'seg-1', startTime: 10, originalText: '一番目' }),
        createSegment({ segmentId: 'seg-2', startTime: 20, originalText: '二番目' }),
      ];

      const { container } = render(
        <TranscriptionEditor
          segments={segments}
          suggestion={createSuggestionProp({ segmentId: 'seg-1' })}
        />
      );

      expect(screen.getByRole('dialog', { name: '修正候補' })).toBeInTheDocument();
      expect(await axe(container)).toHaveNoViolations();
    });

    it('does not render the popup when isVisible is false', () => {
      const segments = [createSegment({ segmentId: 'seg-1' })];

      render(
        <TranscriptionEditor
          segments={segments}
          suggestion={createSuggestionProp({ isVisible: false, segmentId: 'seg-1' })}
        />
      );

      expect(screen.queryByRole('dialog', { name: '修正候補' })).not.toBeInTheDocument();
    });

    it('does not render the popup when no suggestion prop is provided', () => {
      const segments = [createSegment({ segmentId: 'seg-1' })];

      render(<TranscriptionEditor segments={segments} />);

      expect(screen.queryByRole('dialog', { name: '修正候補' })).not.toBeInTheDocument();
    });

    it('renders the popup only under the matching segment, not others', () => {
      const segments = [
        createSegment({ segmentId: 'seg-1', startTime: 10, originalText: '一番目' }),
        createSegment({ segmentId: 'seg-2', startTime: 20, originalText: '二番目' }),
      ];

      render(
        <TranscriptionEditor
          segments={segments}
          suggestion={createSuggestionProp({ segmentId: 'seg-2' })}
        />
      );

      // dialog は1つだけ
      expect(screen.getAllByRole('dialog', { name: '修正候補' })).toHaveLength(1);
    });
  });
});

describe('Feature: speaker-dropdown-master-labels-fix, Property 1: Bug Condition', () => {
  /**
   * **Validates: Requirements 1.1, 1.2, 1.3**
   * A master label not assigned to any segment must appear in the speaker dropdown.
   * Expected to FAIL on unfixed code (TranscriptionEditor ignores master labels).
   */
  it('shows an unassigned master speaker label in the speaker dropdown', async () => {
    const user = userEvent.setup();
    const segments = [createSegment({ segmentId: 'seg-1', speakerLabel: 'A' })];
    // masterSpeakerLabels prop does not exist yet; cast keeps the test compiling.
    const props = {
      segments,
      masterSpeakerLabels: ['A', 'B'],
      onSpeakerChange: vi.fn(),
    } as unknown as React.ComponentProps<typeof TranscriptionEditor>;

    render(<TranscriptionEditor {...props} />);

    await user.click(screen.getByRole('button', { name: '話者ラベル A' }));
    await user.click(screen.getByRole('button', { name: /話者ラベル: A。クリックして変更/ }));

    const listbox = screen.getByRole('listbox', { name: '話者ラベル選択' });
    expect(within(listbox).getByRole('option', { name: 'A' })).toBeInTheDocument();
    expect(within(listbox).getByRole('option', { name: 'B' })).toBeInTheDocument();
  });
});

describe('Feature: speaker-dropdown-master-labels-fix, Property 2: Preservation', () => {
  /**
   * **Validates: Requirements 3.1**
   * Without a master prop, the dropdown lists only segment-derived labels in first-appearance order.
   */
  it('lists only segment-derived labels when no master is given', async () => {
    const user = userEvent.setup();
    const segments = [
      createSegment({ segmentId: 'seg-1', speakerLabel: 'A' }),
      createSegment({ segmentId: 'seg-2', speakerLabel: 'B' }),
      createSegment({ segmentId: 'seg-3', speakerLabel: 'A' }),
    ];
    render(<TranscriptionEditor segments={segments} onSpeakerChange={vi.fn()} />);

    await user.click(screen.getAllByRole('button', { name: '話者ラベル A' })[0]);
    await user.click(screen.getByRole('button', { name: /話者ラベル: A。クリックして変更/ }));

    const listbox = screen.getByRole('listbox', { name: '話者ラベル選択' });
    const options = within(listbox).getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual(['A', 'B']);
  });

  /**
   * **Validates: Requirements 3.2**
   * A segment without speakerLabel shows no speaker edit UI.
   */
  it('shows no speaker edit UI for a segment without speakerLabel', () => {
    const segments = [createSegment({ segmentId: 'seg-1' })];
    render(<TranscriptionEditor segments={segments} onSpeakerChange={vi.fn()} />);

    expect(screen.queryByRole('button', { name: /話者ラベル/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  /**
   * **Validates: Requirements 3.3**
   * Reselecting the current label does not call onSpeakerChange.
   */
  it('does not call onSpeakerChange when the same label is reselected', async () => {
    const user = userEvent.setup();
    const onSpeakerChange = vi.fn();
    const segments = [
      createSegment({ segmentId: 'seg-1', speakerLabel: 'A' }),
      createSegment({ segmentId: 'seg-2', speakerLabel: 'B' }),
    ];
    render(<TranscriptionEditor segments={segments} onSpeakerChange={onSpeakerChange} />);

    await user.click(screen.getByRole('button', { name: '話者ラベル A' }));
    await user.click(screen.getByRole('button', { name: /話者ラベル: A。クリックして変更/ }));
    const listbox = screen.getByRole('listbox', { name: '話者ラベル選択' });
    await user.click(within(listbox).getByRole('option', { name: 'A' }));

    expect(onSpeakerChange).not.toHaveBeenCalled();
  });
});

describe('Feature: speaker-dropdown-master-labels-fix, Task 4.1: selection and accessibility', () => {
  /**
   * **Validates: Requirements 2.3**
   * Selecting a master-only label calls onSpeakerChange(segmentId, current, selected).
   */
  it('calls onSpeakerChange when a master-only label is selected', async () => {
    const user = userEvent.setup();
    const onSpeakerChange = vi.fn();
    const segments = [createSegment({ segmentId: 'seg-1', speakerLabel: 'A' })];
    render(
      <TranscriptionEditor
        segments={segments}
        masterSpeakerLabels={['A', 'B']}
        onSpeakerChange={onSpeakerChange}
      />,
    );
    await user.click(screen.getByRole('button', { name: '話者ラベル A' }));
    await user.click(screen.getByRole('button', { name: /話者ラベル: A。クリックして変更/ }));
    const listbox = screen.getByRole('listbox', { name: '話者ラベル選択' });
    await user.click(within(listbox).getByRole('option', { name: 'B' }));
    expect(onSpeakerChange).toHaveBeenCalledTimes(1);
    expect(onSpeakerChange).toHaveBeenCalledWith('seg-1', 'A', 'B');
  });

  it('has no accessibility violations with the speaker dropdown open', async () => {
    const user = userEvent.setup();
    const segments = [createSegment({ segmentId: 'seg-1', speakerLabel: 'A' })];
    const { container } = render(
      <TranscriptionEditor
        segments={segments}
        masterSpeakerLabels={['A', 'B']}
        onSpeakerChange={vi.fn()}
      />,
    );
    await user.click(screen.getByRole('button', { name: '話者ラベル A' }));
    await user.click(screen.getByRole('button', { name: /話者ラベル: A。クリックして変更/ }));
    expect(screen.getByRole('listbox', { name: '話者ラベル選択' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });
});
