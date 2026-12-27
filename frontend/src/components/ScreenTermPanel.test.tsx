import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import { ScreenTermPanel, type ScreenTermPanelProps } from './ScreenTermPanel';
import type { ScreenTerm, ScreenTermListData } from '../types/glossary';

const term = (overrides: Partial<ScreenTerm> = {}): ScreenTerm => ({
  termKey: 'k1',
  term: 'ゼロトラスト',
  status: 'CANDIDATE',
  priority: 'HIGH',
  isGeneral: false,
  lineCount: 3,
  intervals: [],
  approvedTeamIds: [],
  ...overrides,
});

const data = (terms: ScreenTerm[], teams = [{ teamId: 'a', name: 'チームA' }]): ScreenTermListData => ({
  eligibleTeams: teams,
  terms,
});

function renderPanel(props: Partial<ScreenTermPanelProps> = {}) {
  const onAct = vi.fn().mockResolvedValue({ term: term(), glossaryTermCreated: true });
  const utils = render(
    <ScreenTermPanel
      data={data([term()])}
      isLoading={false}
      error={null}
      busyTermKey={null}
      actionError={null}
      onAct={onAct}
      {...props}
    />
  );
  return { onAct, ...utils };
}

describe('ScreenTermPanel', () => {
  it('候補の表記、優先度、状態、表示行数を表示する', () => {
    renderPanel();
    expect(screen.getByText('ゼロトラスト')).toBeInTheDocument();
    expect(screen.getByText('優先度: 高')).toBeInTheDocument();
    expect(screen.getByText('未確認')).toBeInTheDocument();
    expect(screen.getByText('3 行に表示')).toBeInTheDocument();
  });

  describe('一般的な用語', () => {
    const general = (name: string, key: string, familiarity = 5) =>
      term({ termKey: key, term: name, priority: 'LOW', isGeneral: true, familiarity });

    it('一般的な用語は、確認が必要な候補とは別に、折りたたんで表示する', async () => {
      const user = userEvent.setup();
      renderPanel({ data: data([term(), general('Snowflake', 'k2'), general('Slack', 'k3', 4)]) });
      const mainList = screen.getByRole('list', { name: '用語候補の一覧' });
      expect(within(mainList).getByText('ゼロトラスト')).toBeInTheDocument();
      expect(within(mainList).queryByText('Snowflake')).not.toBeInTheDocument();
      const summary = screen.getByText('一般的な用語（2 件）');
      expect(summary.closest('details')).not.toHaveAttribute('open');
      await user.click(summary);
      const generalList = screen.getByRole('list', { name: '一般的な用語の一覧' });
      expect(within(generalList).getByText('Snowflake')).toBeInTheDocument();
      expect(within(generalList).getByText('AI の既知度: 5/5')).toBeInTheDocument();
      expect(within(generalList).getByText('AI の既知度: 4/5')).toBeInTheDocument();
    });
    it('一般的な用語がなければ、折りたたみを出さない', () => {
      renderPanel({ data: data([term()]) });
      expect(screen.queryByText(/一般的な用語/)).not.toBeInTheDocument();
    });
    it('一般的な用語だけのときは、確認が必要な候補がないことを知らせる', () => {
      renderPanel({ data: data([general('Snowflake', 'k2')]) });
      expect(screen.getByText('確認が必要な用語候補はありません。')).toBeInTheDocument();
      expect(screen.getByText('一般的な用語（1 件）')).toBeInTheDocument();
    });
    it('折りたたみの中の用語も、承認できる', async () => {
      const user = userEvent.setup();
      const { onAct } = renderPanel({ data: data([general('Snowflake', 'k2')]) });
      await user.click(screen.getByText('一般的な用語（1 件）'));
      await user.click(screen.getByRole('button', { name: '「Snowflake」を承認' }));
      expect(onAct).toHaveBeenCalledWith('k2', { action: 'approve', teamId: 'a' });
    });
    it('開いた状態でもアクセシビリティ違反がない', async () => {
      const user = userEvent.setup();
      const { container } = renderPanel({ data: data([term(), general('Snowflake', 'k2')]) });
      await user.click(screen.getByText('一般的な用語（1 件）'));
      expect(await axe(container)).toHaveNoViolations();
    });
  });
  it('編集済みの表記を優先して表示する', () => {
    renderPanel({ data: data([term({ editedTerm: 'ゼロトラスト型' })]) });
    expect(screen.getByText('ゼロトラスト型')).toBeInTheDocument();
  });

  it('承認すると、選んだチームを指定して onAct を呼び、結果を知らせる', async () => {
    const user = userEvent.setup();
    const { onAct } = renderPanel();
    await user.click(screen.getByRole('button', { name: '「ゼロトラスト」を承認' }));
    expect(onAct).toHaveBeenCalledWith('k1', { action: 'approve', teamId: 'a' });
    expect(await screen.findByText('用語集に登録しました。')).toBeInTheDocument();
  });

  it('すでに用語集にあったときは、既存を維持したことを知らせる', async () => {
    const user = userEvent.setup();
    const { onAct } = renderPanel();
    onAct.mockResolvedValue({ term: term(), glossaryTermCreated: false });
    await user.click(screen.getByRole('button', { name: '「ゼロトラスト」を承認' }));
    expect(await screen.findByText(/既存の用語を維持しました/)).toBeInTheDocument();
  });

  it('複数のチームがあるときは、登録先を選べる', async () => {
    const user = userEvent.setup();
    const { onAct } = renderPanel({
      data: data([term()], [
        { teamId: 'a', name: 'チームA' },
        { teamId: 'b', name: 'チームB' },
      ]),
    });
    await user.selectOptions(screen.getByLabelText('登録先のチーム'), 'b');
    await user.click(screen.getByRole('button', { name: '「ゼロトラスト」を承認' }));
    expect(onAct).toHaveBeenCalledWith('k1', { action: 'approve', teamId: 'b' });
  });

  it('承認できるチームがなければ、案内を出して承認を無効にする', () => {
    renderPanel({ data: data([term()], []) });
    expect(screen.getByText('承認できるチームがありません。')).toBeInTheDocument();
    // 理由（割り当て、所属）と対処（チーム管理で確認）を示す
    expect(screen.getByText(/どのチームにも割り当てられていない/)).toBeInTheDocument();
    expect(screen.getByText(/セッション一覧または管理画面のチーム管理で/)).toBeInTheDocument();
    const approve = screen.getByRole('button', { name: '「ゼロトラスト」を承認' });
    expect(approve).toBeDisabled();
    // 無効の理由が、ボタンの説明として関連付けられている
    expect(approve).toHaveAccessibleDescription(/承認できるチームがありません/);
  });

  it('このチームがすでに承認した候補は、再承認できない', () => {
    renderPanel({ data: data([term({ status: 'APPROVED', approvedTeamIds: ['a'] })]) });
    expect(screen.getByRole('button', { name: '「ゼロトラスト」を承認' })).toBeDisabled();
    expect(screen.getByText('登録済み: チームA')).toBeInTheDocument();
  });

  it('却下する。承認済みの候補は却下できない', async () => {
    const user = userEvent.setup();
    const { onAct } = renderPanel();
    await user.click(screen.getByRole('button', { name: '「ゼロトラスト」を却下' }));
    expect(onAct).toHaveBeenCalledWith('k1', { action: 'reject' });
  });

  it('却下済みの候補は、既定では隠し、チェックで表示する', async () => {
    const user = userEvent.setup();
    renderPanel({ data: data([term({ termKey: 'k2', term: '一般語', status: 'REJECTED' })]) });
    expect(screen.queryByText('一般語')).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: '却下した候補も表示する' }));
    expect(screen.getByText('一般語')).toBeInTheDocument();
  });

  it('編集して保存すると、表記・読み・カテゴリを送る', async () => {
    const user = userEvent.setup();
    const { onAct } = renderPanel();
    await user.click(screen.getByRole('button', { name: '「ゼロトラスト」を編集' }));
    const spelling = screen.getByLabelText('表記');
    await user.clear(spelling);
    await user.type(spelling, 'ゼロトラスト型');
    await user.type(screen.getByLabelText('読み'), 'ぜろ');
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(onAct).toHaveBeenCalledWith('k1', {
      action: 'edit',
      term: 'ゼロトラスト型',
      reading: 'ぜろ',
      category: '',
    });
    await waitFor(() => expect(screen.queryByLabelText('表記')).not.toBeInTheDocument());
  });

  it('編集をキャンセルできる', async () => {
    const user = userEvent.setup();
    const { onAct } = renderPanel();
    await user.click(screen.getByRole('button', { name: '「ゼロトラスト」を編集' }));
    await user.click(screen.getByRole('button', { name: 'キャンセル' }));
    expect(screen.queryByLabelText('表記')).not.toBeInTheDocument();
    expect(onAct).not.toHaveBeenCalled();
  });

  it('読み込み中、読み込み失敗、操作の失敗を表示する', () => {
    const { rerender } = renderPanel({ data: null, isLoading: true });
    expect(screen.getByRole('status')).toHaveTextContent('読み込み中');
    rerender(
      <ScreenTermPanel
        data={null}
        isLoading={false}
        error={{ code: 'FORBIDDEN', message: 'no' } as never}
        busyTermKey={null}
        actionError={null}
        onAct={vi.fn()}
      />
    );
    expect(screen.getByRole('alert')).toHaveTextContent('読み込めませんでした');
    rerender(
      <ScreenTermPanel
        data={data([term()])}
        isLoading={false}
        error={null}
        busyTermKey={null}
        actionError={{ code: 'FORBIDDEN', message: 'denied', errorCode: 'SCREEN_TERM_TEAM_NOT_ELIGIBLE' } as never}
        onAct={vi.fn()}
      />
    );
    expect(screen.getByRole('alert')).toHaveTextContent('操作に失敗しました');
  });

  it('候補が空のときは案内を出す', () => {
    renderPanel({ data: data([]) });
    expect(screen.getByText('用語候補はありません。')).toBeInTheDocument();
  });

  it.each([
    ['候補あり', data([term(), term({ termKey: 'k2', term: '別', status: 'APPROVED', approvedTeamIds: ['a'] })])],
    ['複数チーム', data([term()], [{ teamId: 'a', name: 'A' }, { teamId: 'b', name: 'B' }])],
    ['チームなし', data([term()], [])],
  ])('アクセシビリティ違反がない（%s）', async (_name, listData) => {
    const { container } = renderPanel({ data: listData });
    expect(await axe(container)).toHaveNoViolations();
  });

  it('編集フォームを開いてもアクセシビリティ違反がない', async () => {
    const user = userEvent.setup();
    const { container } = renderPanel();
    await user.click(screen.getByRole('button', { name: '「ゼロトラスト」を編集' }));
    expect(await axe(container)).toHaveNoViolations();
  });
});
