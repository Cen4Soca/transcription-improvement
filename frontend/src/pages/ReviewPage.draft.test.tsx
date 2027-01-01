import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../i18n';
import { ReviewPage } from './ReviewPage';
import type { Segment } from '../types/segment';

const t = (key: string) => i18n.t(`review:${key}`);

vi.mock('../hooks/useAuth', () => ({
  useAuth: () => ({
    user: { userId: 'admin-1', role: 'ADMIN', displayName: 'Admin', email: 'admin@test.com' },
    isAuthenticated: true,
    isLoading: false,
  }),
}));

const segment = (overrides?: Partial<Segment>): Segment => ({
  segmentId: 'seg-1',
  sessionId: 'session-1',
  startTime: 10,
  endTime: 15,
  originalText: 'えーと 元のテキスト',
  consensusStatus: 'UNDECIDED',
  draftText: '元のテキスト',
  ...overrides,
});

function renderPage(
  segments: Segment[],
  overrides: Partial<React.ComponentProps<typeof ReviewPage>> = {},
) {
  return render(
    <MemoryRouter>
      <ReviewPage
        segments={segments}
        mediaUrl={null}
        sessionId="session-1"
        sessionName="session"
        userRole="ADMIN"
        onSaveCorrection={vi.fn().mockResolvedValue(true)}
        {...overrides}
      />
    </MemoryRouter>,
  );
}

const textarea = () =>
  screen.queryByRole('textbox', { name: t('segmentEditor.editTextareaAriaLabel') });

describe('ReviewPage - AI draft seeding (auto-draft-suggestions)', () => {
  it('shows a marker only on rows that have a draft', () => {
    renderPage([segment(), segment({ segmentId: 'seg-2', draftText: undefined })]);
    expect(screen.getAllByRole('img', { name: t('draft.markerAriaLabel') })).toHaveLength(1);
  });

  it('seeds the input with the draft on edit start, without entering edit mode beforehand', () => {
    renderPage([segment(), segment({ segmentId: 'seg-2', draftText: '別の下書き' })]);
    expect(textarea()).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('listitem')[0]);
    expect(textarea()).toHaveValue('元のテキスト');
  });

  it('does not seed the draft when the reviewer has their own correction', () => {
    renderPage([segment({ originalText: '自分の修正' })], {
      correctedSegmentIds: new Set(['seg-1']),
      displayCorrections: new Map([
        ['seg-1', { originalText: 'えーと', correctedText: '自分の修正' }],
      ]),
    });
    expect(screen.queryByRole('img', { name: t('draft.markerAriaLabel') })).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('listitem')[0]);
    expect(textarea()).toHaveValue('自分の修正');
  });

  it('creates a Correction only on confirm, with beforeText = original and afterText = input', async () => {
    const onSaveCorrection = vi.fn().mockResolvedValue(true);
    renderPage([segment()], { onSaveCorrection });
    expect(onSaveCorrection).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole('listitem')[0]);
    fireEvent.click(screen.getByRole('button', { name: t('segmentEditor.confirmEditAriaLabel') }));
    await waitFor(() => expect(onSaveCorrection).toHaveBeenCalledTimes(1));
    expect(onSaveCorrection).toHaveBeenCalledWith(
      expect.objectContaining({
        segmentId: 'seg-1',
        beforeText: 'えーと 元のテキスト',
        afterText: '元のテキスト',
      }),
    );
  });

  it('has no accessibility violations with draft markers', async () => {
    const { container } = renderPage([segment(), segment({ segmentId: 'seg-2' })]);
    expect(await axe(container)).toHaveNoViolations();
  });
});
