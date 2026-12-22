import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../i18n';
import { ReviewPage } from './ReviewPage';

const t = (key: string) => i18n.t(`review:${key}`);
import type { DeletionApi } from '../services/deletion-api';
import type { FillerDetectionApi } from '../services/filler-detection-api';
import type { Segment } from '../types/segment';

// ReviewPage は useAuth を参照するためモックする。
vi.mock('../hooks/useAuth', () => ({
  useAuth: () => ({
    user: { userId: 'admin-1', role: 'ADMIN', displayName: 'Admin', email: 'admin@test.com' },
    isAuthenticated: true,
    isLoading: false,
  }),
}));

function renderReviewPage(overrides: Partial<React.ComponentProps<typeof ReviewPage>> = {}) {
  return render(
    <MemoryRouter>
      <ReviewPage
        segments={[]}
        mediaUrl={null}
        sessionId="session-1"
        sessionName="テストセッション"
        userRole="ADMIN"
        {...overrides}
      />
    </MemoryRouter>,
  );
}

const createCorrectedSegment = (overrides?: Partial<Segment>): Segment => ({
  segmentId: 'seg-1',
  sessionId: 'session-1',
  startTime: 10,
  endTime: 15,
  // 「originalText=最新テキスト」不変条件: 修正済みは修正後テキストが最新
  originalText: '修正後テキスト',
  consensusStatus: 'UNDECIDED',
  ...overrides,
});

describe('ReviewPage - 修正前に戻す / 修正候補 (要件A/B)', () => {
  const correctedSegment = createCorrectedSegment();
  const displayCorrections = new Map([
    ['seg-1', { originalText: '修正前テキスト', correctedText: '修正後テキスト' }],
  ]);

  it('要件A: 修正済みセグメントの「修正前に戻す」クリックで onRevertCorrection が呼ばれる', async () => {
    const onRevertCorrection = vi.fn().mockResolvedValue(true);

    renderReviewPage({
      segments: [correctedSegment],
      displayCorrections,
      correctedSegmentIds: new Set(['seg-1']),
      onSaveCorrection: vi.fn().mockResolvedValue(true),
      onFetchSuggestions: vi
        .fn()
        .mockResolvedValue({ suggestions: [], hasError: false }),
      onRevertCorrection,
    });

    fireEvent.click(screen.getByRole('button', { name: t('segmentEditor.revert') }));

    await waitFor(() => {
      expect(onRevertCorrection).toHaveBeenCalledWith('seg-1');
    });
  });

  it('要件B: 修正済みセグメントでも「修正候補を表示」ボタンが表示され押下できる', () => {
    renderReviewPage({
      segments: [correctedSegment],
      displayCorrections,
      correctedSegmentIds: new Set(['seg-1']),
      onSaveCorrection: vi.fn().mockResolvedValue(true),
      onFetchSuggestions: vi
        .fn()
        .mockResolvedValue({ suggestions: [], hasError: false }),
      onRevertCorrection: vi.fn().mockResolvedValue(true),
    });

    const suggestionButton = screen.getByRole('button', { name: '修正候補を表示' });
    expect(suggestionButton).toBeInTheDocument();
    fireEvent.click(suggestionButton);
  });

  it('onRevertCorrection 未指定時は「修正前に戻す」ボタンを表示しない', () => {
    renderReviewPage({
      segments: [correctedSegment],
      displayCorrections,
      correctedSegmentIds: new Set(['seg-1']),
      onSaveCorrection: vi.fn().mockResolvedValue(true),
    });

    expect(
      screen.queryByRole('button', { name: t('segmentEditor.revert') })
    ).not.toBeInTheDocument();
  });

  it('修正済みセグメント表示にアクセシビリティ違反がない (WCAG 2.1 AA)', async () => {
    const { container } = renderReviewPage({
      segments: [correctedSegment],
      displayCorrections,
      correctedSegmentIds: new Set(['seg-1']),
      onSaveCorrection: vi.fn().mockResolvedValue(true),
      onFetchSuggestions: vi
        .fn()
        .mockResolvedValue({ suggestions: [], hasError: false }),
      onRevertCorrection: vi.fn().mockResolvedValue(true),
    });

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });
});

describe('ReviewPage - 完了セッションの読み取り専用化 (Req 2.18, 2.19)', () => {
  // 話者ラベル管理ボタンの表示条件（Segment に speakerLabel がある）を満たすため label を付与。
  const correctedSegment = createCorrectedSegment({ speakerLabel: 'spk_0' });
  const displayCorrections = new Map([
    ['seg-1', { originalText: '修正前テキスト', correctedText: '修正後テキスト' }],
  ]);

  const transcriptionApi = {
    requestDownload: vi.fn(),
  } as unknown as React.ComponentProps<typeof ReviewPage>['transcriptionApi'];

  function renderCompleted(
    overrides: Partial<React.ComponentProps<typeof ReviewPage>> = {},
  ) {
    return renderReviewPage({
      segments: [correctedSegment],
      displayCorrections,
      correctedSegmentIds: new Set(['seg-1']),
      onSaveCorrection: vi.fn().mockResolvedValue(true),
      onFetchSuggestions: vi
        .fn()
        .mockResolvedValue({ suggestions: [], hasError: false }),
      onRevertCorrection: vi.fn().mockResolvedValue(true),
      onAddSpeakerLabel: vi.fn().mockResolvedValue(null),
      onDeleteSpeakerLabel: vi.fn().mockResolvedValue(null),
      transcriptionApi,
      sessionStatus: 'COMPLETED',
      ...overrides,
    });
  }

  it('COMPLETED では編集・話者ラベル管理・候補・修正前に戻す UI を表示しない', () => {
    renderCompleted();

    expect(
      screen.queryByRole('button', { name: t('page.openSpeakerManagerAriaLabel') }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: '修正候補を表示' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: t('segmentEditor.revert') }),
    ).not.toBeInTheDocument();
  });

  it('COMPLETED では読み取り専用の role="status" 通知を表示する', () => {
    renderCompleted();

    expect(
      screen.getByText(t('page.readOnlyNotice')),
    ).toBeInTheDocument();
  });

  it('COMPLETED でも TranscriptionDownload は表示される', () => {
    renderCompleted();

    expect(
      screen.getByRole('button', { name: 'ダウンロード' }),
    ).toBeInTheDocument();
  });

  it('IN_PROGRESS では編集 UI が従来どおり表示される (regression)', () => {
    renderCompleted({ sessionStatus: 'IN_PROGRESS' });

    expect(
      screen.getByRole('button', { name: t('page.openSpeakerManagerAriaLabel') }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '修正候補を表示' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: t('segmentEditor.revert') }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(t('page.readOnlyNotice')),
    ).not.toBeInTheDocument();
  });

  it('完了セッションの読み取り専用表示にアクセシビリティ違反がない (WCAG 2.1 AA)', async () => {
    // TranscriptionDownload は既存の見出し階層（h1→h3）を持ち本機能の対象外のため、
    // 読み取り専用化そのものの a11y を検証する際は描画しない。
    const { container } = renderCompleted({ transcriptionApi: undefined });

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });
});

describe('ReviewPage - 差し戻し修正の保存 (reopen-session-confirmed-segments-locked-fix, Req 3.1, 3.2)', () => {
  const confirmedSegment = createCorrectedSegment({
    segmentId: 'seg-confirmed',
    startTime: 10,
    originalText: '確定済みテキスト',
    consensusStatus: 'CONFIRMED',
    consensusText: '確定済みテキスト',
    speakerLabel: 'spk_0',
  });
  const undecidedSegment = createCorrectedSegment({
    segmentId: 'seg-undecided',
    startTime: 20,
    originalText: '未確定の修正後テキスト',
    consensusStatus: 'UNDECIDED',
    speakerLabel: 'spk_1',
  });
  const displayCorrections = new Map([
    ['seg-confirmed', { originalText: '確定前テキスト', correctedText: '確定済みテキスト' }],
    ['seg-undecided', { originalText: '未確定の修正前テキスト', correctedText: '未確定の修正後テキスト' }],
  ]);

  function renderSession(
    sessionStatus: 'COMPLETED' | 'IN_PROGRESS',
    handlers: { onFetchSuggestions?: ReturnType<typeof vi.fn> } = {},
  ) {
    return renderReviewPage({
      segments: [confirmedSegment, undecidedSegment],
      displayCorrections,
      correctedSegmentIds: new Set(['seg-confirmed', 'seg-undecided']),
      onSaveCorrection: vi.fn().mockResolvedValue(true),
      onFetchSuggestions:
        handlers.onFetchSuggestions ??
        vi.fn().mockResolvedValue({ suggestions: [], hasError: false }),
      onRevertCorrection: vi.fn().mockResolvedValue(true),
      onAddSpeakerLabel: vi.fn().mockResolvedValue(null),
      onDeleteSpeakerLabel: vi.fn().mockResolvedValue(null),
      sessionStatus,
    });
  }

  it('COMPLETED のセッションは読み取り専用で、通知が表示され編集操作がない', async () => {
    const { container } = renderSession('COMPLETED');

    expect(screen.getByText(t('page.readOnlyNotice'))).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: t('segmentEditor.revert') }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: '修正候補を表示' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: i18n.t('review:segmentEditor.speakerLabelWithValue', { label: 'spk_1' }) }),
    ).not.toBeInTheDocument();

    // クリックしても編集モードに入らない
    fireEvent.click(screen.getAllByRole('listitem')[1]);
    expect(screen.queryByRole('textbox', { name: t('segmentEditor.editTextareaAriaLabel') })).not.toBeInTheDocument();

    expect(await axe(container)).toHaveNoViolations();
  });

  it('差し戻しを経ていない IN_PROGRESS では CONFIRMED セグメントが読み取り専用で、UNDECIDED は編集できる', async () => {
    const { container } = renderSession('IN_PROGRESS');

    expect(screen.queryByText(t('page.readOnlyNotice'))).not.toBeInTheDocument();

    const [confirmedRow, undecidedRow] = screen.getAllByRole('listitem');

    // CONFIRMED: 確定テキストを表示するが、話者変更・候補・修正前に戻すは無効
    expect(within(confirmedRow).getByText('確定済みテキスト')).toBeInTheDocument();
    expect(
      within(confirmedRow).queryByRole('button', { name: t('segmentEditor.revert') }),
    ).not.toBeInTheDocument();
    expect(
      within(confirmedRow).queryByRole('button', { name: '修正候補を表示' }),
    ).not.toBeInTheDocument();
    expect(
      within(confirmedRow).queryByRole('button', {
        name: i18n.t('review:segmentEditor.speakerLabelWithValue', { label: 'spk_0' }),
      }),
    ).not.toBeInTheDocument();

    // CONFIRMED: クリックしても編集モードに入らない
    fireEvent.click(confirmedRow);
    expect(screen.queryByRole('textbox', { name: t('segmentEditor.editTextareaAriaLabel') })).not.toBeInTheDocument();

    // UNDECIDED: 編集 UI が従来どおり有効
    expect(
      within(undecidedRow).getByRole('button', { name: t('segmentEditor.revert') }),
    ).toBeInTheDocument();
    expect(
      within(undecidedRow).getByRole('button', { name: '修正候補を表示' }),
    ).toBeInTheDocument();
    expect(
      within(undecidedRow).getByRole('button', {
        name: i18n.t('review:segmentEditor.speakerLabelWithValue', { label: 'spk_1' }),
      }),
    ).toBeInTheDocument();
    fireEvent.click(undecidedRow);
    expect(
      await screen.findByRole('textbox', { name: t('segmentEditor.editTextareaAriaLabel') }),
    ).toBeInTheDocument();

    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('ReviewPage - 差し戻し後のセグメント編集 (reopen-session-confirmed-segments-locked-fix, Req 2.2, 2.3, 2.4)', () => {
  // A reopened segment: consensus cleared -> UNDECIDED and no consensusText.
  const reopenedSegment = createCorrectedSegment({
    segmentId: 'seg-reopened',
    startTime: 10,
    originalText: '差し戻し後のテキスト',
    consensusStatus: 'UNDECIDED',
    speakerLabel: 'A',
  });
  const displayCorrections = new Map([
    ['seg-reopened', { originalText: '元のテキスト', correctedText: '差し戻し後のテキスト' }],
  ]);
  const editTextareaName = () => t('segmentEditor.editTextareaAriaLabel');

  function renderReopened() {
    const onSaveCorrection = vi.fn().mockResolvedValue(true);
    const onFetchSuggestions = vi
      .fn()
      .mockResolvedValue({ suggestions: [], hasError: false });
    const onRevertCorrection = vi.fn().mockResolvedValue(true);
    const utils = renderReviewPage({
      segments: [reopenedSegment],
      displayCorrections,
      correctedSegmentIds: new Set(['seg-reopened']),
      masterSpeakerLabels: ['A', 'B'],
      onSaveCorrection,
      onFetchSuggestions,
      onRevertCorrection,
      onAddSpeakerLabel: vi.fn().mockResolvedValue(null),
      onDeleteSpeakerLabel: vi.fn().mockResolvedValue(null),
      sessionStatus: 'IN_PROGRESS',
    });
    return { ...utils, onSaveCorrection, onFetchSuggestions, onRevertCorrection };
  }

  it('テキスト編集の開始・確定で TEXT Correction が保存される', async () => {
    const { container, onSaveCorrection } = renderReopened();
    expect(screen.queryByText(t('page.readOnlyNotice'))).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('listitem'));
    const textarea = await screen.findByRole('textbox', { name: editTextareaName() });
    fireEvent.change(textarea, { target: { value: '再校閲したテキスト' } });
    fireEvent.click(screen.getByRole('button', { name: t('segmentEditor.confirmEditAriaLabel') }));

    await waitFor(() => {
      expect(onSaveCorrection).toHaveBeenCalledWith(
        expect.objectContaining({
          segmentId: 'seg-reopened',
          correctionType: 'TEXT',
          afterText: '再校閲したテキスト',
        }),
      );
    });
    expect(await axe(container)).toHaveNoViolations();
  });

  it('テキスト編集のキャンセルで編集モードが終了し、Correction は保存されない', async () => {
    const { container, onSaveCorrection } = renderReopened();

    fireEvent.click(screen.getByRole('listitem'));
    await screen.findByRole('textbox', { name: editTextareaName() });
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(screen.getByRole('button', { name: t('segmentEditor.cancelEditAriaLabel') }));

    await waitFor(() => {
      expect(screen.queryByRole('textbox', { name: editTextareaName() })).not.toBeInTheDocument();
    });
    expect(onSaveCorrection).not.toHaveBeenCalled();
  });

  it('話者変更で SPEAKER Correction が保存される', async () => {
    const { container, onSaveCorrection } = renderReopened();

    fireEvent.click(
      screen.getByRole('button', {
        name: i18n.t('review:segmentEditor.speakerLabelWithValue', { label: 'A' }),
      }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: i18n.t('review:speaker.editAriaLabel', { label: 'A' }) }),
    );
    const listbox = screen.getByRole('listbox', { name: t('speaker.selectAriaLabel') });
    fireEvent.click(within(listbox).getByRole('option', { name: 'B' }));

    await waitFor(() => {
      expect(onSaveCorrection).toHaveBeenCalledWith(
        expect.objectContaining({
          segmentId: 'seg-reopened',
          correctionType: 'SPEAKER',
          beforeSpeaker: 'A',
          afterSpeaker: 'B',
        }),
      );
    });
    expect(await axe(container)).toHaveNoViolations();
  });

  it('修正候補ボタンと修正前に戻すが有効で、操作が呼び出される', async () => {
    const { container, onFetchSuggestions, onRevertCorrection } = renderReopened();
    // Audit before the suggestion popup opens (the popup is rendered inside role="list").
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.click(screen.getByRole('button', { name: '修正候補を表示' }));
    await waitFor(() => {
      expect(onFetchSuggestions).toHaveBeenCalledWith('seg-reopened', '差し戻し後のテキスト');
    });

    fireEvent.click(screen.getByRole('button', { name: t('segmentEditor.revert') }));
    await waitFor(() => {
      expect(onRevertCorrection).toHaveBeenCalledWith('seg-reopened');
    });
  });

  it('ホバーで修正候補が自動取得される', async () => {
    const { container, onFetchSuggestions } = renderReopened();
    // Hover auto-show is off by default; turn it on via the page toggle.
    fireEvent.click(screen.getByRole('checkbox', { name: t('page.pressButtonToShowSuggestions') }));
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.mouseEnter(screen.getByRole('listitem'));
    await waitFor(
      () => {
        expect(onFetchSuggestions).toHaveBeenCalledWith('seg-reopened', '差し戻し後のテキスト');
      },
      { timeout: 2000 },
    );
  });
});

describe('ReviewPage - 話者プルダウンのマスタラベル反映 (speaker-dropdown-master-labels-fix)', () => {
  const speakerSegment = createCorrectedSegment({ speakerLabel: 'A' });
  const speakerSegmentButtonName = () =>
    i18n.t('review:segmentEditor.speakerLabelWithValue', { label: 'A' });

  function renderWithMaster(
    masterSpeakerLabels: string[],
    overrides: Partial<React.ComponentProps<typeof ReviewPage>> = {},
  ) {
    const props: React.ComponentProps<typeof ReviewPage> = {
      segments: [speakerSegment],
      mediaUrl: null,
      sessionId: 'session-1',
      sessionName: 'テストセッション',
      userRole: 'ADMIN',
      onSaveCorrection: vi.fn().mockResolvedValue(true),
      onAddSpeakerLabel: vi.fn().mockResolvedValue(null),
      onDeleteSpeakerLabel: vi.fn().mockResolvedValue(null),
      masterSpeakerLabels,
      ...overrides,
    };
    const utils = render(
      <MemoryRouter>
        <ReviewPage {...props} />
      </MemoryRouter>,
    );
    return {
      ...utils,
      rerenderWith: (next: Partial<React.ComponentProps<typeof ReviewPage>>) =>
        utils.rerender(
          <MemoryRouter>
            <ReviewPage {...props} {...next} />
          </MemoryRouter>,
        ),
    };
  }

  function openSpeakerDropdown() {
    fireEvent.click(screen.getByRole('button', { name: speakerSegmentButtonName() }));
    fireEvent.click(
      screen.getByRole('button', {
        name: i18n.t('review:speaker.editAriaLabel', { label: 'A' }),
      }),
    );
    return screen.getByRole('listbox', { name: t('speaker.selectAriaLabel') });
  }

  it('マスタ上の未割り当てラベルがセグメントの話者プルダウンに表示される (Req 2.1, 2.2)', () => {
    renderWithMaster(['A', 'B']);
    const listbox = openSpeakerDropdown();
    const options = within(listbox)
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(options).toEqual(['A', 'B']);
  });

  it('マスタから削除したラベルは再描画でプルダウンから消える (Req 2.4)', () => {
    const { rerenderWith } = renderWithMaster(['A', 'B']);
    expect(
      within(openSpeakerDropdown()).getByRole('option', { name: 'B' }),
    ).toBeInTheDocument();

    rerenderWith({ masterSpeakerLabels: ['A'] });
    const listbox = screen.getByRole('listbox', { name: t('speaker.selectAriaLabel') });
    expect(within(listbox).queryByRole('option', { name: 'B' })).not.toBeInTheDocument();
    expect(within(listbox).getByRole('option', { name: 'A' })).toBeInTheDocument();
  });

  it('COMPLETED セッションでは話者編集 UI を表示しない (Req 3.4)', () => {
    renderWithMaster(['A', 'B'], { sessionStatus: 'COMPLETED' });
    expect(
      screen.queryByRole('button', { name: speakerSegmentButtonName() }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', {
        name: i18n.t('review:speaker.editAriaLabel', { label: 'A' }),
      }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    // 話者ラベルは読み取り専用の表示として残る
    expect(screen.getByLabelText(speakerSegmentButtonName())).toBeInTheDocument();
  });
});

describe('ReviewPage - Transcription 削除', () => {
  it('削除を確定すると onTranscriptionDeleted が呼ばれる', async () => {
    const onTranscriptionDeleted = vi.fn();
    const deletionApi = {
      deleteTranscription: vi
        .fn()
        .mockResolvedValue({ ok: true, value: { message: 'deleted' } }),
      deleteMediaFile: vi.fn(),
    } as unknown as DeletionApi;

    renderReviewPage({ deletionApi, onTranscriptionDeleted });

    // ツールバーの削除ボタンでダイアログを開く
    fireEvent.click(screen.getByRole('button', { name: t('page.deleteTranscriptionAriaLabel') }));

    // ダイアログ内の「削除する」で確定
    fireEvent.click(screen.getByRole('button', { name: '削除する' }));

    await waitFor(() => {
      expect(deletionApi.deleteTranscription).toHaveBeenCalledWith('session-1');
      expect(onTranscriptionDeleted).toHaveBeenCalledTimes(1);
    });
  });

  it('削除が失敗した場合は onTranscriptionDeleted を呼ばない', async () => {
    const onTranscriptionDeleted = vi.fn();
    const deletionApi = {
      deleteTranscription: vi
        .fn()
        .mockResolvedValue({ ok: false, error: { code: 'INTERNAL_ERROR', message: '削除に失敗' } }),
      deleteMediaFile: vi.fn(),
    } as unknown as DeletionApi;

    renderReviewPage({ deletionApi, onTranscriptionDeleted });

    fireEvent.click(screen.getByRole('button', { name: t('page.deleteTranscriptionAriaLabel') }));
    fireEvent.click(screen.getByRole('button', { name: '削除する' }));

    await waitFor(() => {
      expect(deletionApi.deleteTranscription).toHaveBeenCalledWith('session-1');
    });
    expect(onTranscriptionDeleted).not.toHaveBeenCalled();
  });
});

describe('ReviewPage - セッション名編集', () => {
  it('onRenameSession 未指定時はセッション名を静的表示する', () => {
    renderReviewPage({ sessionName: '静的セッション名' });

    expect(screen.getByText('静的セッション名')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'セッション名を編集' })
    ).not.toBeInTheDocument();
  });

  it('onRenameSession 指定時は編集 UI を表示し trim 済みの名前で保存する', async () => {
    const onRenameSession = vi.fn().mockResolvedValue(null);

    renderReviewPage({
      sessionName: '旧セッション名',
      onRenameSession,
    });

    fireEvent.click(screen.getByRole('button', { name: 'セッション名を編集' }));
    const input = screen.getByRole('textbox', { name: 'セッション名' });
    fireEvent.change(input, { target: { value: '  新セッション名  ' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => {
      expect(onRenameSession).toHaveBeenCalledWith('新セッション名');
    });
  });

  it('名前提案ボタンで候補を入力欄にセットする', async () => {
    const onRequestNameSuggestion = vi.fn().mockResolvedValue({
      suggestion: '提案名',
      hasExternalApiError: false,
    });

    renderReviewPage({
      sessionName: '旧セッション名',
      onRenameSession: vi.fn().mockResolvedValue(null),
      onRequestNameSuggestion,
    });

    fireEvent.click(screen.getByRole('button', { name: 'セッション名を編集' }));
    fireEvent.click(
      screen.getByRole('button', {
        name: 'トランスクリプションから名前を提案',
      })
    );

    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: 'セッション名' })).toHaveValue(
        '提案名'
      );
    });
  });

  it('セッション名編集 UI にアクセシビリティ違反がない (WCAG 2.1 AA)', async () => {
    const { container } = renderReviewPage({
      sessionName: 'アクセシブルなセッション名',
      onRenameSession: vi.fn().mockResolvedValue(null),
      onRequestNameSuggestion: vi
        .fn()
        .mockResolvedValue({ suggestion: '提案名', hasExternalApiError: false }),
    });

    fireEvent.click(screen.getByRole('button', { name: 'セッション名を編集' }));

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });
});

describe('ReviewPage - キーボード操作の全配線（校閲効率化）', () => {
  function makeSegments(): Segment[] {
    return [
      {
        segmentId: 's1',
        sessionId: 'session-1',
        startTime: 0,
        endTime: 2,
        originalText: 'セグメント1',
        consensusStatus: 'UNDECIDED',
      },
      {
        segmentId: 's2',
        sessionId: 'session-1',
        startTime: 2,
        endTime: 4,
        originalText: 'セグメント2',
        consensusStatus: 'UNDECIDED',
      },
      {
        segmentId: 's3',
        sessionId: 'session-1',
        startTime: 4,
        endTime: 6,
        originalText: 'セグメント3',
        consensusStatus: 'UNDECIDED',
      },
    ];
  }

  function renderForKeyboard(
    overrides: Partial<React.ComponentProps<typeof ReviewPage>> = {},
  ) {
    return renderReviewPage({
      segments: makeSegments(),
      onSaveCorrection: vi.fn().mockResolvedValue(true),
      onFetchSuggestions: vi
        .fn()
        .mockResolvedValue({ suggestions: [], hasError: false }),
      ...overrides,
    });
  }

  it('Tab でフォーカスが先頭→次へ進み、Shift+Tab で戻る', () => {
    renderForKeyboard();

    // 初期はフォーカス無し。Tab で先頭 s1 にフォーカス。
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(
      document.querySelector('[data-segment-id="s1"]')
    ).toHaveClass('ring-indigo-400');

    // 次の Tab で s2。
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(
      document.querySelector('[data-segment-id="s2"]')
    ).toHaveClass('ring-indigo-400');

    // Shift+Tab で s1 に戻る。
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(
      document.querySelector('[data-segment-id="s1"]')
    ).toHaveClass('ring-indigo-400');
  });

  it('Enter でフォーカス中セグメントの編集が開始する', () => {
    renderForKeyboard();

    fireEvent.keyDown(document, { key: 'Tab' }); // s1 にフォーカス
    fireEvent.keyDown(document, { key: 'Enter' });

    // 編集モードの textarea が出現する
    expect(
      screen.getByRole('textbox', { name: t('segmentEditor.editTextareaAriaLabel') })
    ).toBeInTheDocument();
  });

  it('未修正のみ移動トグル ON 時、Tab は修正済みを飛ばす', () => {
    renderForKeyboard({ correctedSegmentIds: new Set(['s1', 's2']) });

    // トグルを ON にする
    fireEvent.click(
      screen.getByRole('checkbox', {
        name: t('page.uncorrectedNavOnlyAriaLabel'),
      })
    );

    // 未修正は s3 のみ。Tab で s1/s2 を飛ばして s3 にフォーカス。
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(
      document.querySelector('[data-segment-id="s3"]')
    ).toHaveClass('ring-indigo-400');
  });

  it('COMPLETED セッションでは Enter で編集が開始しない（移動は可能）', () => {
    renderForKeyboard({ sessionStatus: 'COMPLETED' });

    fireEvent.keyDown(document, { key: 'Tab' }); // 移動は許可
    expect(
      document.querySelector('[data-segment-id="s1"]')
    ).toHaveClass('ring-indigo-400');

    fireEvent.keyDown(document, { key: 'Enter' });
    expect(
      screen.queryByRole('textbox', {
        name: t('segmentEditor.editTextareaAriaLabel'),
      })
    ).not.toBeInTheDocument();
  });
});

describe('ReviewPage - 校閲進捗バー', () => {
  function makeSegments(): Segment[] {
    return [
      {
        segmentId: 's1',
        sessionId: 'session-1',
        startTime: 0,
        endTime: 2,
        originalText: 'セグメント1',
        consensusStatus: 'UNDECIDED',
      },
      {
        segmentId: 's2',
        sessionId: 'session-1',
        startTime: 2,
        endTime: 4,
        originalText: 'セグメント2',
        consensusStatus: 'UNDECIDED',
      },
    ];
  }

  it('修正済み件数に応じた進捗を表示する', () => {
    renderReviewPage({
      segments: makeSegments(),
      correctedSegmentIds: new Set(['s1']),
      onSaveCorrection: vi.fn().mockResolvedValue(true),
    });

    const bar = screen.getByRole('progressbar', {
      name: t('progress.ariaLabel'),
    });
    expect(bar).toHaveAttribute('aria-valuenow', '50');
  });
});

describe('ReviewPage - 画面内テキストパネル', () => {
  const panelTitle = () => i18n.t('screenText:panel.title');
  const makeScreenTextApi = () =>
    ({
      getSessionScreenText: vi.fn().mockResolvedValue({
        ok: true,
        value: { data: { status: 'COMPLETED', ocrEnabled: true, lines: [] } },
      }),
      startExtraction: vi.fn(),
    }) as unknown as import('../services/screen-text-api').ScreenTextApi;

  it('動画で screenTextApi があるとパネルを表示し、取得する', async () => {
    const api = makeScreenTextApi();
    renderReviewPage({
      mediaUrl: 'https://example.com/v.mp4',
      mediaType: 'video',
      screenTextApi: api,
    });
    expect(await screen.findByRole('heading', { name: panelTitle() })).toBeInTheDocument();
    await waitFor(() => expect(api.getSessionScreenText).toHaveBeenCalledWith('session-1'));
  });

  it('音声ではパネルを表示せず、取得もしない', () => {
    const api = makeScreenTextApi();
    renderReviewPage({
      mediaUrl: 'https://example.com/a.mp3',
      mediaType: 'audio',
      screenTextApi: api,
    });
    expect(screen.queryByRole('heading', { name: panelTitle() })).not.toBeInTheDocument();
    expect(api.getSessionScreenText).not.toHaveBeenCalled();
  });

  it('screenTextApi がなければ動画でもパネルを表示しない', () => {
    renderReviewPage({ mediaUrl: 'https://example.com/v.mp4', mediaType: 'video' });
    expect(screen.queryByRole('heading', { name: panelTitle() })).not.toBeInTheDocument();
  });
});

describe('ReviewPage - 上下分割レイアウト', () => {
  it('画面内テキストと用語候補を再生エリアの右に並べ、文字起こしの領域を押し出さない', () => {
    renderReviewPage({ mediaUrl: 'https://example.com/v.mp4', mediaType: 'video' });
    fireEvent.click(screen.getByRole('button', { name: i18n.t('review:page.switchToVerticalLayoutAriaLabel') }));
    const mediaPanel = screen.getByLabelText(i18n.t('review:page.mediaPanelAriaLabel'));
    // 画面内テキストや用語候補で伸びても、パネル内でスクロールする
    expect(mediaPanel).toHaveClass('shrink-0');
    // 再生エリアの右に並べ、その高さの中だけでスクロールする（パネルの高さを伸ばさない）
    expect(screen.getByTestId('media-extras')).toHaveClass('absolute', 'inset-y-0', 'right-0', 'w-1/2', 'overflow-auto');
    const transcriptionPanel = screen.getByLabelText(i18n.t('review:page.transcriptionPanelAriaLabel'));
    expect(transcriptionPanel).toHaveClass('flex-1', 'min-h-0');
  });

  it('左右分割では、追加領域は独自にスクロールしない', () => {
    renderReviewPage({ mediaUrl: 'https://example.com/v.mp4', mediaType: 'video' });
    expect(screen.getByTestId('media-extras')).not.toHaveClass('overflow-auto');
  });
});

describe('ReviewPage - 用語候補パネル', () => {
  const termsTitle = () => i18n.t('glossary:terms.title');
  const makeGlossaryApi = () =>
    ({
      listScreenTerms: vi.fn().mockResolvedValue({
        ok: true,
        value: { data: { eligibleTeams: [], terms: [] } },
      }),
      actOnScreenTerm: vi.fn(),
    }) as unknown as import('../services/glossary-api').GlossaryApi;
  const video = { mediaUrl: 'https://example.com/v.mp4', mediaType: 'video' as const };

  it('TeamLeader 以上の動画では、用語候補を表示し、開いたときだけ取得する', async () => {
    const api = makeGlossaryApi();
    renderReviewPage({ ...video, glossaryApi: api, userRole: 'TEAM_LEADER' });
    const summary = screen.getByText(termsTitle(), { selector: 'summary' });
    expect(api.listScreenTerms).not.toHaveBeenCalled();
    fireEvent.click(summary);
    await waitFor(() => expect(api.listScreenTerms).toHaveBeenCalledWith('session-1'));
  });

  it('Reviewer には表示せず、取得もしない', () => {
    const api = makeGlossaryApi();
    renderReviewPage({ ...video, glossaryApi: api, userRole: 'REVIEWER' });
    expect(screen.queryByText(termsTitle(), { selector: 'summary' })).not.toBeInTheDocument();
    expect(api.listScreenTerms).not.toHaveBeenCalled();
  });

  it('音声や、glossaryApi がないときは表示しない', () => {
    renderReviewPage({
      mediaUrl: 'https://example.com/a.mp3',
      mediaType: 'audio',
      glossaryApi: makeGlossaryApi(),
      userRole: 'ADMIN',
    });
    expect(screen.queryByText(termsTitle(), { selector: 'summary' })).not.toBeInTheDocument();
    renderReviewPage({ ...video, userRole: 'ADMIN' });
    expect(screen.queryByText(termsTitle(), { selector: 'summary' })).not.toBeInTheDocument();
  });
});

describe('ReviewPage - 初回メディアURL取得失敗・メディア削除済みの表示 (保全)', () => {
  it('mediaUnavailableReason があれば理由を alert で表示し、プレイヤーは表示しない', async () => {
    const reason = t('mediaUrlError.forbidden');
    const { container } = renderReviewPage({ mediaUrl: null, mediaUnavailableReason: reason });
    expect(screen.getByRole('alert')).toHaveTextContent(reason);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('404 相当の理由も alert で表示される', () => {
    const reason = t('mediaUrlError.notFound');
    renderReviewPage({ mediaUrl: null, mediaUnavailableReason: reason });
    expect(screen.getByRole('alert')).toHaveTextContent(reason);
  });

  it('メディア削除済みのときは削除済み通知を表示し、取得失敗の理由は表示しない', async () => {
    const { container } = renderReviewPage({
      mediaUrl: null,
      isMediaDeleted: true,
      mediaUnavailableReason: t('mediaUrlError.notFound'),
    });
    expect(screen.getByText(t('page.mediaDeletedNotice'))).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('ReviewPage - セグメント削除', () => {
  const makeSegments = (): Segment[] => [
    createCorrectedSegment({ segmentId: 'seg-1', startTime: 1, originalText: 'えーと' }),
    createCorrectedSegment({ segmentId: 'seg-2', startTime: 2, originalText: '本文です' }),
    createCorrectedSegment({ segmentId: 'seg-3', startTime: 3, originalText: 'あのー' }),
  ];
  const deleteLabel = 'このセグメントを削除';
  const progressText = (done: number, total: number, percent: number) =>
    i18n.t('review:progress.label', { done, total, percent });

  it('削除ボタンで onDeleteSegments がそのセグメントIDで呼ばれる', async () => {
    const onDeleteSegments = vi.fn().mockResolvedValue({ failedIds: [] });
    renderReviewPage({
      segments: makeSegments(),
      onSaveCorrection: vi.fn().mockResolvedValue(true),
      onDeleteSegments,
    });

    fireEvent.click(screen.getAllByRole('button', { name: deleteLabel })[0]);

    await waitFor(() => expect(onDeleteSegments).toHaveBeenCalledWith(['seg-1']));
  });

  it('onDeleteSegments が無いときは削除ボタンを表示しない', () => {
    renderReviewPage({
      segments: makeSegments(),
      onSaveCorrection: vi.fn().mockResolvedValue(true),
    });

    expect(screen.queryByRole('button', { name: deleteLabel })).not.toBeInTheDocument();
  });

  it('削除に失敗したらエラーを表示する', async () => {
    const onDeleteSegments = vi.fn().mockResolvedValue({ failedIds: ['seg-1'] });
    renderReviewPage({
      segments: makeSegments(),
      onSaveCorrection: vi.fn().mockResolvedValue(true),
      onDeleteSegments,
    });

    fireEvent.click(screen.getAllByRole('button', { name: deleteLabel })[0]);

    expect(await screen.findByRole('alert')).toHaveTextContent(t('page.deleteSegmentError'));
  });

  it('自分が削除したセグメントは既定で非表示になり、トグルで確定待ちとして再表示される', async () => {
    const onUndoDeleteSegment = vi.fn().mockResolvedValue(true);
    renderReviewPage({
      segments: makeSegments(),
      pendingDeletedSegmentIds: new Set(['seg-1']),
      onSaveCorrection: vi.fn().mockResolvedValue(true),
      onDeleteSegments: vi.fn().mockResolvedValue({ failedIds: [] }),
      onUndoDeleteSegment,
    });

    // 既定: 削除したセグメントは出ない
    expect(screen.queryByText('えーと')).not.toBeInTheDocument();
    expect(screen.getByText('本文です')).toBeInTheDocument();

    // トグル: 削除済みの件数つきで表示され、オンにすると薄く表示される
    fireEvent.click(screen.getByRole('checkbox', { name: t('page.showDeletedAriaLabel') }));
    expect(screen.getByText('えーと')).toBeInTheDocument();
    expect(screen.getByText(t('segmentEditor.deletedPendingLabel'))).toBeInTheDocument();

    // 削除の取り消し
    fireEvent.click(screen.getByRole('button', { name: t('segmentEditor.undoDeleteAriaLabel') }));
    await waitFor(() => expect(onUndoDeleteSegment).toHaveBeenCalledWith('seg-1'));
  });

  it('取り消しに失敗したらエラーを表示する', async () => {
    renderReviewPage({
      segments: makeSegments(),
      pendingDeletedSegmentIds: new Set(['seg-1']),
      onSaveCorrection: vi.fn().mockResolvedValue(true),
      onDeleteSegments: vi.fn(),
      onUndoDeleteSegment: vi.fn().mockResolvedValue(false),
    });

    fireEvent.click(screen.getByRole('checkbox', { name: t('page.showDeletedAriaLabel') }));
    fireEvent.click(screen.getByRole('button', { name: t('segmentEditor.undoDeleteAriaLabel') }));

    expect(await screen.findByRole('alert')).toHaveTextContent(t('page.undoDeleteError'));
  });

  it('Consensus で削除が確定したセグメントは既定で非表示、トグルで確定済みとして表示される', () => {
    renderReviewPage({
      segments: [
        ...makeSegments().slice(1),
        createCorrectedSegment({
          segmentId: 'seg-del',
          startTime: 0,
          originalText: '確定削除',
          consensusStatus: 'CONFIRMED',
          deleted: true,
        }),
      ],
    });

    expect(screen.queryByText('確定削除')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox', { name: t('page.showDeletedAriaLabel') }));
    expect(screen.getByText('確定削除')).toBeInTheDocument();
    expect(screen.getByText(t('segmentEditor.deletedConfirmedLabel'))).toBeInTheDocument();
  });

  it('削除済みが無いときはトグルを表示しない', () => {
    renderReviewPage({ segments: makeSegments() });

    expect(
      screen.queryByRole('checkbox', { name: t('page.showDeletedAriaLabel') })
    ).not.toBeInTheDocument();
  });

  it('進捗: 確定削除は対象外、自分の削除は校閲済みに数える', () => {
    renderReviewPage({
      segments: [
        ...makeSegments(),
        createCorrectedSegment({
          segmentId: 'seg-del',
          startTime: 9,
          originalText: '確定削除',
          consensusStatus: 'CONFIRMED',
          deleted: true,
        }),
      ],
      pendingDeletedSegmentIds: new Set(['seg-1']),
    });

    // 対象は seg-1〜3 の3件（確定削除は除外）。seg-1 は自分の削除で校閲済み。
    expect(screen.getByText(progressText(1, 3, 33))).toBeInTheDocument();
  });

  it('削除済みの行を含めても a11y 違反がない', async () => {
    const { container } = renderReviewPage({
      segments: makeSegments(),
      pendingDeletedSegmentIds: new Set(['seg-1']),
      onSaveCorrection: vi.fn().mockResolvedValue(true),
      onDeleteSegments: vi.fn(),
      onUndoDeleteSegment: vi.fn(),
    });

    fireEvent.click(screen.getByRole('checkbox', { name: t('page.showDeletedAriaLabel') }));

    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('ReviewPage - 複数選択と一括削除', () => {
  const makeSegments = (): Segment[] => [
    createCorrectedSegment({ segmentId: 'seg-1', startTime: 1, originalText: 'えーと' }),
    createCorrectedSegment({ segmentId: 'seg-2', startTime: 2, originalText: '本文です' }),
    createCorrectedSegment({ segmentId: 'seg-3', startTime: 3, originalText: 'あのー' }),
    createCorrectedSegment({
      segmentId: 'seg-4',
      startTime: 4,
      originalText: '確定済み',
      consensusStatus: 'CONFIRMED',
    }),
  ];
  const selectLabel = 'このセグメントを選択';
  const bulkDeleteLabel = '選択したセグメントを削除';

  it('選択したセグメントを表示順でまとめて onDeleteSegments に渡す', async () => {
    const onDeleteSegments = vi.fn().mockResolvedValue({ failedIds: [] });
    renderReviewPage({
      segments: makeSegments(),
      onSaveCorrection: vi.fn().mockResolvedValue(true),
      onDeleteSegments,
    });

    const boxes = screen.getAllByRole('checkbox', { name: selectLabel });
    // 確定済み（seg-4）は選択できない
    expect(boxes).toHaveLength(3);

    fireEvent.click(boxes[2]);
    fireEvent.click(boxes[0]);
    expect(screen.getByText('2 件選択中')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: bulkDeleteLabel }));

    await waitFor(() => expect(onDeleteSegments).toHaveBeenCalledWith(['seg-1', 'seg-3']));
  });

  it('Shift+クリックで範囲選択できる', () => {
    renderReviewPage({
      segments: makeSegments(),
      onSaveCorrection: vi.fn().mockResolvedValue(true),
      onDeleteSegments: vi.fn(),
    });

    const boxes = screen.getAllByRole('checkbox', { name: selectLabel });
    fireEvent.click(boxes[0]);
    fireEvent.click(boxes[2], { shiftKey: true });

    expect(screen.getByText('3 件選択中')).toBeInTheDocument();
  });

  it('一部失敗したら失敗件数を表示し、失敗した行だけ選択に残す', async () => {
    const onDeleteSegments = vi.fn().mockResolvedValue({ failedIds: ['seg-3'] });
    renderReviewPage({
      segments: makeSegments(),
      onSaveCorrection: vi.fn().mockResolvedValue(true),
      onDeleteSegments,
    });

    const boxes = screen.getAllByRole('checkbox', { name: selectLabel });
    fireEvent.click(boxes[0]);
    fireEvent.click(boxes[2]);
    fireEvent.click(screen.getByRole('button', { name: bulkDeleteLabel }));

    expect(await screen.findByText('1 件選択中')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('1 件の削除に失敗しました');

    // 失敗分だけ再試行できる
    onDeleteSegments.mockResolvedValueOnce({ failedIds: [] });
    fireEvent.click(screen.getByRole('button', { name: bulkDeleteLabel }));
    await waitFor(() => expect(onDeleteSegments).toHaveBeenLastCalledWith(['seg-3']));
  });

  it('選択を解除できる', () => {
    renderReviewPage({
      segments: makeSegments(),
      onSaveCorrection: vi.fn().mockResolvedValue(true),
      onDeleteSegments: vi.fn(),
    });

    fireEvent.click(screen.getAllByRole('checkbox', { name: selectLabel })[0]);
    fireEvent.click(screen.getByRole('button', { name: '選択を解除' }));

    expect(screen.queryByText(/件選択中/)).not.toBeInTheDocument();
  });

  it('onDeleteSegments が無い、または読み取り専用のときはチェックボックスを出さない', () => {
    const { unmount } = renderReviewPage({
      segments: makeSegments(),
      onSaveCorrection: vi.fn().mockResolvedValue(true),
    });
    expect(screen.queryByRole('checkbox', { name: selectLabel })).not.toBeInTheDocument();
    unmount();

    renderReviewPage({
      segments: makeSegments(),
      sessionStatus: 'COMPLETED',
      onSaveCorrection: vi.fn().mockResolvedValue(true),
      onDeleteSegments: vi.fn(),
    });
    expect(screen.queryByRole('checkbox', { name: selectLabel })).not.toBeInTheDocument();
  });

  it('一括操作バーを含めても a11y 違反がない', async () => {
    const { container } = renderReviewPage({
      segments: makeSegments(),
      onSaveCorrection: vi.fn().mockResolvedValue(true),
      onDeleteSegments: vi.fn(),
    });

    fireEvent.click(screen.getAllByRole('checkbox', { name: selectLabel })[0]);

    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('ReviewPage - 確定した削除の復元', () => {
  const confirmedDeleted = createCorrectedSegment({
    segmentId: 'seg-del',
    startTime: 1,
    originalText: 'えーと',
    consensusStatus: 'CONFIRMED',
    deleted: true,
  });
  const normal = createCorrectedSegment({ segmentId: 'seg-2', startTime: 2, originalText: '本文' });
  const restoreLabel = '削除を復元';

  const showDeleted = () =>
    fireEvent.click(screen.getByRole('checkbox', { name: t('page.showDeletedAriaLabel') }));

  it('ADMIN には復元ボタンが表示され、押すと onRestoreSegment が呼ばれる', async () => {
    const onRestoreSegment = vi.fn().mockResolvedValue(true);
    renderReviewPage({
      segments: [confirmedDeleted, normal],
      userRole: 'ADMIN',
      onRestoreSegment,
    });

    showDeleted();
    fireEvent.click(screen.getByRole('button', { name: restoreLabel }));

    await waitFor(() => expect(onRestoreSegment).toHaveBeenCalledWith('seg-del'));
  });

  it('TEAM_LEADER にも復元ボタンが表示される', () => {
    renderReviewPage({
      segments: [confirmedDeleted, normal],
      userRole: 'TEAM_LEADER',
      onRestoreSegment: vi.fn(),
    });

    showDeleted();
    expect(screen.getByRole('button', { name: restoreLabel })).toBeInTheDocument();
  });

  it('REVIEWER には復元ボタンを表示しない（確定済みの削除として見えるだけ）', () => {
    renderReviewPage({
      segments: [confirmedDeleted, normal],
      userRole: 'REVIEWER',
      onRestoreSegment: vi.fn(),
    });

    showDeleted();
    expect(screen.getByText(t('segmentEditor.deletedConfirmedLabel'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: restoreLabel })).not.toBeInTheDocument();
  });

  it('完了セッション（読み取り専用）では復元できない', () => {
    renderReviewPage({
      segments: [confirmedDeleted, normal],
      userRole: 'ADMIN',
      sessionStatus: 'COMPLETED',
      onRestoreSegment: vi.fn(),
    });

    showDeleted();
    expect(screen.queryByRole('button', { name: restoreLabel })).not.toBeInTheDocument();
  });

  it('復元に失敗したらエラーを表示する', async () => {
    renderReviewPage({
      segments: [confirmedDeleted, normal],
      userRole: 'ADMIN',
      onRestoreSegment: vi.fn().mockResolvedValue(false),
    });

    showDeleted();
    fireEvent.click(screen.getByRole('button', { name: restoreLabel }));

    expect(await screen.findByRole('alert')).toHaveTextContent(t('page.restoreSegmentError'));
  });
});

describe('ReviewPage - フィラー検出', () => {
  const makeSegments = (): Segment[] => [
    createCorrectedSegment({ segmentId: 'seg-1', startTime: 1, originalText: 'えーと' }),
    createCorrectedSegment({ segmentId: 'seg-2', startTime: 2, originalText: '本文です' }),
    createCorrectedSegment({ segmentId: 'seg-3', startTime: 3, originalText: 'あのー' }),
  ];
  const detectLabel = 'フィラー（えーと等）だけのセグメントを検出する';

  const fillerApi = (...data: Array<Partial<{
    candidates: string[];
    complete: boolean;
    totalChunks: number;
    resolvedChunks: number;
  }>>) => {
    const detectFillers = vi.fn();
    data.forEach((d) =>
      detectFillers.mockResolvedValueOnce({
        ok: true,
        value: {
          data: { candidates: [], complete: true, totalChunks: 1, resolvedChunks: 1, ...d },
        },
      })
    );
    return { detectFillers } as unknown as FillerDetectionApi;
  };

  const baseProps = () => ({
    segments: makeSegments(),
    onSaveCorrection: vi.fn().mockResolvedValue(true),
  });

  it('API が無い、または削除が使えないときは検出ボタンを表示しない', () => {
    const { unmount } = renderReviewPage({
      ...baseProps(),
      onDeleteSegments: vi.fn(),
    });
    expect(screen.queryByRole('button', { name: detectLabel })).not.toBeInTheDocument();
    unmount();

    renderReviewPage({ ...baseProps(), fillerDetectionApi: fillerApi({}) });
    expect(screen.queryByRole('button', { name: detectLabel })).not.toBeInTheDocument();
  });

  it('完了セッション（読み取り専用）では検出ボタンを表示しない', () => {
    renderReviewPage({
      ...baseProps(),
      sessionStatus: 'COMPLETED',
      onDeleteSegments: vi.fn(),
      fillerDetectionApi: fillerApi({}),
    });

    expect(screen.queryByRole('button', { name: detectLabel })).not.toBeInTheDocument();
  });

  it('検出すると候補がチェック済みで並ぶ', async () => {
    renderReviewPage({
      ...baseProps(),
      onDeleteSegments: vi.fn(),
      fillerDetectionApi: fillerApi({ candidates: ['seg-1', 'seg-3'] }),
    });

    fireEvent.click(screen.getByRole('button', { name: detectLabel }));

    const panel = await screen.findByRole('region', { name: t('filler.panelAriaLabel') });
    const boxes = within(panel).getAllByRole('checkbox', { name: t('filler.selectCandidateAriaLabel') });
    expect(boxes).toHaveLength(2);
    boxes.forEach((box) => expect(box).toBeChecked());
    expect(within(panel).getByText('えーと')).toBeInTheDocument();
    expect(within(panel).getByText('あのー')).toBeInTheDocument();
    expect(within(panel).queryByText('本文です')).not.toBeInTheDocument();
  });

  it('チェックを外した候補を除いて、選択分だけ削除する', async () => {
    const onDeleteSegments = vi.fn().mockResolvedValue({ failedIds: [] });
    renderReviewPage({
      ...baseProps(),
      onDeleteSegments,
      fillerDetectionApi: fillerApi({ candidates: ['seg-1', 'seg-3'] }),
    });

    fireEvent.click(screen.getByRole('button', { name: detectLabel }));
    const panel = await screen.findByRole('region', { name: t('filler.panelAriaLabel') });

    // seg-1 のチェックを外す
    fireEvent.click(
      within(panel).getAllByRole('checkbox', { name: t('filler.selectCandidateAriaLabel') })[0]
    );
    expect(within(panel).getByText('1 件を選択中')).toBeInTheDocument();

    fireEvent.click(within(panel).getByRole('button', { name: t('filler.deleteCheckedAriaLabel') }));

    await waitFor(() => expect(onDeleteSegments).toHaveBeenCalledWith(['seg-3']));
  });

  it('削除に失敗した件数を表示する', async () => {
    renderReviewPage({
      ...baseProps(),
      onDeleteSegments: vi.fn().mockResolvedValue({ failedIds: ['seg-1'] }),
      fillerDetectionApi: fillerApi({ candidates: ['seg-1'] }),
    });

    fireEvent.click(screen.getByRole('button', { name: detectLabel }));
    const panel = await screen.findByRole('region', { name: t('filler.panelAriaLabel') });
    fireEvent.click(within(panel).getByRole('button', { name: t('filler.deleteCheckedAriaLabel') }));

    expect(await within(panel).findByRole('alert')).toHaveTextContent('1 件の削除に失敗しました');
  });

  it('すでに自分が削除した・確定済みのセグメントは候補に出さない', async () => {
    renderReviewPage({
      ...baseProps(),
      segments: [
        ...makeSegments().slice(0, 1),
        createCorrectedSegment({
          segmentId: 'seg-3',
          startTime: 3,
          originalText: 'あのー',
          consensusStatus: 'CONFIRMED',
        }),
      ],
      pendingDeletedSegmentIds: new Set(['seg-1']),
      onDeleteSegments: vi.fn(),
      fillerDetectionApi: fillerApi({ candidates: ['seg-1', 'seg-3'] }),
    });

    fireEvent.click(screen.getByRole('button', { name: detectLabel }));

    const panel = await screen.findByRole('region', { name: t('filler.panelAriaLabel') });
    expect(within(panel).getByText(t('filler.noCandidates'))).toBeInTheDocument();
  });

  it('途中結果なら続けて検出し、最終結果を表示する', async () => {
    const api = fillerApi(
      { candidates: ['seg-1'], complete: false, totalChunks: 2, resolvedChunks: 1 },
      { candidates: ['seg-1', 'seg-3'], complete: true, totalChunks: 2, resolvedChunks: 2 }
    );
    renderReviewPage({ ...baseProps(), onDeleteSegments: vi.fn(), fillerDetectionApi: api });

    fireEvent.click(screen.getByRole('button', { name: detectLabel }));

    await waitFor(() =>
      expect(
        within(screen.getByRole('region', { name: t('filler.panelAriaLabel') })).getByText('あのー')
      ).toBeInTheDocument()
    );
    expect((api as unknown as { detectFillers: ReturnType<typeof vi.fn> }).detectFillers).toHaveBeenCalledTimes(2);
  });

  it('検出に失敗したらエラーを表示する', async () => {
    const detectFillers = vi.fn().mockResolvedValue({
      ok: false,
      error: { code: 'INTERNAL_ERROR', message: 'x', errorCode: 'FILLER_DETECTION_FAILED' },
    });
    renderReviewPage({
      ...baseProps(),
      onDeleteSegments: vi.fn(),
      fillerDetectionApi: { detectFillers } as unknown as FillerDetectionApi,
    });

    fireEvent.click(screen.getByRole('button', { name: detectLabel }));

    const panel = await screen.findByRole('region', { name: t('filler.panelAriaLabel') });
    expect(await within(panel).findByRole('alert')).toHaveTextContent(
      i18n.t('errors:FILLER_DETECTION_FAILED')
    );
  });

  it('閉じるとパネルが消える', async () => {
    renderReviewPage({
      ...baseProps(),
      onDeleteSegments: vi.fn(),
      fillerDetectionApi: fillerApi({ candidates: ['seg-1'] }),
    });

    fireEvent.click(screen.getByRole('button', { name: detectLabel }));
    const panel = await screen.findByRole('region', { name: t('filler.panelAriaLabel') });
    fireEvent.click(within(panel).getByRole('button', { name: t('filler.closeAriaLabel') }));

    expect(screen.queryByRole('region', { name: t('filler.panelAriaLabel') })).not.toBeInTheDocument();
  });

  it('候補パネルを含めても a11y 違反がない', async () => {
    const { container } = renderReviewPage({
      ...baseProps(),
      onDeleteSegments: vi.fn(),
      fillerDetectionApi: fillerApi({ candidates: ['seg-1', 'seg-3'] }),
    });

    fireEvent.click(screen.getByRole('button', { name: detectLabel }));
    await screen.findByRole('region', { name: t('filler.panelAriaLabel') });

    expect(await axe(container)).toHaveNoViolations();
  });
});
