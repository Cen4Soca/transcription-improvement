import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import i18n from '../i18n';
import { LanguageModelPage } from './LanguageModelPage';

const t = (key: string, opts?: Record<string, unknown>) => i18n.t(`languageModel:${key}`, opts);
import type { LanguageModelApi, TeamAssignmentRecord } from '../services/language-model-api';
import type { UseLanguageModelsReturn } from '../hooks/useLanguageModels';
import type { ReviewSession } from '../types/session';
import type { Team } from '../types/team';

const mockTeams: Team[] = [
  { teamId: 'team-1', name: 'チームA', createdBy: 'admin-1', createdAt: '2024-01-01T00:00:00.000Z' },
  { teamId: 'team-2', name: 'チームB', createdBy: 'admin-1', createdAt: '2024-01-02T00:00:00.000Z' },
];

/** Build a TeamAssignmentRecord for the given team/session pair. */
function assignment(teamId: string, sessionId: string): TeamAssignmentRecord {
  return { teamId, sessionId, createdBy: 'admin-1', createdAt: '2024-01-01T00:00:00.000Z' };
}

/**
 * Default TeamAssignment layout used by the component tests:
 * - team-1 (チームA) is assigned session-1 (会議セッション A)
 * - team-2 (チームB) is assigned session-2 (インタビューセッション B)
 * This keeps the candidate set for each team disjoint so selection-reconciliation
 * behaviour (Req 2.3) is observable when switching teams.
 */
const DEFAULT_ASSIGNMENTS: Record<string, TeamAssignmentRecord[]> = {
  'team-1': [assignment('team-1', 'session-1')],
  'team-2': [assignment('team-2', 'session-2')],
};

function createMockLanguageModelApi(
  assignments: Record<string, TeamAssignmentRecord[]> = DEFAULT_ASSIGNMENTS,
): LanguageModelApi {
  return {
    listModels: vi.fn(),
    createModel: vi.fn(),
    getModelStatus: vi.fn(),
    deleteModel: vi.fn(),
    updateModelName: vi.fn(),
    updateModelTeam: vi.fn(),
    getMyTeams: vi.fn().mockResolvedValue({ ok: true, value: { data: mockTeams } }),
    listTeamAssignments: vi
      .fn()
      .mockImplementation((teamId: string) =>
        Promise.resolve({ ok: true, value: { data: assignments[teamId] ?? [] } }),
      ),
  } as unknown as LanguageModelApi;
}

function createMockHook(overrides?: Partial<UseLanguageModelsReturn>): UseLanguageModelsReturn {
  return {
    models: [],
    isLoadingModels: false,
    loadModels: vi.fn(),
    modelsError: null,
    createModel: vi.fn().mockResolvedValue(null),
    isCreating: false,
    createError: null,
    deleteModel: vi.fn().mockResolvedValue(true),
    renameModel: vi.fn().mockResolvedValue(null),
    changeModelTeam: vi.fn().mockResolvedValue(null),
    reDelete: vi.fn().mockResolvedValue(true),
    isMutating: false,
    mutationError: null,
    modelStatus: null,
    isPollingStatus: false,
    statusError: null,
    startStatusPolling: vi.fn(),
    stopStatusPolling: vi.fn(),
    ...overrides,
  };
}

const mockSessions: ReviewSession[] = [
  {
    sessionId: 'session-1',
    transcriptionJobId: 'job-1',
    name: '会議セッション A',
    status: 'COMPLETED',
    assignedReviewerCount: 3,
    consensusThreshold: 2,
    createdAt: '2024-06-01T10:00:00.000Z',
    updatedAt: '2024-06-01T12:00:00.000Z',
  },
  {
    sessionId: 'session-2',
    transcriptionJobId: 'job-2',
    name: 'インタビューセッション B',
    status: 'IN_PROGRESS',
    assignedReviewerCount: 2,
    consensusThreshold: 2,
    createdAt: '2024-06-02T14:00:00.000Z',
    updatedAt: '2024-06-02T15:00:00.000Z',
  },
];

describe('LanguageModelPage', () => {
  let mockApi: LanguageModelApi;
  let mockHook: UseLanguageModelsReturn;
  let user: ReturnType<typeof userEvent.setup>;

  beforeEach(() => {
    mockApi = createMockLanguageModelApi();
    mockHook = createMockHook();
    user = userEvent.setup();
  });

  describe('access control', () => {
    it('shows access denied message for Reviewer role', () => {
      render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={mockHook}
          sessions={mockSessions}
          userRole="REVIEWER"
        />,
      );

      expect(screen.getByText(t('accessDenied'))).toBeInTheDocument();
      expect(
        screen.getByText(t('accessDeniedDescription')),
      ).toBeInTheDocument();
    });

    it('renders the page for Admin role', () => {
      render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={mockHook}
          sessions={mockSessions}
          userRole="ADMIN"
        />,
      );

      expect(screen.getByText(t('pageTitle'))).toBeInTheDocument();
      expect(screen.getByText(t('form.title'))).toBeInTheDocument();
    });

    it('renders the page for TeamLeader role', () => {
      render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={mockHook}
          sessions={mockSessions}
          userRole="TEAM_LEADER"
        />,
      );

      expect(screen.getByText(t('pageTitle'))).toBeInTheDocument();
      expect(screen.getByText(t('form.title'))).toBeInTheDocument();
    });

    it('loads the caller teams via getMyTeams for the selector', async () => {
      render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={mockHook}
          sessions={mockSessions}
          userRole="TEAM_LEADER"
        />,
      );

      await waitFor(() => {
        expect(mockApi.getMyTeams).toHaveBeenCalled();
      });

      const teamSelect = await screen.findByLabelText(/チーム/);
      expect(within(teamSelect as HTMLElement).getByText('チームA')).toBeInTheDocument();
      expect(within(teamSelect as HTMLElement).getByText('チームB')).toBeInTheDocument();
    });
  });

  describe('model list', () => {
    it('shows loading state when models are loading', () => {
      const hook = createMockHook({ isLoadingModels: true });

      render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={hook}
          sessions={mockSessions}
          userRole="ADMIN"
        />,
      );

      expect(screen.getByRole('status', { name: t('list.loadingAriaLabel') })).toBeInTheDocument();
    });

    it('shows empty message when no models exist', () => {
      render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={mockHook}
          sessions={mockSessions}
          userRole="ADMIN"
        />,
      );

      expect(screen.getByText(t('list.empty'))).toBeInTheDocument();
    });

    it('displays displayName and team column in the list', async () => {
      const hook = createMockHook({
        models: [
          {
            modelName: 'model-alpha',
            modelStatus: 'COMPLETED',
            baseModelName: 'NarrowBand',
            displayName: '営業ドメイン',
            teamId: 'team-1',
          },
        ],
      });

      render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={hook}
          sessions={mockSessions}
          userRole="ADMIN"
        />,
      );

      const modelList = screen.getByRole('list', { name: t('list.ariaLabel') });
      // displayName shown as the primary (editable) label.
      expect(within(modelList).getByText('営業ドメイン')).toBeInTheDocument();
      // The raw Transcribe modelName is still visible.
      expect(within(modelList).getByText(/model-alpha/)).toBeInTheDocument();
      // Team name resolved from the team list.
      await waitFor(() => {
        expect(within(modelList).getByText(/チームA/)).toBeInTheDocument();
      });
    });

    it('shows error message when model loading fails', () => {
      const hook = createMockHook({
        modelsError: { code: 'NETWORK_ERROR', message: 'モデル一覧の取得に失敗しました' },
      });

      render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={hook}
          sessions={mockSessions}
          userRole="ADMIN"
        />,
      );

      expect(screen.getByText('モデル一覧の取得に失敗しました')).toBeInTheDocument();
    });
  });

  describe('model creation form', () => {
    it('renders model name, display name, team selector, base model, and session list', async () => {
      render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={mockHook}
          sessions={mockSessions}
          userRole="ADMIN"
        />,
      );

      expect(screen.getByLabelText(/モデル名/)).toBeInTheDocument();
      expect(screen.getByLabelText(`${t('form.displayName')} *`)).toBeInTheDocument();
      await screen.findByLabelText(/チーム/);
      expect(screen.getByText(t('form.baseModel'))).toBeInTheDocument();
      expect(screen.getByText('NarrowBand')).toBeInTheDocument();
      expect(screen.getByText('WideBand')).toBeInTheDocument();
      expect(screen.getByText(t('form.targetSessions'))).toBeInTheDocument();

      // Before a team is selected there are no session candidates — the form
      // prompts the user to pick a team first (Req 2.1).
      expect(screen.getByText(t('form.selectTeamFirst'))).toBeInTheDocument();
      expect(screen.queryByText('会議セッション A')).not.toBeInTheDocument();

      // Selecting チームA loads its TeamAssignment set and reveals session-1.
      await user.selectOptions(screen.getByLabelText(/チーム/), 'team-1');
      expect(await screen.findByText('会議セッション A')).toBeInTheDocument();
    });

    it('shows validation error when model name is empty', async () => {
      render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={mockHook}
          sessions={mockSessions}
          userRole="ADMIN"
        />,
      );

      await user.click(screen.getByRole('button', { name: t('form.submit') }));

      expect(screen.getByText(t('validation.modelNameRequired'))).toBeInTheDocument();
    });

    it('shows validation error when display name is empty', async () => {
      render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={mockHook}
          sessions={mockSessions}
          userRole="ADMIN"
        />,
      );

      await user.type(screen.getByLabelText(/モデル名/), 'valid-model');
      await user.click(screen.getByRole('button', { name: t('form.submit') }));

      expect(screen.getByText(t('validation.displayNameRequired'))).toBeInTheDocument();
    });

    it('shows validation error when no team is selected', async () => {
      render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={mockHook}
          sessions={mockSessions}
          userRole="ADMIN"
        />,
      );

      await screen.findByLabelText(/チーム/);
      await user.type(screen.getByLabelText(/モデル名/), 'valid-model');
      await user.type(screen.getByLabelText(`${t('form.displayName')} *`), '営業ドメイン');
      await user.click(screen.getByRole('button', { name: t('form.submit') }));

      // The empty-state session hint shares the same copy, so scope the
      // assertion to the validation alert to disambiguate.
      expect(
        within(screen.getByRole('alert')).getByText(t('form.selectTeamFirst')),
      ).toBeInTheDocument();
    });

    it('shows validation error when no sessions are selected', async () => {
      render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={mockHook}
          sessions={mockSessions}
          userRole="ADMIN"
        />,
      );

      await screen.findByLabelText(/チーム/);
      await user.type(screen.getByLabelText(/モデル名/), 'valid-model');
      await user.type(screen.getByLabelText(`${t('form.displayName')} *`), '営業ドメイン');
      await user.selectOptions(screen.getByLabelText(/チーム/), 'team-1');
      await user.click(screen.getByRole('button', { name: t('form.submit') }));

      expect(
        screen.getByText(t('validation.sessionRequired')),
      ).toBeInTheDocument();
    });

    it('calls createModel with teamId, displayName and sessionIds on valid submission', async () => {
      const createModel = vi.fn().mockResolvedValue({
        modelName: 'new-model',
        displayName: '営業ドメイン',
        teamId: 'team-1',
        baseModelName: 'NarrowBand',
        status: 'IN_PROGRESS',
        trainingDataS3Uri: 's3://bucket/training-data/new-model/training.txt',
        createdBy: 'user-1',
        createdAt: '2024-06-15T10:00:00.000Z',
      });
      const hook = createMockHook({ createModel });

      render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={hook}
          sessions={mockSessions}
          userRole="ADMIN"
        />,
      );

      await screen.findByLabelText(/チーム/);
      await user.type(screen.getByLabelText(/モデル名/), 'new-model');
      await user.type(screen.getByLabelText(`${t('form.displayName')} *`), '営業ドメイン');
      await user.selectOptions(screen.getByLabelText(/チーム/), 'team-1');
      // Candidate checkbox appears only after team-1's TeamAssignment set resolves.
      await user.click(await screen.findByRole('checkbox', { name: /会議セッション A/ }));
      await user.click(screen.getByRole('button', { name: t('form.submit') }));

      await waitFor(() => {
        expect(createModel).toHaveBeenCalledWith({
          modelName: 'new-model',
          baseModelName: 'NarrowBand',
          teamId: 'team-1',
          displayName: '営業ドメイン',
          sessionIds: ['session-1'],
          includeScreenText: true,
        });
      });
    });

    it('画面内テキストを学習データに含めるチェックボックスは既定でオンで、外すと includeScreenText: false を送る', async () => {
      const createModel = vi.fn().mockResolvedValue({
        modelName: 'new-model',
        displayName: '営業ドメイン',
        teamId: 'team-1',
        baseModelName: 'NarrowBand',
        status: 'IN_PROGRESS',
        trainingDataS3Uri: 's3://bucket/training-data/new-model/training.txt',
        createdBy: 'user-1',
        createdAt: '2024-06-15T10:00:00.000Z',
      });
      const hook = createMockHook({ createModel });
      render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={hook}
          sessions={mockSessions}
          userRole="ADMIN"
        />,
      );
      await screen.findByLabelText(/チーム/);
      const checkbox = screen.getByRole('checkbox', { name: t('form.includeScreenText') });
      expect(checkbox).toBeChecked();
      expect(screen.getByText(t('form.includeScreenTextDescription'))).toBeInTheDocument();
      await user.click(checkbox);
      expect(checkbox).not.toBeChecked();

      await user.type(screen.getByLabelText(/モデル名/), 'new-model');
      await user.type(screen.getByLabelText(`${t('form.displayName')} *`), '営業ドメイン');
      await user.selectOptions(screen.getByLabelText(/チーム/), 'team-1');
      await user.click(await screen.findByRole('checkbox', { name: /会議セッション A/ }));
      await user.click(screen.getByRole('button', { name: t('form.submit') }));
      await waitFor(() => {
        expect(createModel).toHaveBeenCalledWith(expect.objectContaining({ includeScreenText: false }));
      });
    });
    it('shows success message after model creation', async () => {
      const createModel = vi.fn().mockResolvedValue({
        modelName: 'new-model',
        displayName: '営業ドメイン',
        teamId: 'team-1',
        baseModelName: 'NarrowBand',
        status: 'IN_PROGRESS',
        trainingDataS3Uri: 's3://bucket/training-data/new-model/training.txt',
        createdBy: 'user-1',
        createdAt: '2024-06-15T10:00:00.000Z',
      });
      const hook = createMockHook({ createModel });

      render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={hook}
          sessions={mockSessions}
          userRole="ADMIN"
        />,
      );

      await screen.findByLabelText(/チーム/);
      await user.type(screen.getByLabelText(/モデル名/), 'new-model');
      await user.type(screen.getByLabelText(`${t('form.displayName')} *`), '営業ドメイン');
      await user.selectOptions(screen.getByLabelText(/チーム/), 'team-1');
      await user.click(await screen.findByRole('checkbox', { name: /会議セッション A/ }));
      await user.click(screen.getByRole('button', { name: t('form.submit') }));

      await waitFor(() => {
        expect(screen.getByText(t('createSuccess', { name: '営業ドメイン' }))).toBeInTheDocument();
      });
    });

    it('maps a QUOTA_EXCEEDED create error to a Japanese quota message', () => {
      const hook = createMockHook({
        createError: { code: 'QUOTA_EXCEEDED', message: 'Language model quota exceeded', statusCode: 429 },
      });

      render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={hook}
          sessions={mockSessions}
          userRole="ADMIN"
        />,
      );

      expect(
        screen.getByText(/カスタム言語モデルの作成上限に達しています/),
      ).toBeInTheDocument();
    });
  });

  describe('source-session team-match candidate filtering', () => {
    // Req 2.1: Selecting Team A fetches A's TeamAssignment set and only A's
    // assigned sessions are offered as candidates.
    it('shows only the selected team assigned sessions as candidates', async () => {
      const { container } = render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={mockHook}
          sessions={mockSessions}
          userRole="ADMIN"
        />,
      );

      await screen.findByLabelText(/チーム/);
      await user.selectOptions(screen.getByLabelText(/チーム/), 'team-1');

      await waitFor(() => {
        expect(mockApi.listTeamAssignments).toHaveBeenCalledWith('team-1');
      });

      // team-1 is assigned session-1 only.
      expect(await screen.findByRole('checkbox', { name: /会議セッション A/ })).toBeInTheDocument();
      expect(
        screen.queryByRole('checkbox', { name: /インタビューセッション B/ }),
      ).not.toBeInTheDocument();

      const results = await axe(container);
      expect(results).toHaveNoViolations();
    });

    // Req 2.2: Changing Team A -> B re-fetches assignments for B and updates
    // the candidate list to B's assigned sessions.
    it('updates candidates when the selected team changes', async () => {
      const { container } = render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={mockHook}
          sessions={mockSessions}
          userRole="ADMIN"
        />,
      );

      await screen.findByLabelText(/チーム/);
      await user.selectOptions(screen.getByLabelText(/チーム/), 'team-1');
      expect(await screen.findByRole('checkbox', { name: /会議セッション A/ })).toBeInTheDocument();

      await user.selectOptions(screen.getByLabelText(/チーム/), 'team-2');

      await waitFor(() => {
        expect(mockApi.listTeamAssignments).toHaveBeenCalledWith('team-2');
      });

      // Candidate list now reflects team-2's assignment (session-2 only).
      expect(
        await screen.findByRole('checkbox', { name: /インタビューセッション B/ }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('checkbox', { name: /会議セッション A/ }),
      ).not.toBeInTheDocument();

      const results = await axe(container);
      expect(results).toHaveNoViolations();
    });

    // Req 2.3: A session selected under Team A is deselected when switching to
    // Team B (whose assignment set does not include it); the "N 件選択中"
    // indicator disappears because selectedSessionIds becomes empty.
    it('clears a selection that is not assigned to the newly selected team', async () => {
      const { container } = render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={mockHook}
          sessions={mockSessions}
          userRole="ADMIN"
        />,
      );

      await screen.findByLabelText(/チーム/);
      await user.selectOptions(screen.getByLabelText(/チーム/), 'team-1');

      const sessionACheckbox = await screen.findByRole('checkbox', {
        name: /会議セッション A/,
      });
      await user.click(sessionACheckbox);
      expect(screen.getByText(t('form.selectedCount', { count: 1 }))).toBeInTheDocument();

      // Switch to team-2, which is not assigned session-1 -> selection is reset.
      await user.selectOptions(screen.getByLabelText(/チーム/), 'team-2');

      await waitFor(() => {
        expect(screen.queryByText(/件選択中/)).not.toBeInTheDocument();
      });
      // The new team's candidate is present but unchecked.
      const sessionBCheckbox = await screen.findByRole('checkbox', {
        name: /インタビューセッション B/,
      });
      expect(sessionBCheckbox).not.toBeChecked();

      const results = await axe(container);
      expect(results).toHaveNoViolations();
    });

    // Resetting the team selector to the placeholder leaves no assigned sessions,
    // so the previous selection and the candidate list must both be cleared.
    it('clears the selection and candidates when the team is reset to the placeholder', async () => {
      render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={mockHook}
          sessions={mockSessions}
          userRole="ADMIN"
        />,
      );

      await screen.findByLabelText(/チーム/);
      await user.selectOptions(screen.getByLabelText(/チーム/), 'team-1');
      await user.click(await screen.findByRole('checkbox', { name: /会議セッション A/ }));
      expect(screen.getByText(t('form.selectedCount', { count: 1 }))).toBeInTheDocument();

      await user.selectOptions(screen.getByLabelText(/チーム/), '');

      await waitFor(() => {
        expect(screen.queryByText(/件選択中/)).not.toBeInTheDocument();
      });
      expect(screen.queryByRole('checkbox', { name: /会議セッション A/ })).not.toBeInTheDocument();
    });

    // Error handling (design "Error Handling"): a failed TeamAssignment fetch
    // falls back to an empty candidate set and the UI does not crash. The
    // backend remains the authoritative validator.
    it('falls back to an empty candidate set when assignment fetch fails', async () => {
      const failingApi = createMockLanguageModelApi();
      (failingApi.listTeamAssignments as ReturnType<typeof vi.fn>).mockResolvedValue({
        ok: false,
        error: { code: 'NETWORK_ERROR', message: 'failed to load assignments' },
      });

      const { container } = render(
        <LanguageModelPage
          languageModelApi={failingApi}
          useLanguageModelsHook={mockHook}
          sessions={mockSessions}
          userRole="ADMIN"
        />,
      );

      await screen.findByLabelText(/チーム/);
      await user.selectOptions(screen.getByLabelText(/チーム/), 'team-1');

      await waitFor(() => {
        expect(failingApi.listTeamAssignments).toHaveBeenCalledWith('team-1');
      });

      // Empty candidate set -> the "no assigned sessions" message is shown and
      // no session checkboxes are rendered. The page is still intact.
      expect(
        await screen.findByText(t('form.noAssignedSessions')),
      ).toBeInTheDocument();
      expect(screen.queryByRole('checkbox', { name: /会議セッション A/ })).not.toBeInTheDocument();
      expect(screen.getByRole('main', { name: t('pageTitle') })).toBeInTheDocument();

      const results = await axe(container);
      expect(results).toHaveNoViolations();
    });

    // The new assignment-loading indicator (role="status" "割り当て読み込み中")
    // and the empty-state message must be free of axe violations (WCAG 2.1 AA).
    it('has no axe violations while assignments are loading', async () => {
      const pendingApi = createMockLanguageModelApi();
      // Never-resolving promise keeps the loading indicator mounted.
      (pendingApi.listTeamAssignments as ReturnType<typeof vi.fn>).mockReturnValue(
        new Promise(() => {}),
      );

      const { container } = render(
        <LanguageModelPage
          languageModelApi={pendingApi}
          useLanguageModelsHook={mockHook}
          sessions={mockSessions}
          userRole="ADMIN"
        />,
      );

      await screen.findByLabelText(/チーム/);
      await user.selectOptions(screen.getByLabelText(/チーム/), 'team-1');

      // Loading indicator exposed as role="status" with an accessible name.
      expect(
        await screen.findByRole('status', { name: t('form.assignmentLoadingAriaLabel') }),
      ).toBeInTheDocument();

      const results = await axe(container);
      expect(results).toHaveNoViolations();
    });

    // The team-not-selected empty-state message must also be axe-clean.
    it('has no axe violations on the team-not-selected empty state', async () => {
      const { container } = render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={mockHook}
          sessions={mockSessions}
          userRole="ADMIN"
        />,
      );

      await screen.findByLabelText(/チーム/);
      expect(screen.getByText(t('form.selectTeamFirst'))).toBeInTheDocument();

      const results = await axe(container);
      expect(results).toHaveNoViolations();
    });

    // Req 2.4 note: the create form currently has no companion input that
    // depends on which source sessions are selected, so there is no cascading
    // reset to assert here. Selection reconciliation itself is covered by the
    // "clears a selection" test above and by Property 4 (reconcileSelection).
  });

  describe('role-based access to the creation form (Req 3.2)', () => {
    it.each(['ADMIN', 'TEAM_LEADER'] as const)(
      'exposes the creation form for %s',
      async (role) => {
        const { container } = render(
          <LanguageModelPage
            languageModelApi={mockApi}
            useLanguageModelsHook={mockHook}
            sessions={mockSessions}
            userRole={role}
          />,
        );

        expect(screen.getByText(t('form.title'))).toBeInTheDocument();
        await screen.findByLabelText(/チーム/);
        expect(screen.queryByText(t('accessDenied'))).not.toBeInTheDocument();

        const results = await axe(container);
        expect(results).toHaveNoViolations();
      },
    );

    it('denies access and hides the creation form for REVIEWER', async () => {
      const { container } = render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={mockHook}
          sessions={mockSessions}
          userRole="REVIEWER"
        />,
      );

      expect(screen.getByText(t('accessDenied'))).toBeInTheDocument();
      expect(screen.queryByText(t('form.title'))).not.toBeInTheDocument();
      // No team/assignment lookups happen for a denied role.
      expect(mockApi.listTeamAssignments).not.toHaveBeenCalled();

      const results = await axe(container);
      expect(results).toHaveNoViolations();
    });
  });

  describe('row actions', () => {
    const completedModel = [
      {
        modelName: 'model-alpha',
        modelStatus: 'COMPLETED',
        baseModelName: 'NarrowBand',
        displayName: '営業ドメイン',
        teamId: 'team-1',
      },
    ];

    it('deletes a model after confirmation', async () => {
      const deleteModel = vi.fn().mockResolvedValue(true);
      const hook = createMockHook({ models: completedModel, deleteModel });

      render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={hook}
          sessions={mockSessions}
          userRole="ADMIN"
        />,
      );

      await user.click(screen.getByRole('button', { name: t('list.deleteAriaLabel', { name: '営業ドメイン' }) }));
      // Confirm dialog appears
      expect(screen.getByRole('alertdialog', { name: t('list.deleteConfirmAriaLabel') })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: t('list.deleteConfirm') }));

      await waitFor(() => {
        expect(deleteModel).toHaveBeenCalledWith('model-alpha');
      });
      expect(screen.getByText(t('action.deleteSuccess', { name: '営業ドメイン' }))).toBeInTheDocument();
    });

    it('cancels deletion when the confirm dialog is dismissed', async () => {
      const deleteModel = vi.fn();
      const hook = createMockHook({ models: completedModel, deleteModel });

      render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={hook}
          sessions={mockSessions}
          userRole="ADMIN"
        />,
      );

      await user.click(screen.getByRole('button', { name: t('list.deleteAriaLabel', { name: '営業ドメイン' }) }));
      await user.click(screen.getByRole('button', { name: t('list.cancel') }));

      expect(deleteModel).not.toHaveBeenCalled();
    });

    it('renames a model via the inline display-name editor', async () => {
      const renameModel = vi.fn().mockResolvedValue(null);
      const hook = createMockHook({ models: completedModel, renameModel });

      render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={hook}
          sessions={mockSessions}
          userRole="TEAM_LEADER"
        />,
      );

      await user.click(screen.getByRole('button', { name: 'セッション名を編集' }));
      const input = screen.getByLabelText('セッション名');
      await user.clear(input);
      await user.type(input, '新しい表示名');
      await user.click(screen.getByRole('button', { name: '保存' }));

      await waitFor(() => {
        expect(renameModel).toHaveBeenCalledWith('model-alpha', '新しい表示名');
      });
    });

    it('shows the ADMIN-only team change control and changes team', async () => {
      const changeModelTeam = vi.fn().mockResolvedValue(null);
      const hook = createMockHook({ models: completedModel, changeModelTeam });

      render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={hook}
          sessions={mockSessions}
          userRole="ADMIN"
        />,
      );

      await screen.findByLabelText(/チーム/);
      await user.click(screen.getByRole('button', { name: t('list.changeTeam') }));
      await user.selectOptions(screen.getByLabelText(t('list.changeTeam')), 'team-2');
      await user.click(within(screen.getByRole('list', { name: t('list.ariaLabel') })).getByRole('button', { name: t('list.save') }));

      await waitFor(() => {
        expect(changeModelTeam).toHaveBeenCalledWith('model-alpha', 'team-2');
      });
    });

    it('does not show the team change control for TEAM_LEADER', () => {
      const hook = createMockHook({ models: completedModel });

      render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={hook}
          sessions={mockSessions}
          userRole="TEAM_LEADER"
        />,
      );

      expect(screen.queryByRole('button', { name: t('list.changeTeam') })).not.toBeInTheDocument();
    });

    it('surfaces a PENDING re-delete affordance for ADMIN when delete fails', async () => {
      const deleteModel = vi.fn().mockResolvedValue(false);
      const reDelete = vi.fn().mockResolvedValue(true);
      const hook = createMockHook({ models: completedModel, deleteModel, reDelete });

      render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={hook}
          sessions={mockSessions}
          userRole="ADMIN"
        />,
      );

      await user.click(screen.getByRole('button', { name: t('list.deleteAriaLabel', { name: '営業ドメイン' }) }));
      await user.click(screen.getByRole('button', { name: t('list.deleteConfirm') }));

      // Management view appears with a re-delete button.
      await waitFor(() => {
        expect(screen.getByText(t('pending.title'))).toBeInTheDocument();
      });

      await user.click(screen.getByRole('button', { name: t('pending.reDelete') }));

      await waitFor(() => {
        expect(reDelete).toHaveBeenCalledWith('model-alpha');
      });
    });
  });

  describe('model status polling', () => {
    it('shows status banner when polling is active', () => {
      const hook = createMockHook({
        isPollingStatus: true,
        modelStatus: { modelName: 'my-model', modelStatus: 'IN_PROGRESS' },
      });

      render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={hook}
          sessions={mockSessions}
          userRole="ADMIN"
        />,
      );

      expect(
        screen.getByText(
          t('banner.modelStatus', { modelName: 'my-model', status: t('status.inProgress') })
        )
      ).toBeInTheDocument();
    });

    it('shows failure reason in banner when model creation fails', () => {
      const hook = createMockHook({
        isPollingStatus: true,
        modelStatus: {
          modelName: 'my-model',
          modelStatus: 'FAILED',
          failureReason: 'トレーニングデータが不足しています',
        },
      });

      render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={hook}
          sessions={mockSessions}
          userRole="ADMIN"
        />,
      );

      expect(screen.getByText('トレーニングデータが不足しています')).toBeInTheDocument();
    });
  });

  describe('accessibility', () => {
    it('has proper ARIA landmark for main content', () => {
      render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={mockHook}
          sessions={mockSessions}
          userRole="ADMIN"
        />,
      );

      expect(screen.getByRole('main', { name: t('pageTitle') })).toBeInTheDocument();
    });

    it('has no axe violations when rendered for ADMIN with models', async () => {
      const hook = createMockHook({
        models: [
          {
            modelName: 'model-alpha',
            modelStatus: 'COMPLETED',
            baseModelName: 'NarrowBand',
            displayName: '営業ドメイン',
            teamId: 'team-1',
          },
        ],
      });

      const { container } = render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={hook}
          sessions={mockSessions}
          userRole="ADMIN"
        />,
      );

      await screen.findByLabelText(/チーム/);

      const results = await axe(container);
      expect(results).toHaveNoViolations();
    });

    it('has no axe violations on the access denied page', async () => {
      const { container } = render(
        <LanguageModelPage
          languageModelApi={mockApi}
          useLanguageModelsHook={mockHook}
          sessions={mockSessions}
          userRole="REVIEWER"
        />,
      );

      expect(screen.getByRole('main', { name: t('pageTitle') })).toBeInTheDocument();
      expect(screen.getByRole('alert')).toBeInTheDocument();

      const results = await axe(container);
      expect(results).toHaveNoViolations();
    });
  });
});
