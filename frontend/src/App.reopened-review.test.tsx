import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { axe } from 'vitest-axe';
import App from './App';

/**
 * reopen-session-confirmed-segments-locked-fix (Req 2.6): in a reopened session
 * (IN_PROGRESS, segments UNDECIDED without consensusText) the display text of
 * each segment resolves to the user's latest personal correction afterText,
 * otherwise the originalText.
 */

const getSessionDetail = vi.fn();
const getSegments = vi.fn();
const getMediaUrl = vi.fn();
const listCorrections = vi.fn();

vi.mock('./hooks/useAuth', () => ({
  useAuth: () => ({
    user: { userId: 'rev-1', role: 'ADMIN', displayName: 'Admin', email: 'a@test.com' },
    isAuthenticated: true,
    isLoading: false,
    getToken: async () => 'token',
    signOut: vi.fn(),
  }),
}));

vi.mock('./services/api-client', () => ({
  ApiClient: class {
    get = vi.fn().mockResolvedValue({ ok: true, value: { data: [] } });
    post = vi.fn().mockResolvedValue({ ok: true, value: { data: [] } });
    put = vi.fn().mockResolvedValue({ ok: true, value: { data: [] } });
    patch = vi.fn().mockResolvedValue({ ok: true, value: { data: [] } });
    delete = vi.fn().mockResolvedValue({ ok: true, value: { data: [] } });
  },
}));

vi.mock('./services/session-api', () => ({
  SessionApi: class {
    getSessionDetail = getSessionDetail;
    getSegments = getSegments;
    getMediaUrl = getMediaUrl;
  },
}));

vi.mock('./services/correction-api', () => ({
  CorrectionApi: class {
    listCorrections = listCorrections;
    createCorrection = vi.fn().mockResolvedValue({ ok: true, value: {} });
  },
}));

function seg(segmentId: string, startTime: number, originalText: string) {
  return {
    segmentId,
    sessionId: 'session-1',
    startTime,
    endTime: startTime + 5,
    originalText,
    // Reopen cleared the consensus: UNDECIDED and no consensusText
    consensusStatus: 'UNDECIDED' as const,
  };
}

function correction(
  correctionId: string,
  segmentId: string,
  afterText: string,
  correctionType: 'TEXT' | 'SPEAKER' = 'TEXT'
) {
  return {
    correctionId,
    sessionId: 'session-1',
    segmentId,
    correctionType,
    beforeText: '',
    afterText,
  };
}

describe('ReviewPageWrapper - reopened session display text (Req 2.6)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.pushState({}, '', '/sessions/session-1');
    getSessionDetail.mockResolvedValue({
      ok: true,
      value: {
        data: {
          session: { sessionId: 'session-1', name: '差し戻し済み', status: 'IN_PROGRESS' },
          mediaFile: null,
        },
      },
    });
    getSegments.mockResolvedValue({
      ok: true,
      value: {
        data: {
          segments: [
            seg('seg-a', 0, 'Aの元テキスト'),
            seg('seg-b', 10, 'Bの元テキスト'),
            seg('seg-c', 20, 'Cの元テキスト'),
          ],
        },
      },
    });
    getMediaUrl.mockResolvedValue({ ok: false, error: { code: 'NOT_FOUND', message: 'x' } });
    // Ascending by creation time: the last TEXT correction wins. seg-b has none.
    // A SPEAKER correction must not leak into the display text.
    listCorrections.mockResolvedValue({
      ok: true,
      value: {
        data: [
          correction('c1', 'seg-a', 'Aの最初の修正'),
          correction('c2', 'seg-a', 'Aの最新の修正'),
          correction('c3', 'seg-c', '', 'SPEAKER'),
        ],
      },
    });
  });

  it('shows the latest personal afterText, else the originalText', async () => {
    render(<App />);

    const rows = await screen.findAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByText('Aの最新の修正')).toBeInTheDocument();
    expect(within(rows[0]).queryByText('Aの最初の修正')).not.toBeInTheDocument();
    expect(within(rows[1]).getByText('Bの元テキスト')).toBeInTheDocument();
    expect(within(rows[2]).getByText('Cの元テキスト')).toBeInTheDocument();
    expect(await axe(screen.getByRole('list', { name: '文字起こしセグメント一覧' }))).toHaveNoViolations();
  });

  it('download panel heading does not skip heading levels (axe heading-order)', async () => {
    const { container } = render(<App />);
    const heading = await screen.findByRole('heading', { name: '修正後 Transcription ダウンロード' });
    expect(heading.tagName).toBe('H2');
    const results = await axe(container, { rules: { 'heading-order': { enabled: true } } });
    expect(results).toHaveNoViolations();
  });
});
