import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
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
    originalText: 'これを見てください',
    consensusStatus: 'UNDECIDED',
    ...overrides,
  };
}

const badges = () => screen.queryAllByTestId('demonstrative-badge');

describe('TranscriptionEditor - 指示語バッジ（demonstrative-resolution R6.2）', () => {
  it('有効なとき、指示語を含むセグメントにだけバッジを表示する', () => {
    const segments = [
      createSegment({ segmentId: 'seg-1', startTime: 0, originalText: 'これを見てください' }),
      createSegment({ segmentId: 'seg-2', startTime: 10, originalText: '売上について話します' }),
      createSegment({ segmentId: 'seg-3', startTime: 20, originalText: 'これから始めます' }),
    ];
    render(
      <TranscriptionEditor segments={segments} onSuggestionRequest={vi.fn()} demonstrativeBadgeEnabled />
    );
    expect(badges()).toHaveLength(1);
    expect(screen.getByTestId('demonstrative-badge')).toHaveAccessibleName(/指示語/);
  });

  it('無効なとき（画面内テキストが未抽出など）は、表示しない', () => {
    render(<TranscriptionEditor segments={[createSegment()]} onSuggestionRequest={vi.fn()} />);
    expect(badges()).toHaveLength(0);
  });

  it('修正候補が使えないとき（onSuggestionRequest なし）は、表示しない', () => {
    render(<TranscriptionEditor segments={[createSegment()]} demonstrativeBadgeEnabled />);
    expect(badges()).toHaveLength(0);
  });

  it('確定済みのセグメントには表示しない', () => {
    render(
      <TranscriptionEditor
        segments={[createSegment({ consensusStatus: 'CONFIRMED', consensusText: 'これを見てください' })]}
        onSuggestionRequest={vi.fn()}
        demonstrativeBadgeEnabled
      />
    );
    expect(badges()).toHaveLength(0);
  });

  it('補完済み（指示語に括弧が続く）のセグメントには表示しない', () => {
    render(
      <TranscriptionEditor
        segments={[createSegment({ originalText: 'これ（売上予測モデル）を見てください' })]}
        onSuggestionRequest={vi.fn()}
        demonstrativeBadgeEnabled
      />
    );
    expect(badges()).toHaveLength(0);
  });

  it('クリックすると、そのセグメントの修正候補を開く', async () => {
    const onSuggestionRequest = vi.fn();
    render(
      <TranscriptionEditor
        segments={[createSegment()]}
        onSuggestionRequest={onSuggestionRequest}
        demonstrativeBadgeEnabled
      />
    );
    await userEvent.click(screen.getByTestId('demonstrative-badge'));
    expect(onSuggestionRequest).toHaveBeenCalledWith('seg-1', 'これを見てください');
  });

  it('バッジを表示してもアクセシビリティ違反がない', async () => {
    const { container } = render(
      <TranscriptionEditor segments={[createSegment()]} onSuggestionRequest={vi.fn()} demonstrativeBadgeEnabled />
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});
