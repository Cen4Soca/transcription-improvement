import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import { ScreenTextPanel, type ScreenTextPanelProps } from './ScreenTextPanel';
import type { ScreenTextView } from '../types/screen-text';

const completed: ScreenTextView = {
  status: 'COMPLETED',
  ocrEnabled: true,
  lines: [
    { id: 'l1', text: '売上予測', startSec: 0, endSec: 30 },
    { id: 'l2', text: '次期計画', startSec: 20, endSec: 60 },
  ],
};

function renderPanel(props: Partial<ScreenTextPanelProps> = {}) {
  return render(
    <ScreenTextPanel view={completed} isLoading={false} error={null} currentTime={25} {...props} />
  );
}

describe('ScreenTextPanel', () => {
  it('再生位置に表示されている行だけを出す', () => {
    renderPanel({ currentTime: 5 });
    expect(screen.getByText('売上予測')).toBeInTheDocument();
    expect(screen.queryByText('次期計画')).not.toBeInTheDocument();
  });

  it('再生位置に行がなければ空の案内を出す', () => {
    renderPanel({ currentTime: 100 });
    expect(screen.getByText(/表示されている文字はありません/)).toBeInTheDocument();
  });

  it('コピー操作でクリップボードへ書き込む', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    renderPanel({ currentTime: 5 });
    await user.click(screen.getByRole('button', { name: /「売上予測」をコピー/ }));
    expect(writeText).toHaveBeenCalledWith('売上予測');
    expect(await screen.findByText('コピーしました')).toBeInTheDocument();
  });

  it('未処理のときは抽出ボタンを出し、押すと開始を呼ぶ', async () => {
    const user = userEvent.setup();
    const onStart = vi.fn();
    renderPanel({ view: { ocrEnabled: true, lines: [] }, onStartExtraction: onStart });
    await user.click(screen.getByRole('button', { name: '画面内テキストを抽出する' }));
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it('実行中は操作を出さず、案内を出す', () => {
    renderPanel({ view: { status: 'IN_PROGRESS', ocrEnabled: true, lines: [] }, onStartExtraction: vi.fn() });
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText(/抽出しています/)).toBeInTheDocument();
  });

  it('失敗時は再実行ボタンを出す', () => {
    renderPanel({ view: { status: 'FAILED', ocrEnabled: true, lines: [] }, onStartExtraction: vi.fn() });
    expect(screen.getByRole('button', { name: '画面内テキストの抽出を再実行' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('無効のときは案内と抽出ボタンを出す', () => {
    renderPanel({ view: { status: 'DISABLED', ocrEnabled: false, lines: [] }, onStartExtraction: vi.fn() });
    expect(screen.getByText(/抽出がオフでした/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '画面内テキストを抽出する' })).toBeInTheDocument();
  });

  it('onStartExtraction がなければ操作を出さない', () => {
    renderPanel({ view: { ocrEnabled: true, lines: [] } });
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('読み込み中を表示する', () => {
    renderPanel({ view: null, isLoading: true });
    expect(screen.getByRole('status')).toHaveTextContent('読み込み中');
  });

  it.each([
    ['完了', completed],
    ['未処理', { ocrEnabled: true, lines: [] } as ScreenTextView],
    ['失敗', { status: 'FAILED', ocrEnabled: true, lines: [] } as ScreenTextView],
  ])('アクセシビリティ違反がない（%s）', async (_name, view) => {
    const { container } = renderPanel({ view, onStartExtraction: vi.fn() });
    expect(await axe(container)).toHaveNoViolations();
  });
});
