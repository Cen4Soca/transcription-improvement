import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import { GlossaryPage } from './GlossaryPage';
import type { GlossaryApi } from '../services/glossary-api';
import type { GlossaryTerm } from '../types/glossary';
import type { UserRole } from '../types/user';

vi.mock('../utils/downloadTextFile', () => ({ downloadTextFile: vi.fn() }));
import { downloadTextFile } from '../utils/downloadTextFile';

const term = (name: string, extra: Partial<GlossaryTerm> = {}): GlossaryTerm => ({
  teamId: 'a',
  termKey: `key-${name}`,
  term: name,
  source: 'MANUAL',
  approvedBy: 'u',
  createdAt: '',
  updatedAt: '',
  ...extra,
});

function makeApi() {
  return {
    getMyTeams: vi.fn().mockResolvedValue({
      ok: true,
      value: {
        data: [
          { teamId: 'a', name: 'チームA', createdBy: '', createdAt: '' },
          { teamId: 'b', name: 'チームB', createdBy: '', createdAt: '' },
        ],
      },
    }),
    listGlossary: vi.fn(async (teamId: string) => ({
      ok: true,
      value: {
        data: {
          teams: [],
          terms: teamId === 'a' ? [term('売上予測', { reading: 'うりあげよそく', source: 'CSV' }), term('ゼロトラスト')] : [],
        },
      },
    })),
    createTerm: vi.fn().mockResolvedValue({ ok: true, value: { data: {} } }),
    updateTerm: vi.fn().mockResolvedValue({ ok: true, value: { data: {} } }),
    deleteTerm: vi.fn().mockResolvedValue({ ok: true, value: { data: { deleted: true } } }),
    importCsv: vi.fn().mockResolvedValue({
      ok: true,
      value: {
        data: {
          created: 1,
          duplicates: 1,
          failed: 1,
          rows: [
            { rowNumber: 2, status: 'CREATED' },
            { rowNumber: 3, status: 'DUPLICATE', reason: 'EXISTS' },
            { rowNumber: 4, status: 'FAILED', reason: 'TERM_REQUIRED' },
          ],
        },
      },
    }),
    exportCsv: vi.fn().mockResolvedValue({ ok: true, value: { data: { filename: 'glossary-a.csv', csv: '\uFEFFterm\r\n' } } }),
  };
}

async function renderPage(role: UserRole, api = makeApi()) {
  const utils = render(<GlossaryPage glossaryApi={api as unknown as GlossaryApi} userRole={role} />);
  await screen.findByText('売上予測');
  return { api, ...utils };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('GlossaryPage - 閲覧', () => {
  it('Reviewer は、所属チームの用語を読めるが、編集の操作は見えない', async () => {
    await renderPage('REVIEWER');
    expect(screen.getByRole('table', { name: '用語の一覧' })).toBeInTheDocument();
    expect(screen.getByText('うりあげよそく')).toBeInTheDocument();
    expect(screen.getByText('CSV')).toBeInTheDocument();
    expect(screen.getByText(/チームリーダー以上のみ行えます/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '用語を追加' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /削除/ })).not.toBeInTheDocument();
    expect(screen.queryByText('CSV で一括登録')).not.toBeInTheDocument();
  });

  it('チームを切り替えると、そのチームの用語を表示する', async () => {
    const user = userEvent.setup();
    const { api } = await renderPage('REVIEWER');
    await user.selectOptions(screen.getByLabelText('チーム'), 'b');
    expect(await screen.findByText(/まだ用語が登録されていません/)).toBeInTheDocument();
    expect(api.listGlossary).toHaveBeenLastCalledWith('b');
  });

  it('所属チームがなければ案内を出す', async () => {
    const api = makeApi();
    api.getMyTeams.mockResolvedValue({ ok: true, value: { data: [] } });
    render(<GlossaryPage glossaryApi={api as unknown as GlossaryApi} userRole="REVIEWER" />);
    expect(await screen.findByText('所属しているチームがありません。')).toBeInTheDocument();
  });

  it('読み込みに失敗したらエラーを表示する', async () => {
    const api = makeApi();
    api.listGlossary.mockResolvedValue({ ok: false, error: { code: 'NOT_FOUND', message: 'nf' } });
    render(<GlossaryPage glossaryApi={api as unknown as GlossaryApi} userRole="REVIEWER" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('読み込めませんでした');
  });
});

describe('GlossaryPage - 管理（TeamLeader 以上）', () => {
  it('用語を追加する', async () => {
    const user = userEvent.setup();
    const { api } = await renderPage('TEAM_LEADER');
    await user.click(screen.getByRole('button', { name: '用語を追加' }));
    const form = screen.getByRole('form', { name: '用語を追加' });
    await user.type(within(form).getByLabelText('用語（必須）'), '新用語');
    await user.type(within(form).getByLabelText('読み'), 'しんようご');
    await user.click(within(form).getByRole('button', { name: '保存' }));
    expect(api.createTerm).toHaveBeenCalledWith('a', { term: '新用語', reading: 'しんようご', category: '', note: '' });
    await waitFor(() => expect(screen.queryByRole('form', { name: '用語を追加' })).not.toBeInTheDocument());
  });

  it('追加に失敗したら、フォームを開いたままエラーを出す', async () => {
    const user = userEvent.setup();
    const api = makeApi();
    api.createTerm.mockResolvedValue({
      ok: false,
      error: { code: 'CONFLICT', message: 'dup', errorCode: 'GLOSSARY_TERM_DUPLICATE' },
    });
    await renderPage('TEAM_LEADER', api);
    await user.click(screen.getByRole('button', { name: '用語を追加' }));
    await user.type(screen.getByLabelText('用語（必須）'), '重複');
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('同じ用語がすでに登録されています');
    expect(screen.getByRole('form', { name: '用語を追加' })).toBeInTheDocument();
  });

  it('用語を編集する', async () => {
    const user = userEvent.setup();
    const { api } = await renderPage('TEAM_LEADER');
    await user.click(screen.getByRole('button', { name: '「売上予測」を編集' }));
    const form = screen.getByRole('form', { name: '用語を編集' });
    const input = within(form).getByLabelText('用語（必須）');
    expect(input).toHaveValue('売上予測');
    await user.clear(input);
    await user.type(input, '売上見込み');
    await user.click(within(form).getByRole('button', { name: '保存' }));
    expect(api.updateTerm).toHaveBeenCalledWith(
      'a',
      'key-売上予測',
      expect.objectContaining({ term: '売上見込み', reading: 'うりあげよそく' })
    );
  });

  it('削除は確認してから行う（キャンセルもできる）', async () => {
    const user = userEvent.setup();
    const { api } = await renderPage('TEAM_LEADER');
    await user.click(screen.getByRole('button', { name: '「ゼロトラスト」を削除' }));
    await user.click(screen.getByRole('button', { name: 'キャンセル' }));
    expect(api.deleteTerm).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '「ゼロトラスト」を削除' }));
    await user.click(screen.getByRole('button', { name: '削除する' }));
    expect(api.deleteTerm).toHaveBeenCalledWith('a', 'key-ゼロトラスト');
  });

  it('CSV を書き出す', async () => {
    const user = userEvent.setup();
    const { api } = await renderPage('ADMIN');
    await user.click(screen.getByRole('button', { name: 'CSV を書き出す' }));
    await waitFor(() => expect(downloadTextFile).toHaveBeenCalledWith('glossary-a.csv', '\uFEFFterm\r\n'));
    expect(api.exportCsv).toHaveBeenCalledWith('a');
  });

  it('CSV を取り込み、行ごとの結果を表示する', async () => {
    const user = userEvent.setup();
    const { api } = await renderPage('TEAM_LEADER');
    const runButton = screen.getByRole('button', { name: '取り込む' });
    expect(runButton).toBeDisabled();

    const file = new File(['term\r\n新用語\r\n'], 'terms.csv', { type: 'text/csv' });
    await user.upload(screen.getByLabelText('CSV ファイル'), file);
    expect(runButton).toBeEnabled();
    await user.click(runButton);

    expect(api.importCsv).toHaveBeenCalledWith('a', 'term\r\n新用語\r\n');
    expect(await screen.findByText('登録 1 件、重複 1 件、失敗 1 件')).toBeInTheDocument();
    const table = screen.getByRole('table', { name: '取り込みの行ごとの結果' });
    expect(within(table).getAllByRole('row')).toHaveLength(4); // header + 3
    expect(within(table).getByText('すでに登録されています')).toBeInTheDocument();
    expect(within(table).getByText('用語が空です')).toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: '登録されなかった行だけを表示する' }));
    expect(within(table).getAllByRole('row')).toHaveLength(3); // header + 2
  });

  it('取り込みに失敗したら、エラーを表示する', async () => {
    const user = userEvent.setup();
    const api = makeApi();
    api.importCsv.mockResolvedValue({
      ok: false,
      error: { code: 'VALIDATION_ERROR', message: 'bad', errorCode: 'GLOSSARY_CSV_INVALID' },
    });
    await renderPage('TEAM_LEADER', api);
    await user.upload(screen.getByLabelText('CSV ファイル'), new File(['x'], 'x.csv', { type: 'text/csv' }));
    await user.click(screen.getByRole('button', { name: '取り込む' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('CSVの形式が正しくありません');
  });
});

describe('GlossaryPage - アクセシビリティ', () => {
  it.each(['REVIEWER', 'TEAM_LEADER'] as const)('%s の画面に違反がない', async (role) => {
    const { container } = await renderPage(role);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('追加フォームを開いても違反がない', async () => {
    const user = userEvent.setup();
    const { container } = await renderPage('TEAM_LEADER');
    await user.click(screen.getByRole('button', { name: '用語を追加' }));
    expect(await axe(container)).toHaveNoViolations();
  });

  it('取り込み結果を表示しても違反がない', async () => {
    const user = userEvent.setup();
    const { container } = await renderPage('TEAM_LEADER');
    await user.upload(screen.getByLabelText('CSV ファイル'), new File(['x'], 'x.csv', { type: 'text/csv' }));
    await user.click(screen.getByRole('button', { name: '取り込む' }));
    await screen.findByText('登録 1 件、重複 1 件、失敗 1 件');
    expect(await axe(container)).toHaveNoViolations();
  });
});
