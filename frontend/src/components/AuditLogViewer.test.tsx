import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { axe } from 'vitest-axe';
import i18n from '../i18n';
import { AuditLogViewer } from './AuditLogViewer';
import type { AuditLog } from '../types/audit';

const ta = (key: string, opts?: Record<string, unknown>) => i18n.t(`admin:auditLog.${key}`, opts);

const sampleLogs: AuditLog[] = [
  {
    logId: 'log-001',
    createdAt: '2024-01-15T10:00:00.000Z',
    actorUserId: 'admin-001',
    actorRole: 'ADMIN',
    operationType: 'USER_MANAGEMENT',
    resourceId: 'user-123',
    resourceType: 'User',
  },
  {
    logId: 'log-002',
    createdAt: '2024-01-14T09:00:00.000Z',
    actorUserId: 'admin-001',
    actorRole: 'ADMIN',
    operationType: 'IP_ALLOWLIST_CHANGE',
    resourceId: 'entry-456',
    resourceType: 'IPAllowlistEntry',
  },
  {
    logId: 'log-003',
    createdAt: '2024-01-13T08:00:00.000Z',
    actorUserId: 'admin-001',
    actorRole: 'ADMIN',
    operationType: 'AUDIT_LOG_DELETED',
    resourceId: 'audit-logs',
    resourceType: 'AuditLog',
    metadata: { count: '5', reason: 'Deleted 5 entries' },
  },
];

describe('AuditLogViewer', () => {
  describe('削除確認ダイアログ (Requirement 14.13)', () => {
    it('削除ボタンクリックで確認ダイアログを表示する', async () => {
      const user = userEvent.setup();
      render(
        <AuditLogViewer
          logs={sampleLogs}
          totalCount={3}
          currentPage={1}
        />
      );

      await user.click(screen.getByText(ta('deleteByFilter')));

      expect(screen.getByRole('dialog')).toBeInTheDocument();
      expect(screen.getByText(ta('deleteDialogTitle'))).toBeInTheDocument();
    });

    it('確認ダイアログに削除対象件数を表示する', async () => {
      const user = userEvent.setup();
      render(
        <AuditLogViewer
          logs={sampleLogs}
          totalCount={150}
          currentPage={1}
        />
      );

      await user.click(screen.getByText(ta('deleteByFilter')));

      expect(screen.getByText(ta('deleteDialogDescription', { count: 150 }))).toBeInTheDocument();
    });

    it('確認ダイアログに不可逆性の警告を表示する', async () => {
      const user = userEvent.setup();
      render(
        <AuditLogViewer
          logs={sampleLogs}
          totalCount={3}
          currentPage={1}
        />
      );

      await user.click(screen.getByText(ta('deleteByFilter')));

      expect(screen.getByText(ta('deleteDialogWarning'))).toBeInTheDocument();
    });

    it('確定ボタンクリックでonDeleteLogsコールバックを呼び出す', async () => {
      const user = userEvent.setup();
      const onDeleteLogs = vi.fn();
      render(
        <AuditLogViewer
          logs={sampleLogs}
          totalCount={3}
          currentPage={1}
          onDeleteLogs={onDeleteLogs}
        />
      );

      await user.click(screen.getByText(ta('deleteByFilter')));
      await user.click(screen.getByText(ta('deleteConfirm')));

      expect(onDeleteLogs).toHaveBeenCalledTimes(1);
    });

    it('キャンセルボタンクリックでダイアログを閉じ、削除を実行しない', async () => {
      const user = userEvent.setup();
      const onDeleteLogs = vi.fn();
      render(
        <AuditLogViewer
          logs={sampleLogs}
          totalCount={3}
          currentPage={1}
          onDeleteLogs={onDeleteLogs}
        />
      );

      await user.click(screen.getByText(ta('deleteByFilter')));
      await user.click(screen.getByText(i18n.t('common:cancel')));

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(onDeleteLogs).not.toHaveBeenCalled();
    });

    it('ログ0件時は削除ボタンが無効化される', () => {
      render(
        <AuditLogViewer
          logs={[]}
          totalCount={0}
          currentPage={1}
        />
      );

      const deleteButton = screen.getByText(ta('deleteByFilter'));
      expect(deleteButton).toBeDisabled();
    });
  });

  describe('フィルタリング (Requirement 14.11)', () => {
    it('操作種別フィルタ変更でonFilterChangeを呼び出す', async () => {
      const user = userEvent.setup();
      const onFilterChange = vi.fn();
      render(
        <AuditLogViewer
          logs={sampleLogs}
          totalCount={3}
          currentPage={1}
          onFilterChange={onFilterChange}
        />
      );

      await user.selectOptions(screen.getByLabelText(ta('operationTypeLabel')), 'USER_MANAGEMENT');

      expect(onFilterChange).toHaveBeenCalledWith(
        expect.objectContaining({ operationType: 'USER_MANAGEMENT' })
      );
    });

    it('実行者名フィルタ変更でonFilterChangeを呼び出す', async () => {
      const user = userEvent.setup();
      const onFilterChange = vi.fn();
      render(
        <AuditLogViewer
          logs={sampleLogs}
          totalCount={3}
          currentPage={1}
          onFilterChange={onFilterChange}
        />
      );

      await user.type(screen.getByLabelText(ta('actorName')), '山田太郎');

      expect(onFilterChange).toHaveBeenCalled();
      const lastCall = onFilterChange.mock.calls[onFilterChange.mock.calls.length - 1][0];
      expect(lastCall.actorName).toBe('山田太郎');
    });

    it('actorNamesマップがある場合、実行者列に表示名を表示する', () => {
      render(
        <AuditLogViewer
          logs={sampleLogs}
          totalCount={3}
          currentPage={1}
          actorNames={{ 'admin-001': '管理者 太郎' }}
        />
      );

      expect(screen.getAllByText('管理者 太郎').length).toBeGreaterThan(0);
    });

    it('検索ボタンクリックでonFilterChangeを呼び出す', async () => {
      const user = userEvent.setup();
      const onFilterChange = vi.fn();
      render(
        <AuditLogViewer
          logs={sampleLogs}
          totalCount={3}
          currentPage={1}
          onFilterChange={onFilterChange}
        />
      );

      await user.click(screen.getByText(ta('search')));

      expect(onFilterChange).toHaveBeenCalled();
    });

    it('該当ログ0件時に「該当する監査ログがありません」を表示する', () => {
      render(
        <AuditLogViewer
          logs={[]}
          totalCount={0}
          currentPage={1}
        />
      );

      expect(screen.getByText(ta('emptyState'))).toBeInTheDocument();
    });
  });

  describe('ページネーション (Requirement 14.11)', () => {
    it('複数ページ時にページネーションUIを表示する', () => {
      render(
        <AuditLogViewer
          logs={sampleLogs}
          totalCount={250}
          currentPage={1}
        />
      );

      expect(screen.getByLabelText(ta('paginationAriaLabel'))).toBeInTheDocument();
      expect(screen.getByText(ta('pageIndicator', { current: 1, total: 3 }))).toBeInTheDocument();
    });

    it('次へボタンクリックでonPageChangeを呼び出す', async () => {
      const user = userEvent.setup();
      const onPageChange = vi.fn();
      render(
        <AuditLogViewer
          logs={sampleLogs}
          totalCount={250}
          currentPage={1}
          onPageChange={onPageChange}
        />
      );

      await user.click(screen.getByLabelText(ta('nextAriaLabel')));

      expect(onPageChange).toHaveBeenCalledWith(2);
    });

    it('前へボタンクリックでonPageChangeを呼び出す', async () => {
      const user = userEvent.setup();
      const onPageChange = vi.fn();
      render(
        <AuditLogViewer
          logs={sampleLogs}
          totalCount={250}
          currentPage={2}
          onPageChange={onPageChange}
        />
      );

      await user.click(screen.getByLabelText(ta('previousAriaLabel')));

      expect(onPageChange).toHaveBeenCalledWith(1);
    });

    it('最初のページでは前へボタンが無効化される', () => {
      render(
        <AuditLogViewer
          logs={sampleLogs}
          totalCount={250}
          currentPage={1}
        />
      );

      expect(screen.getByLabelText(ta('previousAriaLabel'))).toBeDisabled();
    });

    it('最後のページでは次へボタンが無効化される', () => {
      render(
        <AuditLogViewer
          logs={sampleLogs}
          totalCount={250}
          currentPage={3}
        />
      );

      expect(screen.getByLabelText(ta('nextAriaLabel'))).toBeDisabled();
    });

    it('1ページ以下の場合はページネーションUIを非表示にする', () => {
      render(
        <AuditLogViewer
          logs={sampleLogs}
          totalCount={3}
          currentPage={1}
        />
      );

      expect(screen.queryByLabelText(ta('paginationAriaLabel'))).not.toBeInTheDocument();
    });
  });

  describe('ログ表示', () => {
    it('監査ログの各フィールドをテーブルに表示する', () => {
      render(
        <AuditLogViewer
          logs={sampleLogs}
          totalCount={3}
          currentPage={1}
        />
      );

      expect(screen.getAllByText('admin-001').length).toBeGreaterThanOrEqual(1);
      expect(screen.getByText('user-123')).toBeInTheDocument();
      expect(screen.getAllByText(ta('role.ADMIN')).length).toBeGreaterThanOrEqual(1);
    });

    it('ローディング中はスピナーを表示する', () => {
      render(
        <AuditLogViewer
          logs={[]}
          totalCount={0}
          currentPage={1}
          isLoading={true}
        />
      );

      expect(screen.getByRole('status')).toBeInTheDocument();
    });

    it('AUDIT_LOG_DELETED操作種別のログを表示する', () => {
      const deletionLog: AuditLog[] = [
        {
          logId: 'log-del-001',
          createdAt: '2024-01-15T10:00:00.000Z',
          actorUserId: 'admin-001',
          actorRole: 'ADMIN',
          operationType: 'AUDIT_LOG_DELETED',
          resourceId: 'audit-logs',
          resourceType: 'AuditLog',
        },
      ];

      render(
        <AuditLogViewer
          logs={deletionLog}
          totalCount={1}
          currentPage={1}
        />
      );

      expect(screen.getByText(ta('resource.auditLogBulk'))).toBeInTheDocument();
      expect(screen.queryByText('audit-logs')).not.toBeInTheDocument();
    });

    it('リソース列見出しと種別・名前・IDを表示する', () => {
      render(
        <AuditLogViewer
          logs={[
            {
              logId: 'log-res-001',
              createdAt: '2024-01-15T10:00:00.000Z',
              actorUserId: 'admin-001',
              actorRole: 'ADMIN',
              operationType: 'USER_MANAGEMENT',
              resourceId: 'team-1:session-1',
              resourceType: 'TeamAssignment',
              metadata: { resourceName: 'Alpha' },
            },
          ]}
          totalCount={1}
          currentPage={1}
        />
      );

      expect(
        screen.getByRole('columnheader', { name: ta('column.resource') })
      ).toBeInTheDocument();
      expect(
        screen.getByText(`${ta('resourceType.TeamAssignment')}: Alpha`)
      ).toBeInTheDocument();
      expect(screen.getByText('team-1')).toBeInTheDocument();
      expect(screen.getByText('session-1')).toBeInTheDocument();
    });
  });

  describe('リソース列の表示 (audit-log-resource-display)', () => {
    const makeLog = (overrides: Partial<AuditLog>): AuditLog => ({
      logId: 'log-x',
      createdAt: '2024-01-15T10:00:00.000Z',
      actorUserId: 'admin-001',
      actorRole: 'ADMIN',
      operationType: 'USER_MANAGEMENT',
      resourceId: 'res-1',
      resourceType: 'User',
      ...overrides,
    });

    const renderLogs = (logs: AuditLog[]) =>
      render(
        <MemoryRouter>
          <AuditLogViewer logs={logs} totalCount={logs.length} currentPage={1} />
        </MemoryRouter>
      );

    it('名前あり: 「種別: 名前」とIDを表示する', () => {
      renderLogs([
        makeLog({ resourceType: 'MediaFile', resourceId: 'media-1', metadata: { resourceName: 'interview.mp4' } }),
      ]);

      expect(screen.getByText(`${ta('resourceType.MediaFile')}: interview.mp4`)).toBeInTheDocument();
      expect(screen.getByText('media-1')).toBeInTheDocument();
    });

    it('MediaFile は「メディアファイル」と表示する', () => {
      renderLogs([makeLog({ resourceType: 'MediaFile', resourceId: 'media-1' })]);

      expect(screen.getByText('メディアファイル')).toBeInTheDocument();
    });

    it('名前なし: 種別ラベルのみとIDを表示する', () => {
      renderLogs([makeLog({ resourceType: 'User', resourceId: 'user-9', metadata: { reason: 'x' } })]);

      expect(screen.getByText(ta('resourceType.User'))).toBeInTheDocument();
      expect(screen.queryByText(/:\s/, { selector: 'div.text-gray-900' })).not.toBeInTheDocument();
      expect(screen.getByText('user-9')).toBeInTheDocument();
    });

    it('複合値: チームとセッションのIDを個別ラベル付きで表示し、矢印は aria-hidden', () => {
      const { container } = renderLogs([
        makeLog({ resourceType: 'TeamAssignment', resourceId: 'team-1:session-1' }),
      ]);

      expect(screen.getByText('team-1')).toBeInTheDocument();
      expect(screen.getByText('session-1')).toBeInTheDocument();
      expect(screen.queryByText('team-1:session-1')).not.toBeInTheDocument();
      expect(screen.getByText(/\[チーム\]/)).toBeInTheDocument();
      expect(screen.getByText(/\[セッション\]/)).toBeInTheDocument();

      const arrow = container.querySelector('span[aria-hidden="true"]');
      expect(arrow).not.toBeNull();
      expect(arrow).toHaveTextContent('→');
    });

    it('固定値: 説明を表示し、生の audit-logs は表示しない', () => {
      const { container } = renderLogs([
        makeLog({ resourceType: 'AuditLog', resourceId: 'audit-logs', operationType: 'AUDIT_LOG_DELETED' }),
      ]);

      expect(screen.getByText(ta('resource.auditLogBulk'))).toBeInTheDocument();
      expect(screen.queryByText('audit-logs')).not.toBeInTheDocument();
      expect(container.textContent).not.toContain('audit-logs');
    });

    it('未知の種別: 生の種別文字列とIDを表示する', () => {
      renderLogs([makeLog({ resourceType: 'FutureThing', resourceId: 'ft-1' })]);

      expect(screen.getByText('FutureThing')).toBeInTheDocument();
      expect(screen.getByText('ft-1')).toBeInTheDocument();
    });

    it('metadata が未定義でも描画できる', () => {
      renderLogs([makeLog({ resourceType: 'Team', resourceId: 'team-7', metadata: undefined })]);

      expect(screen.getByText(ta('resourceType.Team'))).toBeInTheDocument();
      expect(screen.getByText('team-7')).toBeInTheDocument();
    });

    it('<script> を含む名前はテキストとして表示され、要素は生成されない', () => {
      const evil = '<script>alert(1)</script>';
      const { container } = renderLogs([
        makeLog({ resourceType: 'Team', resourceId: 'team-7', metadata: { resourceName: evil } }),
      ]);

      expect(screen.getByText(`${ta('resourceType.Team')}: ${evil}`)).toBeInTheDocument();
      expect(container.querySelector('script')).toBeNull();
    });

    it('IDには sr-only ラベルと title が付く', () => {
      const { container } = renderLogs([makeLog({ resourceType: 'User', resourceId: 'user-9' })]);

      const srLabel = container.querySelector('span.sr-only');
      expect(srLabel).not.toBeNull();
      expect(srLabel).toHaveTextContent(ta('resource.idSrLabel'));
      expect(screen.getByTitle(ta('resource.idTitle'))).toHaveTextContent('user-9');
    });

    it('追加の fetch を呼ばない', () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      try {
        renderLogs([
          makeLog({ resourceType: 'TeamAssignment', resourceId: 'team-1:session-1' }),
          makeLog({ logId: 'log-y', resourceType: 'MediaFile', resourceId: 'm-1', metadata: { resourceName: 'a.mp4' } }),
        ]);

        expect(fetchSpy).not.toHaveBeenCalled();
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it('アクセシビリティ違反がない', async () => {
      const { container } = renderLogs([
        makeLog({ resourceType: 'TeamAssignment', resourceId: 'team-1:session-1', metadata: { resourceName: 'Alpha' } }),
        makeLog({ logId: 'log-z', resourceType: 'AuditLog', resourceId: 'audit-logs' }),
      ]);

      expect(await axe(container)).toHaveNoViolations();
    });
  });
});
