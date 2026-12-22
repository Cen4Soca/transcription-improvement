import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import i18n from '../i18n';
import { SessionReopenControls } from './SessionReopenControls';
import type { ReviewSession, ReopenSessionResult } from '../types/session';

const tr = (key: string, opts?: Record<string, unknown>) => i18n.t(`review:reopen.${key}`, opts);
const tc = (key: string) => i18n.t(`common:${key}`);

function createSession(overrides: Partial<ReviewSession> = {}): ReviewSession {
  return {
    sessionId: 'session-1',
    transcriptionJobId: 'job-1',
    name: 'テストセッション',
    status: 'COMPLETED',
    assignedTeamId: 'team-1',
    assignedReviewerCount: 0,
    consensusThreshold: 70,
    partialAggregationEnabled: false,
    createdAt: '2024-06-15T10:30:00.000Z',
    updatedAt: '2024-06-15T10:30:00.000Z',
    ...overrides,
  };
}

const successResult: ReopenSessionResult = {
  sessionId: 'session-1',
  status: 'IN_PROGRESS',
};

describe('SessionReopenControls', () => {
  it('has no accessibility violations (button and expanded confirmation)', async () => {
    const { container } = render(
      <SessionReopenControls
        session={createSession()}
        userRole="TEAM_LEADER"
        onReopen={vi.fn()}
      />
    );

    // Expand the confirmation step so the dialog region is also audited.
    await userEvent.click(screen.getByRole('button', { name: tr('reopenButton') }));

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('does not render anything for a reviewer', () => {
    const { container } = render(
      <SessionReopenControls
        session={createSession()}
        userRole="REVIEWER"
        onReopen={vi.fn()}
      />
    );

    expect(
      screen.queryByRole('button', { name: new RegExp(tr('reopenButton')) })
    ).not.toBeInTheDocument();
    expect(container).toBeEmptyDOMElement();
  });

  it('renders the reopen button for ADMIN', () => {
    render(
      <SessionReopenControls
        session={createSession()}
        userRole="ADMIN"
        onReopen={vi.fn()}
      />
    );

    expect(
      screen.getByRole('button', { name: tr('reopenButton') })
    ).toBeInTheDocument();
  });

  it('renders the reopen button for TEAM_LEADER', () => {
    render(
      <SessionReopenControls
        session={createSession()}
        userRole="TEAM_LEADER"
        onReopen={vi.fn()}
      />
    );

    expect(
      screen.getByRole('button', { name: tr('reopenButton') })
    ).toBeInTheDocument();
  });

  it('disables the button and shows supplemental text for a non-COMPLETED session', () => {
    render(
      <SessionReopenControls
        session={createSession({ status: 'IN_PROGRESS' })}
        userRole="ADMIN"
        onReopen={vi.fn()}
      />
    );

    expect(
      screen.getByRole('button', { name: tr('reopenButton') })
    ).toBeDisabled();
    expect(
      screen.getByText(tr('onlyCompleted'))
    ).toBeInTheDocument();
  });

  it('requires confirmation before calling onReopen and cancels cleanly', async () => {
    const onReopen = vi.fn().mockResolvedValue(successResult);
    render(
      <SessionReopenControls
        session={createSession()}
        userRole="ADMIN"
        onReopen={onReopen}
      />
    );

    // Opening the confirmation must NOT call the API yet.
    await userEvent.click(screen.getByRole('button', { name: tr('reopenButton') }));
    expect(onReopen).not.toHaveBeenCalled();
    expect(screen.getByText(tr('confirmMessage'))).toBeInTheDocument();

    // Cancelling closes the confirmation without calling the API.
    await userEvent.click(screen.getByRole('button', { name: tc('cancel') }));
    expect(onReopen).not.toHaveBeenCalled();
    expect(
      screen.queryByText(tr('confirmMessage'))
    ).not.toBeInTheDocument();
  });

  // reopen-session-confirmed-segments-locked-fix (Req 2.1): the message now says
  // confirmed results are cleared, and is resolved through the translation key.
  it('shows the updated confirm message from the translation key (ja and en)', async () => {
    const { container } = render(
      <SessionReopenControls
        session={createSession()}
        userRole="ADMIN"
        onReopen={vi.fn()}
      />
    );
    await userEvent.click(screen.getByRole('button', { name: tr('reopenButton') }));

    const message = screen.getByText(tr('confirmMessage'));
    expect(message).toHaveTextContent('確定済みの結果は解除され、再度校閲できるようになります');
    expect(message).not.toHaveTextContent('保持');
    expect(
      i18n.getFixedT('en', 'review')('reopen.confirmMessage')
    ).toBe(
      'This will return the session to in progress. Confirmed results will be cleared so the segments can be reviewed again. Do you want to continue?'
    );
    expect(await axe(container)).toHaveNoViolations();
  });
  it('calls onReopen with the sessionId and shows a Japanese success message', async () => {
    const onReopen = vi.fn().mockResolvedValue(successResult);
    render(
      <SessionReopenControls
        session={createSession()}
        userRole="TEAM_LEADER"
        onReopen={onReopen}
      />
    );

    await userEvent.click(screen.getByRole('button', { name: tr('reopenButton') }));
    await userEvent.click(screen.getByRole('button', { name: tr('execute') }));

    await waitFor(() => expect(onReopen).toHaveBeenCalledWith('session-1'));

    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent(tr('done'));
  });

  it('surfaces a Japanese error message when onReopen rejects', async () => {
    const onReopen = vi
      .fn()
      .mockRejectedValue(new Error('このセッションを差し戻す権限がありません。'));
    render(
      <SessionReopenControls
        session={createSession()}
        userRole="ADMIN"
        onReopen={onReopen}
      />
    );

    await userEvent.click(screen.getByRole('button', { name: tr('reopenButton') }));
    await userEvent.click(screen.getByRole('button', { name: tr('execute') }));

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        'このセッションを差し戻す権限がありません。'
      )
    );
  });
});
