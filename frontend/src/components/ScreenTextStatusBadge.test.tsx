import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { ScreenTextStatusBadge } from './ScreenTextStatusBadge';

describe('ScreenTextStatusBadge', () => {
  it('状態未設定は「未処理」を表示する', () => {
    render(<ScreenTextStatusBadge />);
    expect(screen.getByTestId('screen-text-status')).toHaveTextContent('未処理');
  });

  it.each([
    ['DISABLED', '未抽出'],
    ['PENDING', '抽出待ち'],
    ['IN_PROGRESS', '抽出中'],
    ['COMPLETED', '抽出済み'],
    ['FAILED', '抽出失敗'],
  ] as const)('%s を文字で示す', (status, text) => {
    render(<ScreenTextStatusBadge status={status} />);
    expect(screen.getByTestId('screen-text-status')).toHaveTextContent(text);
  });

  it('アクセシビリティ違反がない', async () => {
    const { container } = render(<ScreenTextStatusBadge status="COMPLETED" />);
    expect(await axe(container)).toHaveNoViolations();
  });
});
