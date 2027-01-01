import { useState, useCallback, useMemo, useRef, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { MediaPlayer } from '../components/MediaPlayer';
import { SessionNameEditor } from '../components/SessionNameEditor';
import { TranscriptionEditor } from '../components/TranscriptionEditor';
import { TranscriptionDownload } from '../components/TranscriptionDownload';
import { DeleteConfirmDialog } from '../components/DeleteConfirmDialog';
import { SearchBar, type SearchBarHandle } from '../components/SearchBar';
import { SpeakerLabelManager, type SpeakerRenameResult } from '../components/SpeakerLabelManager';
import { ScreenTermPanel } from '../components/ScreenTermPanel';
import { ScreenTextPanel } from '../components/ScreenTextPanel';
import { useMediaSync } from '../hooks/useMediaSync';
import { useScreenText } from '../hooks/useScreenText';
import { useScreenTerms } from '../hooks/useScreenTerms';
import { useAuth } from '../hooks/useAuth';
import { useInlineEdit } from '../hooks/useInlineEdit';
import { useSearch } from '../hooks/useSearch';
import { useUndoManager } from '../hooks/useUndoManager';
import { useSuggestionPopup, type SuggestionCandidate, type SuggestionEvidence } from '../hooks/useSuggestionPopup';
import { useKeyboardShortcuts } from '../hooks/useKeyboardShortcuts';
import { ReviewProgressBar } from '../components/ReviewProgressBar';
import { sortSegmentsByTimestamp } from '../utils/segments';
import {
  getNextSegmentId,
  getPreviousSegmentId,
} from '../utils/segment-navigation';
import { computeReviewProgress } from '../utils/review-progress';
import { filterActiveSegments, getDeletedState } from '../utils/deleted-segments';
import { useSegmentSelection } from '../hooks/useSegmentSelection';
import { SegmentBulkActionBar } from '../components/SegmentBulkActionBar';
import { FillerCandidatesPanel } from '../components/FillerCandidatesPanel';
import { useFillerDetection } from '../hooks/useFillerDetection';
import type { FillerDetectionApi } from '../services/filler-detection-api';
import { translateError } from '../utils/translateError';
import type { Segment } from '../types/segment';
import type { TranscriptionApi } from '../services/transcription-api';
import type { DeletionApi } from '../services/deletion-api';
import type { ScreenTextApi } from '../services/screen-text-api';
import type { GlossaryApi } from '../services/glossary-api';
import type { CreateCorrectionInput } from '../services/correction-api';
import type { UserRole } from '../types/user';
import type { AppError } from '../types/api';
import type { ReviewSessionStatus } from '../types/session';

export type LayoutMode = 'horizontal' | 'vertical';

/** 校閲画面が Correction を保存するためのコールバック引数 */
type SaveCorrection = (input: CreateCorrectionInput) => Promise<boolean>;

/** 修正候補を取得するためのコールバック */
type FetchSuggestions = (
  segmentId: string,
  originalText: string
) => Promise<{
  suggestions: SuggestionCandidate[];
  hasError: boolean;
  evidence?: SuggestionEvidence;
}>;

export interface ReviewPageProps {
  segments: Segment[];
  mediaUrl: string | null;
  /** Expiry (ISO 8601) of the signed media URL; used by MediaPlayer to refresh the URL before it expires */
  mediaUrlExpiresAt?: string | null;
  mediaType?: 'audio' | 'video';
  error?: { message: string } | null;
  isLoading?: boolean;
  sessionId?: string;
  sessionName?: string;
  /** セッションのステータス。COMPLETED のとき校閲画面を読み取り専用にする */
  sessionStatus?: ReviewSessionStatus;
  mediaFileId?: string;
  mediaFileName?: string;
  userRole?: UserRole;
  transcriptionApi?: TranscriptionApi;
  deletionApi?: DeletionApi;
  /** 画面内テキスト API。指定時のみ、動画で画面内テキストのパネルを表示する */
  screenTextApi?: ScreenTextApi;
  /** 用語集 API。指定時のみ、TeamLeader 以上の動画で用語候補のパネルを表示する */
  glossaryApi?: GlossaryApi;
  /** Correction 保存コールバック（保存成功で true） */
  onSaveCorrection?: SaveCorrection;
  /** 修正候補取得コールバック */
  onFetchSuggestions?: FetchSuggestions;
  /** 修正済みセグメントを修正前テキストに戻すコールバック（成功で true, 要件A） */
  onRevertCorrection?: (segmentId: string) => Promise<boolean>;
  /** すでに修正済みの segmentId 集合（未修正フィルタ・復元表示用） */
  correctedSegmentIds?: Set<string>;
  /** 修正済みセグメントの修正前/修正後テキスト（並列表示用, Req 1, 2） */
  displayCorrections?: Map<string, { originalText: string; correctedText: string }>;
  isMediaDeleted?: boolean;
  /** メディアURL取得に失敗した理由（403/404 など）。設定時はユーザー向けに表示する */
  mediaUnavailableReason?: string | null;
  /** 署名付きURLの先回り更新・失効時に新しいURLと有効期限を取得するコールバック（取得できなければ null） */
  onRefreshMediaUrl?: () => Promise<{ url: string; expiresAt: string } | null>;
  onMediaDeleted?: () => void;
  onTranscriptionDeleted?: () => void;
  /** セッション名の変更コールバック（成功で null, 失敗で AppError）。指定時のみ編集 UI を表示する */
  onRenameSession?: (name: string) => Promise<AppError | null>;
  /** トランスクリプションからセッション名候補を取得するコールバック */
  onRequestNameSuggestion?: () => Promise<{
    suggestion: string | null;
    hasExternalApiError: boolean;
  } | null>;
  /** 話者ラベルのマスタ一覧（Segment 由来ラベルと和集合で表示） */
  masterSpeakerLabels?: string[];
  /** 話者ラベルを追加するコールバック（成功で null, 失敗で日本語エラーメッセージ） */
  onAddSpeakerLabel?: (label: string) => Promise<string | null>;
  /** 話者ラベルを削除するコールバック（成功で null, 失敗で日本語エラーメッセージ） */
  onDeleteSpeakerLabel?: (label: string) => Promise<string | null>;
  /** 自分の削除（Consensus 確定待ち）の segmentId 集合。画面では削除済みとして扱う */
  pendingDeletedSegmentIds?: Set<string>;
  /**
   * セグメントを削除する（Consensus の多数決に乗る DELETE Correction を送る）。
   * 失敗した segmentId を返す。指定時のみ削除ボタンを表示する。
   */
  onDeleteSegments?: (segmentIds: string[]) => Promise<{ failedIds: string[] }>;
  /** 自分の削除（確定待ち）を取り消すコールバック（成功で true） */
  onUndoDeleteSegment?: (segmentId: string) => Promise<boolean>;
  /** Consensus で確定した削除を復元するコールバック（成功で true）。TeamLeader 以上にのみ「復元」を表示する */
  onRestoreSegment?: (segmentId: string) => Promise<boolean>;
  /**
   * セグメントを 2 つに分割するコールバック（複数話者の混在に気づいたとき）。
   * 成功で null、失敗で表示用エラーメッセージを返す。指定時のみ「分割」ボタンを表示する。
   */
  onSplitSegment?: (
    segmentId: string,
    params: { splitIndex: number; splitTime?: number; secondSpeakerLabel: string }
  ) => Promise<string | null>;
  /** 分割を取り消すコールバック（成功で null、失敗で表示用エラーメッセージ） */
  onUnsplitSegment?: (segmentId: string) => Promise<string | null>;
  /** 画面上部に表示するお知らせ（例: 他の Reviewer の分割でセグメントが更新された） */
  notice?: string | null;
  /** フィラー検出 API。指定時のみ「フィラーを検出」ボタンを表示する（onDeleteSegments も必要） */
  fillerDetectionApi?: FillerDetectionApi;
}

function canDelete(role: UserRole | undefined): boolean {
  return role === 'ADMIN' || role === 'TEAM_LEADER';
}

/** correctionId を生成する（crypto.randomUUID が使えない環境向けフォールバック付き） */
function generateCorrectionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `corr-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/**
 * ReviewPage - 校閲画面
 *
 * MediaPlayer と TranscriptionEditor を並べて表示し、再生位置と Segment ハイライトを同期する。
 * インライン編集・修正候補・検索・話者ラベル編集・アンドゥ・キーボードショートカット・
 * ダウンロード・削除を統合した校閲作業の中核画面。
 *
 * 完了（COMPLETED）セッションでは校閲画面を読み取り専用にし、インライン編集・
 * 話者ラベル管理・修正候補・修正前に戻す操作を無効化する（ダウンロードは引き続き可能）。
 *
 * Requirements: 1.4, 2.1-2.11, 2.18, 2.19, 3.1-3.8, 4.1, 4.2, 4.3, 4.5, 4.6, 4.9, 5.8,
 *   6.1-6.6, 7.3, 7.5, 7.10, 8.1-8.10, 11.1
 */
export function ReviewPage({
  segments: allSegments,
  mediaUrl,
  mediaUrlExpiresAt,
  mediaType,
  error,
  isLoading = false,
  sessionId,
  sessionName,
  sessionStatus,
  mediaFileId,
  mediaFileName,
  userRole,
  transcriptionApi,
  deletionApi,
  screenTextApi,
  glossaryApi,
  onSaveCorrection,
  onFetchSuggestions,
  onRevertCorrection,
  correctedSegmentIds,
  displayCorrections,
  isMediaDeleted = false,
  mediaUnavailableReason,
  onRefreshMediaUrl,
  onMediaDeleted,
  onTranscriptionDeleted,
  onRenameSession,
  onRequestNameSuggestion,
  masterSpeakerLabels,
  onAddSpeakerLabel,
  onDeleteSpeakerLabel,
  pendingDeletedSegmentIds,
  onDeleteSegments,
  onUndoDeleteSegment,
  onRestoreSegment,
  onSplitSegment,
  onUnsplitSegment,
  notice,
  fillerDetectionApi,
}: ReviewPageProps) {
  const { t } = useTranslation('review');
  // 「削除済みを表示」トグル。既定は非表示（確定削除・自分の削除ともに）。
  const [showDeleted, setShowDeleted] = useState(false);
  // 検索・Tab 移動・再生同期・修正など、校閲操作の対象は削除されていないセグメントだけにする。
  // 削除済みの行は表示用（showDeleted）にだけ allSegments から描画する。
  const segments = useMemo(
    () => filterActiveSegments(allSegments, pendingDeletedSegmentIds),
    [allSegments, pendingDeletedSegmentIds]
  );
  const deletedCount = allSegments.length - segments.length;
  const [layout, setLayout] = useState<LayoutMode>('horizontal');
  const [mediaError, setMediaError] = useState<string | null>(null);
  // ローカル削除の一方向ラッチ。isMediaDeleted prop は詳細取得後に非同期で true に
  // なり得るため、prop とローカル削除フラグの論理和を派生値として算出する。
  const [locallyDeleted, setLocallyDeleted] = useState(false);
  const mediaDeleted = isMediaDeleted || locallyDeleted;
  const [deleteMediaDialogOpen, setDeleteMediaDialogOpen] = useState(false);
  const [deleteTranscriptionDialogOpen, setDeleteTranscriptionDialogOpen] = useState(false);
  const [speakerManagerOpen, setSpeakerManagerOpen] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // Req 8.10: 修正候補のホバー自動表示を無効化し、専用ボタンのみで表示するモード。
  // デフォルトで有効（チェック済み）とし、ボタンを押したときだけ候補を表示する。
  const [disableHoverSuggestion, setDisableHoverSuggestion] = useState(true);
  // 現在の検索一致位置（SearchBar のナビゲーション用）
  const [currentMatchIndex, setCurrentMatchIndex] = useState(-1);
  const [prevSearchKey, setPrevSearchKey] = useState('');
  // キーボードカーソル位置（Tab/Shift+Tab で移動するフォーカス中セグメント）。
  // 再生位置ベースの highlightedSegmentId とは独立して管理する。
  const [focusedSegmentId, setFocusedSegmentId] = useState<string | null>(null);
  // Tab 移動を未修正セグメントのみに絞るトグル（[2]=b）
  const [uncorrectedNavOnly, setUncorrectedNavOnly] = useState(false);
  // MediaPlayer への再生/一時停止トグル要求シグナル（Space ショートカット）
  const [playToggleSignal, setPlayToggleSignal] = useState(0);

  // Use userRole prop if provided, otherwise try to get from useAuth
  const { user: authUser } = useAuth();
  const resolvedRole = userRole ?? authUser?.role;

  // 完了（COMPLETED）セッションは確定済みのため読み取り専用（Req 2.18, 2.19）。
  // キーボードショートカットの編集系配線でも参照するため、ここで先に導出する。
  const isReadOnly = sessionStatus === 'COMPLETED';

  // --- 編集状態管理 (Req 2.x) ---
  const inlineEdit = useInlineEdit();
  const editTexts = useMemo(() => {
    const map = new Map<string, string>();
    inlineEdit.editingEntries.forEach((entry, segmentId) => {
      map.set(segmentId, entry.editText);
    });
    return map;
  }, [inlineEdit.editingEntries]);

  // --- アンドゥ (Req 3.8) ---
  const undo = useUndoManager();

  // --- 検索 (Req 6.x) ---
  const correctedIds = useMemo(
    () => correctedSegmentIds ?? new Set<string>(),
    [correctedSegmentIds]
  );
  // Seed the input with the AI draft only when the reviewer has no correction of their own.
  // The draft is not a Correction: originalText stays the original text.
  const startEditWithDraft = useCallback(
    (segmentId: string, originalText: string) => {
      const segment = segments.find((s) => s.segmentId === segmentId);
      const hasOwnCorrection = correctedIds.has(segmentId) || Boolean(displayCorrections?.has(segmentId));
      const draft = hasOwnCorrection ? undefined : segment?.draftText;
      inlineEdit.startEdit(segmentId, originalText, draft);
    },
    [segments, correctedIds, displayCorrections, inlineEdit]
  );
  const search = useSearch(segments, correctedIds);

  const editingActive = inlineEdit.editingCount > 0;

  const {
    currentTime,
    highlightedSegmentId,
    handleTimeUpdate,
    handleSegmentClick,
    seekTo,
  } = useMediaSync(segments, { isEditing: editingActive });
  // 分割ダイアログが開いた時点の再生位置を読むための ref（再生中の再描画を増やさない）
  const currentTimeRef = useRef(currentTime);
  currentTimeRef.current = currentTime;
  const getPlaybackTime = useCallback(() => currentTimeRef.current, []);
  // 一覧の更新（他の Reviewer による分割など）で消えたセグメントの編集中状態を捨てる
  const { editingEntries, cancelEdit } = inlineEdit;
  useEffect(() => {
    if (allSegments.length === 0) return;
    const ids = new Set(allSegments.map((s) => s.segmentId));
    for (const segmentId of editingEntries.keys()) {
      if (!ids.has(segmentId)) cancelEdit(segmentId);
    }
  }, [allSegments, editingEntries, cancelEdit]);

  // --- 画面内テキスト（動画のみ） ---
  const screenText = useScreenText(
    screenTextApi,
    sessionId,
    screenTextApi !== undefined && mediaType === 'video' && !mediaDeleted
  );
  // --- 用語候補（TeamLeader 以上の動画。開いたときだけ取得する） ---
  const { t: tGlossary } = useTranslation('glossary');
  const [termsOpen, setTermsOpen] = useState(false);
  const canReviewTerms = resolvedRole === 'ADMIN' || resolvedRole === 'TEAM_LEADER';
  const showTerms = glossaryApi !== undefined && mediaType === 'video' && canReviewTerms && !mediaDeleted;
  const screenTerms = useScreenTerms(glossaryApi, sessionId, showTerms && termsOpen);
  const handleStartScreenText = useCallback(() => {
    if (mediaFileId) void screenText.startExtraction(mediaFileId);
  }, [mediaFileId, screenText]);

  // --- Correction 保存の共通処理 ---
  const saveCorrection = useCallback(
    async (input: CreateCorrectionInput): Promise<boolean> => {
      if (!onSaveCorrection) return false;
      setSaveError(null);
      try {
        const ok = await onSaveCorrection(input);
        if (!ok) {
          setSaveError(t('page.saveCorrectionError'));
        }
        return ok;
      } catch {
        setSaveError(t('page.saveCorrectionError'));
        return false;
      }
    },
    [onSaveCorrection, t]
  );

  // --- テキスト編集確定 (Req 2.3, 3.1) ---
  const handleConfirmEdit = useCallback(
    async (segmentId: string, newText: string) => {
      const segment = segments.find((s) => s.segmentId === segmentId);
      const beforeText = segment?.originalText ?? '';
      // テキストが変化していなくても確定操作は Correction として記録し、
      // 対象 Segment を「修正済」ステータスに変更する（correctedSegmentIds に含める）。
      const isUnchanged = beforeText === newText;
      const correctionId = generateCorrectionId();
      const ok = await saveCorrection({
        correctionId,
        segmentId,
        correctionType: 'TEXT',
        beforeText,
        afterText: newText,
      });
      // 実際にテキストが変化した場合のみ undo スタックに積む
      // （変更なしの確定はアンドゥで戻す対象を持たない）。
      if (ok && !isUnchanged) {
        undo.push({ segmentId, beforeText, afterText: newText, correctionId });
      }
      inlineEdit.cancelEdit(segmentId);
    },
    [segments, saveCorrection, undo, inlineEdit]
  );

  // --- 修正候補ポップアップ (Req 8.x) ---
  const fetchSuggestions = useCallback(
    async (segmentId: string) => {
      if (!onFetchSuggestions) {
        return { suggestions: [], hasError: false };
      }
      const segment = segments.find((s) => s.segmentId === segmentId);
      return onFetchSuggestions(segmentId, segment?.originalText ?? '');
    },
    [onFetchSuggestions, segments]
  );

  const handleSuggestionSelect = useCallback(
    async (segmentId: string, text: string) => {
      const segment = segments.find((s) => s.segmentId === segmentId);
      const beforeText = segment?.originalText ?? '';
      if (beforeText === text) return;
      const correctionId = generateCorrectionId();
      const ok = await saveCorrection({
        correctionId,
        segmentId,
        correctionType: 'TEXT',
        beforeText,
        afterText: text,
      });
      if (ok) {
        undo.push({ segmentId, beforeText, afterText: text, correctionId });
      }
    },
    [segments, saveCorrection, undo]
  );

  // --- 修正前に戻す (要件A) ---
  // revert は undo スタックに積まない（handleUndo との二重戻しを防ぐ）。
  const handleRevert = useCallback(
    async (segmentId: string) => {
      if (!onRevertCorrection) return;
      setSaveError(null);
      try {
        const ok = await onRevertCorrection(segmentId);
        if (!ok) {
          setSaveError(t('page.saveCorrectionError'));
        }
      } catch {
        setSaveError(t('page.saveCorrectionError'));
      }
    },
    [onRevertCorrection, t]
  );

  const suggestionPopup = useSuggestionPopup({
    disableHoverAutoShow: disableHoverSuggestion,
    fetchSuggestions,
    onSelect: handleSuggestionSelect,
    onEditMode: (segmentId) => {
      const segment = segments.find((s) => s.segmentId === segmentId);
      inlineEdit.startEdit(segmentId, segment?.originalText ?? '');
    },
  });

  // --- 話者ラベル変更（単一Segment, Req 2.10） ---
  const handleSpeakerChange = useCallback(
    async (segmentId: string, beforeSpeaker: string, afterSpeaker: string) => {
      const correctionId = generateCorrectionId();
      await saveCorrection({
        correctionId,
        segmentId,
        correctionType: 'SPEAKER',
        beforeText: '',
        afterText: '',
        beforeSpeaker,
        afterSpeaker,
      });
    },
    [saveCorrection]
  );

  // --- 話者ラベル一括変更 (Req 2.14, 2.15) ---
  const handleSpeakerRename = useCallback(
    async (_updatedSegments: Segment[], result: SpeakerRenameResult) => {
      const correctionId = generateCorrectionId();
      await saveCorrection({
        correctionId,
        segmentId: '',
        correctionType: 'SPEAKER_RENAME',
        beforeText: '',
        afterText: '',
        beforeSpeaker: result.oldLabel,
        afterSpeaker: result.newLabel,
        affectedSegmentCount: result.affectedSegmentCount,
      });
      setSpeakerManagerOpen(false);
    },
    [saveCorrection]
  );

  // --- 検索ナビゲーション (Req 6.3) ---
  const sortedResults = useMemo(
    () => sortSegmentsByTimestamp(search.results),
    [search.results]
  );

  // キーワードや一致件数が変わったら現在位置をリセット（レンダー時に state を調整）
  const searchKey = `${search.keyword}|${sortedResults.length}`;
  if (prevSearchKey !== searchKey) {
    setPrevSearchKey(searchKey);
    setCurrentMatchIndex(search.keyword ? (sortedResults.length > 0 ? 0 : -1) : -1);
  }

  const gotoMatch = useCallback(
    (index: number) => {
      if (sortedResults.length === 0) return;
      const target = sortedResults[index];
      if (target) {
        handleSegmentClick(target.segmentId);
        const el = document.querySelector(`[data-segment-id="${target.segmentId}"]`);
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    },
    [sortedResults, handleSegmentClick]
  );

  const handleSearchNext = useCallback(() => {
    if (sortedResults.length === 0) return;
    const next = (currentMatchIndex + 1) % sortedResults.length;
    setCurrentMatchIndex(next);
    gotoMatch(next);
  }, [currentMatchIndex, sortedResults.length, gotoMatch]);

  const handleSearchPrevious = useCallback(() => {
    if (sortedResults.length === 0) return;
    const prev = (currentMatchIndex - 1 + sortedResults.length) % sortedResults.length;
    setCurrentMatchIndex(prev);
    gotoMatch(prev);
  }, [currentMatchIndex, sortedResults.length, gotoMatch]);

  const handleSearchClear = useCallback(() => {
    search.setKeyword('');
    setCurrentMatchIndex(-1);
  }, [search]);

  // --- アンドゥ実行 (Req 3.8) ---
  const handleUndo = useCallback(async () => {
    const entry = undo.undo();
    if (!entry) return;
    // 元のテキストに戻す Correction を新たに記録する
    const correctionId = generateCorrectionId();
    await saveCorrection({
      correctionId,
      segmentId: entry.segmentId,
      correctionType: 'TEXT',
      beforeText: entry.afterText,
      afterText: entry.beforeText,
    });
  }, [undo, saveCorrection]);

  // --- キーボードカーソル移動 (Tab / Shift+Tab) ---
  // 表示順（タイムスタンプ昇順）で算出する。移動後は該当行へスクロールする。
  const sortedSegments = useMemo(
    () => sortSegmentsByTimestamp(segments),
    [segments]
  );

  const scrollToSegment = useCallback((segmentId: string | null) => {
    if (!segmentId) return;
    const el = document.querySelector(`[data-segment-id="${segmentId}"]`);
    // scrollIntoView は jsdom 等で未実装のことがあるため存在チェックしてから呼ぶ。
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, []);

  const handleNextSegment = useCallback(() => {
    const next = getNextSegmentId(sortedSegments, focusedSegmentId, {
      uncorrectedOnly: uncorrectedNavOnly,
      correctedIds: correctedIds,
    });
    if (next) {
      setFocusedSegmentId(next);
      scrollToSegment(next);
    }
  }, [sortedSegments, focusedSegmentId, uncorrectedNavOnly, correctedIds, scrollToSegment]);

  const handlePreviousSegment = useCallback(() => {
    const prev = getPreviousSegmentId(sortedSegments, focusedSegmentId, {
      uncorrectedOnly: uncorrectedNavOnly,
      correctedIds: correctedIds,
    });
    if (prev) {
      setFocusedSegmentId(prev);
      scrollToSegment(prev);
    }
  }, [sortedSegments, focusedSegmentId, uncorrectedNavOnly, correctedIds, scrollToSegment]);

  // --- 再生トグル (Space) ---
  const handleTogglePlayPause = useCallback(() => {
    setPlayToggleSignal((n) => n + 1);
  }, []);

  // セグメントクリック時は再生シークに加えてキーボードカーソルも同期する。
  const handleSegmentClickWithFocus = useCallback(
    (segmentId: string) => {
      setFocusedSegmentId(segmentId);
      handleSegmentClick(segmentId);
    },
    [handleSegmentClick]
  );

  // --- ページレベルの編集確定 / キャンセル (Ctrl+Enter / Esc) ---
  // 編集中セグメントがある場合のみ対象にする。複数編集中は最後に開始したものを対象とする。
  const currentEditingSegmentId = useCallback((): string | null => {
    const keys = Array.from(inlineEdit.editingEntries.keys());
    return keys.length > 0 ? keys[keys.length - 1] : null;
  }, [inlineEdit.editingEntries]);

  const handleShortcutConfirmEdit = useCallback(() => {
    const segmentId = currentEditingSegmentId();
    if (!segmentId) return;
    const editText = editTexts.get(segmentId) ?? '';
    void handleConfirmEdit(segmentId, editText);
  }, [currentEditingSegmentId, editTexts, handleConfirmEdit]);

  const handleShortcutCancelEdit = useCallback(() => {
    const segmentId = currentEditingSegmentId();
    if (!segmentId) return;
    inlineEdit.cancelEdit(segmentId);
  }, [currentEditingSegmentId, inlineEdit]);

  // Enter: フォーカス中セグメントの編集を開始する。
  const handleActivateSegment = useCallback(() => {
    if (!focusedSegmentId) return;
    const segment = sortedSegments.find((s) => s.segmentId === focusedSegmentId);
    if (!segment) return;
    // 確定済み（CONFIRMED）セグメントは読み取り専用のため編集を開始しない。
    if (segment.consensusStatus === 'CONFIRMED') return;
    startEditWithDraft(focusedSegmentId, segment.originalText);
  }, [focusedSegmentId, sortedSegments, startEditWithDraft]);

  // --- キーボードショートカット (Req 11.1, 校閲効率化で全配線) ---
  const searchBarRef = useRef<SearchBarHandle>(null);
  useKeyboardShortcuts({
    onTogglePlayPause: handleTogglePlayPause,
    onNextSegment: handleNextSegment,
    onPreviousSegment: handlePreviousSegment,
    onUndo: handleUndo,
    onFocusSearch: () => searchBarRef.current?.focus(),
    // COMPLETED セッションでは編集系ショートカットを無効化（再生・移動は維持）
    onConfirmEdit: isReadOnly ? undefined : handleShortcutConfirmEdit,
    onCancelEdit: isReadOnly ? undefined : handleShortcutCancelEdit,
    onActivateSegment: isReadOnly ? undefined : handleActivateSegment,
    enabled: true,
  });

  // 校閲進捗（全セグメント中の校閲済み件数）。
  // 削除が確定したセグメントは校閲対象から外す。自分が削除したセグメントは「校閲済み」に数える。
  const reviewProgress = useMemo(() => {
    const inScope = allSegments.filter((s) => s.deleted !== true);
    const reviewedIds = new Set(correctedIds);
    pendingDeletedSegmentIds?.forEach((id) => reviewedIds.add(id));
    return computeReviewProgress(inScope, reviewedIds);
  }, [allSegments, correctedIds, pendingDeletedSegmentIds]);

  // --- セグメント削除 / 削除の取り消し ---
  const handleDeleteSegment = useCallback(
    async (segmentId: string) => {
      if (!onDeleteSegments) return;
      setSaveError(null);
      try {
        const { failedIds } = await onDeleteSegments([segmentId]);
        if (failedIds.length > 0) {
          setSaveError(t('page.deleteSegmentError'));
        }
      } catch {
        setSaveError(t('page.deleteSegmentError'));
      }
    },
    [onDeleteSegments, t]
  );

  const handleUndoDelete = useCallback(
    async (segmentId: string) => {
      if (!onUndoDeleteSegment) return;
      setSaveError(null);
      try {
        const ok = await onUndoDeleteSegment(segmentId);
        if (!ok) {
          setSaveError(t('page.undoDeleteError'));
        }
      } catch {
        setSaveError(t('page.undoDeleteError'));
      }
    },
    [onUndoDeleteSegment, t]
  );

  const handleRestore = useCallback(
    async (segmentId: string) => {
      if (!onRestoreSegment) return;
      setSaveError(null);
      try {
        const ok = await onRestoreSegment(segmentId);
        if (!ok) {
          setSaveError(t('page.restoreSegmentError'));
        }
      } catch {
        setSaveError(t('page.restoreSegmentError'));
      }
    },
    [onRestoreSegment, t]
  );

  const toggleLayout = useCallback(() => {
    setLayout((prev) => (prev === 'horizontal' ? 'vertical' : 'horizontal'));
  }, []);

  const handleMediaError = useCallback((errorMsg: string) => {
    setMediaError(errorMsg);
  }, []);

  const handleDeleteMedia = useCallback(async () => {
    if (!deletionApi || !mediaFileId) return;
    const result = await deletionApi.deleteMediaFile(mediaFileId);
    if (!result.ok) {
      throw new Error(result.error.message);
    }
    setLocallyDeleted(true);
    setDeleteMediaDialogOpen(false);
    onMediaDeleted?.();
  }, [deletionApi, mediaFileId, onMediaDeleted]);

  const handleDeleteTranscription = useCallback(async () => {
    if (!deletionApi || !sessionId) return;
    const result = await deletionApi.deleteTranscription(sessionId);
    if (!result.ok) {
      throw new Error(result.error.message);
    }
    setDeleteTranscriptionDialogOpen(false);
    onTranscriptionDeleted?.();
  }, [deletionApi, sessionId, onTranscriptionDeleted]);

  // ローカルの再生エラー（MediaPlayer onError）と、URL取得失敗理由（403/404 等）を統合する。
  // mediaUnavailableReason は mediaUrl が null でも表示できるよう独立して評価する。
  const effectiveMediaError = mediaError ?? mediaUnavailableReason ?? null;
  const showMediaPlayer = mediaUrl !== null && effectiveMediaError === null && !mediaDeleted;
  const showDeleteButtons = canDelete(resolvedRole);
  // 編集・候補・保存が有効なのは保存コールバックが提供されており、かつ読み取り専用でない場合のみ
  const editingEnabled = Boolean(onSaveCorrection) && !isReadOnly;
  const suggestionEnabled = Boolean(onFetchSuggestions) && !isReadOnly;
  // 話者ラベルが Segment にある、またはマスタが非空なら話者管理を提供 (Req 2.13)
  const hasSpeakerLabels = useMemo(
    () =>
      segments.some((s) => Boolean(s.speakerLabel)) ||
      (masterSpeakerLabels?.length ?? 0) > 0,
    [segments, masterSpeakerLabels]
  );

  // 検索・フィルタ適用後に表示する Segment。キーワードもフィルタも無ければ全件。
  // 「削除済みを表示」がオンのときは、削除済みの行（薄く表示）も一覧に含める。
  const displayedSegments =
    search.keyword || search.showUncorrectedOnly
      ? search.results
      : showDeleted
        ? allSegments
        : segments;

  // --- 複数選択と一括削除 ---
  // 選択できるのは、削除可能（編集可・確定前・未削除）で、いま一覧に表示されている行だけ。
  const bulkDeleteEnabled = editingEnabled && Boolean(onDeleteSegments);
  const selectableIds = useMemo(
    () =>
      bulkDeleteEnabled
        ? sortSegmentsByTimestamp(displayedSegments)
            .filter(
              (s) =>
                s.consensusStatus !== 'CONFIRMED' &&
                getDeletedState(s, pendingDeletedSegmentIds) === null
            )
            .map((s) => s.segmentId)
        : [],
    [bulkDeleteEnabled, displayedSegments, pendingDeletedSegmentIds]
  );
  const selection = useSegmentSelection(selectableIds);
  const [isBulkDeleting, setIsBulkDeleting] = useState(false);
  const [bulkFailedCount, setBulkFailedCount] = useState(0);

  const handleBulkDelete = useCallback(async () => {
    if (!onDeleteSegments) return;
    // 表示順で送る（同時 5 本の並列送信でも、先に表示されている行から処理される）
    const ids = selectableIds.filter((id) => selection.selectedIds.has(id));
    if (ids.length === 0) return;
    setIsBulkDeleting(true);
    setBulkFailedCount(0);
    setSaveError(null);
    try {
      const { failedIds } = await onDeleteSegments(ids);
      // 失敗した行だけ選択に残す。「選択を削除」を押せば失敗分だけ再試行できる。
      selection.setSelection(failedIds);
      setBulkFailedCount(failedIds.length);
    } catch {
      setBulkFailedCount(ids.length);
    } finally {
      setIsBulkDeleting(false);
    }
  }, [onDeleteSegments, selectableIds, selection]);

  const handleClearSelection = useCallback(() => {
    selection.clear();
    setBulkFailedCount(0);
  }, [selection]);

  // --- フィラー検出（候補を提示し、確認してから一括削除） ---
  const fillerEnabled =
    bulkDeleteEnabled && Boolean(fillerDetectionApi) && Boolean(sessionId);
  const filler = useFillerDetection(fillerDetectionApi, sessionId);
  const [fillerPanelOpen, setFillerPanelOpen] = useState(false);
  // 候補は既定でチェック済み。外したものだけを持つので、新しい候補は自動でチェックされる。
  const [uncheckedFillerIds, setUncheckedFillerIds] = useState<Set<string>>(new Set());
  const [isFillerDeleting, setIsFillerDeleting] = useState(false);
  const [fillerFailedCount, setFillerFailedCount] = useState(0);

  // 候補のうち、まだ削除対象として表示できるもの（自分が削除済み・確定済みは除く）
  const fillerSegments = useMemo(() => {
    const byId = new Map(segments.map((s) => [s.segmentId, s]));
    return filler.candidates
      .map((id) => byId.get(id))
      .filter((s): s is Segment => s !== undefined && s.consensusStatus !== 'CONFIRMED');
  }, [filler.candidates, segments]);

  const checkedFillerIds = useMemo(
    () =>
      new Set(
        fillerSegments.filter((s) => !uncheckedFillerIds.has(s.segmentId)).map((s) => s.segmentId)
      ),
    [fillerSegments, uncheckedFillerIds]
  );

  const handleStartFillerDetection = useCallback(() => {
    setFillerPanelOpen(true);
    setUncheckedFillerIds(new Set());
    setFillerFailedCount(0);
    filler.start();
  }, [filler]);

  const handleCloseFillerPanel = useCallback(() => {
    setFillerPanelOpen(false);
    filler.reset();
  }, [filler]);

  const handleToggleFillerCandidate = useCallback((segmentId: string) => {
    setUncheckedFillerIds((prev) => {
      const next = new Set(prev);
      if (next.has(segmentId)) {
        next.delete(segmentId);
      } else {
        next.add(segmentId);
      }
      return next;
    });
  }, []);

  const handleDeleteCheckedFillers = useCallback(async () => {
    if (!onDeleteSegments) return;
    const ids = fillerSegments
      .filter((s) => checkedFillerIds.has(s.segmentId))
      .map((s) => s.segmentId);
    if (ids.length === 0) return;
    setIsFillerDeleting(true);
    setFillerFailedCount(0);
    try {
      const { failedIds } = await onDeleteSegments(ids);
      setFillerFailedCount(failedIds.length);
    } catch {
      setFillerFailedCount(ids.length);
    } finally {
      setIsFillerDeleting(false);
    }
  }, [onDeleteSegments, fillerSegments, checkedFillerIds]);

  // 候補の位置へ移動して確認できるようにする（再生位置のシーク + 行へスクロール）
  const handleJumpToFiller = useCallback(
    (segmentId: string) => {
      handleSegmentClickWithFocus(segmentId);
      scrollToSegment(segmentId);
    },
    [handleSegmentClickWithFocus, scrollToSegment]
  );

  return (
    <div className="flex flex-col h-full" role="main" aria-label={t('page.ariaLabel')}>
      {/* Toolbar */}
      <div className="flex items-center justify-between px-4 py-2 border-b border-gray-200 bg-white">
        <div className="flex items-center gap-3 min-w-0">
          <h1 className="text-lg font-semibold text-gray-900">{t('page.title')}</h1>
          {sessionName &&
            (onRenameSession ? (
              <SessionNameEditor
                name={sessionName}
                onSave={onRenameSession}
                onRequestSuggestion={onRequestNameSuggestion}
              />
            ) : (
              <span className="font-medium text-gray-700 truncate">
                {sessionName}
              </span>
            ))}
          {/* ADMIN 限定: Consensus 状態確認への導線 (バグ1, Req 2.1) */}
          {resolvedRole === 'ADMIN' && sessionId && (
            <Link
              to={`/consensus/${sessionId}`}
              className="inline-flex items-center px-3 py-1.5 text-sm font-medium text-blue-700 bg-blue-50 rounded-md hover:bg-blue-100 focus:outline-none focus:ring-2 focus:ring-blue-500 transition-colors whitespace-nowrap"
              aria-label={t('page.viewConsensusAriaLabel')}
            >
              {t('page.viewConsensus')}
            </Link>
          )}
        </div>
        <div className="flex items-center gap-2">
          {/* 修正候補のホバー自動表示 無効化トグル (Req 8.10) */}
          {suggestionEnabled && (
            <label className="flex items-center gap-1.5 cursor-pointer select-none mr-1">
              <input
                type="checkbox"
                checked={disableHoverSuggestion}
                onChange={(e) => setDisableHoverSuggestion(e.target.checked)}
                aria-label={t('page.pressButtonToShowSuggestions')}
                className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-2 focus:ring-blue-400"
              />
              <span className="text-xs text-gray-600 whitespace-nowrap">
                {t('page.pressButtonToShowSuggestions')}
              </span>
            </label>
          )}

          {/* 未修正のみ移動トグル ([2]=b): Tab 移動対象を未修正セグメントに絞る */}
          <label className="flex items-center gap-1.5 cursor-pointer select-none mr-1">
            <input
              type="checkbox"
              checked={uncorrectedNavOnly}
              onChange={(e) => setUncorrectedNavOnly(e.target.checked)}
              aria-label={t('page.uncorrectedNavOnlyAriaLabel')}
              className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-2 focus:ring-blue-400"
            />
            <span className="text-xs text-gray-600 whitespace-nowrap">
              {t('page.uncorrectedNavOnly')}
            </span>
          </label>

          {/* フィラー検出: えーと等だけのセグメントを候補として提示する */}
          {fillerEnabled && (
            <button
              type="button"
              onClick={handleStartFillerDetection}
              disabled={filler.status === 'running'}
              aria-label={t('filler.detectButtonAriaLabel')}
              className="inline-flex items-center px-3 py-1.5 text-sm font-medium text-amber-800 bg-amber-50 rounded-md hover:bg-amber-100 focus:outline-none focus:ring-2 focus:ring-amber-500 disabled:opacity-60 transition-colors whitespace-nowrap"
            >
              {t('filler.detectButton')}
            </button>
          )}

          {/* 削除済みを表示トグル: 削除されたセグメントがあるときだけ表示する */}
          {deletedCount > 0 && (
            <label className="flex items-center gap-1.5 cursor-pointer select-none mr-1">
              <input
                type="checkbox"
                checked={showDeleted}
                onChange={(e) => setShowDeleted(e.target.checked)}
                aria-label={t('page.showDeletedAriaLabel')}
                className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-2 focus:ring-blue-400"
              />
              <span className="text-xs text-gray-600 whitespace-nowrap">
                {t('page.showDeleted')} ({deletedCount})
              </span>
            </label>
          )}

          {/* 話者ラベル管理 (Req 2.13) */}
          {editingEnabled && hasSpeakerLabels && (
            <button
              type="button"
              onClick={() => setSpeakerManagerOpen((v) => !v)}
              aria-label={t('page.openSpeakerManagerAriaLabel')}
              className="inline-flex items-center px-3 py-1.5 text-sm font-medium text-indigo-700 bg-indigo-50 rounded-md hover:bg-indigo-100 focus:outline-none focus:ring-2 focus:ring-indigo-500 transition-colors"
            >
              {t('page.speakerManager')}
            </button>
          )}

          {/* Delete buttons for Admin/TeamLeader */}
          {showDeleteButtons && deletionApi && (
            <>
              {mediaFileId && !mediaDeleted && (
                <button
                  type="button"
                  onClick={() => setDeleteMediaDialogOpen(true)}
                  className="inline-flex items-center px-3 py-1.5 text-sm font-medium text-red-700 bg-red-50 rounded-md hover:bg-red-100 focus:outline-none focus:ring-2 focus:ring-red-500 transition-colors"
                  aria-label={t('page.deleteMediaAriaLabel')}
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 20 20"
                    fill="currentColor"
                    className="w-4 h-4 mr-1"
                    aria-hidden="true"
                  >
                    <path
                      fillRule="evenodd"
                      d="M8.75 1A2.75 2.75 0 0 0 6 3.75v.443c-.795.077-1.584.176-2.365.298a.75.75 0 1 0 .23 1.482l.149-.022.841 10.518A2.75 2.75 0 0 0 7.596 19h4.807a2.75 2.75 0 0 0 2.742-2.53l.841-10.519.149.023a.75.75 0 0 0 .23-1.482A41.03 41.03 0 0 0 14 4.193V3.75A2.75 2.75 0 0 0 11.25 1h-2.5ZM10 4c.84 0 1.673.025 2.5.075V3.75c0-.69-.56-1.25-1.25-1.25h-2.5c-.69 0-1.25.56-1.25 1.25v.325C8.327 4.025 9.16 4 10 4ZM8.58 7.72a.75.75 0 0 0-1.5.06l.3 7.5a.75.75 0 1 0 1.5-.06l-.3-7.5Zm4.34.06a.75.75 0 1 0-1.5-.06l-.3 7.5a.75.75 0 1 0 1.5.06l.3-7.5Z"
                      clipRule="evenodd"
                    />
                  </svg>
                  {t('page.deleteMedia')}
                </button>
              )}
              {sessionId && (
                <button
                  type="button"
                  onClick={() => setDeleteTranscriptionDialogOpen(true)}
                  className="inline-flex items-center px-3 py-1.5 text-sm font-medium text-red-700 bg-red-50 rounded-md hover:bg-red-100 focus:outline-none focus:ring-2 focus:ring-red-500 transition-colors"
                  aria-label={t('page.deleteTranscriptionAriaLabel')}
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 20 20"
                    fill="currentColor"
                    className="w-4 h-4 mr-1"
                    aria-hidden="true"
                  >
                    <path
                      fillRule="evenodd"
                      d="M8.75 1A2.75 2.75 0 0 0 6 3.75v.443c-.795.077-1.584.176-2.365.298a.75.75 0 1 0 .23 1.482l.149-.022.841 10.518A2.75 2.75 0 0 0 7.596 19h4.807a2.75 2.75 0 0 0 2.742-2.53l.841-10.519.149.023a.75.75 0 0 0 .23-1.482A41.03 41.03 0 0 0 14 4.193V3.75A2.75 2.75 0 0 0 11.25 1h-2.5ZM10 4c.84 0 1.673.025 2.5.075V3.75c0-.69-.56-1.25-1.25-1.25h-2.5c-.69 0-1.25.56-1.25 1.25v.325C8.327 4.025 9.16 4 10 4ZM8.58 7.72a.75.75 0 0 0-1.5.06l.3 7.5a.75.75 0 1 0 1.5-.06l-.3-7.5Zm4.34.06a.75.75 0 1 0-1.5-.06l-.3 7.5a.75.75 0 1 0 1.5.06l.3-7.5Z"
                      clipRule="evenodd"
                    />
                  </svg>
                  {t('page.deleteTranscription')}
                </button>
              )}
            </>
          )}

          <button
            type="button"
            onClick={toggleLayout}
            aria-label={
              layout === 'horizontal'
                ? t('page.switchToVerticalLayoutAriaLabel')
                : t('page.switchToHorizontalLayoutAriaLabel')
            }
            className="flex items-center gap-2 px-3 py-1.5 text-sm font-medium text-gray-700 bg-gray-100 rounded-md hover:bg-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500 transition-colors"
          >
            {layout === 'horizontal' ? (
              <>
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  className="w-4 h-4"
                  aria-hidden="true"
                >
                  <path d="M2 4.75A.75.75 0 0 1 2.75 4h14.5a.75.75 0 0 1 0 1.5H2.75A.75.75 0 0 1 2 4.75Zm0 10.5a.75.75 0 0 1 .75-.75h14.5a.75.75 0 0 1 0 1.5H2.75a.75.75 0 0 1-.75-.75ZM2 10a.75.75 0 0 1 .75-.75h14.5a.75.75 0 0 1 0 1.5H2.75A.75.75 0 0 1 2 10Z" />
                </svg>
                <span>{t('page.verticalLayout')}</span>
              </>
            ) : (
              <>
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  className="w-4 h-4"
                  aria-hidden="true"
                >
                  <path d="M10 2a.75.75 0 0 1 .75.75v14.5a.75.75 0 0 1-1.5 0V2.75A.75.75 0 0 1 10 2Z" />
                </svg>
                <span>{t('page.horizontalLayout')}</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* 校閲進捗バー: 全セグメント中の校閲済み件数を表示 */}
      <div className="px-4 py-2 border-b border-gray-200 bg-white">
        <ReviewProgressBar progress={reviewProgress} />
      </div>

      {/* 検索バー (Req 6.x) */}
      <div className="px-4 py-2 border-b border-gray-200 bg-gray-50">
        <SearchBar
          onSearch={search.setKeyword}
          onNext={handleSearchNext}
          onPrevious={handleSearchPrevious}
          onClear={handleSearchClear}
          onToggleUncorrectedOnly={search.setShowUncorrectedOnly}
          matchCount={search.matchCount}
          currentIndex={currentMatchIndex}
          ref={searchBarRef}
        />
      </div>

      {/* 選択したセグメントの一括操作 */}
      {bulkDeleteEnabled && (
        <SegmentBulkActionBar
          selectedCount={selection.selectedIds.size}
          selectableCount={selectableIds.length}
          isDeleting={isBulkDeleting}
          failedCount={bulkFailedCount}
          onDeleteSelected={() => void handleBulkDelete()}
          onSelectAll={selection.selectAll}
          onClear={handleClearSelection}
        />
      )}

      {/* フィラー候補（検出結果を確認してから削除する） */}
      {fillerEnabled && fillerPanelOpen && filler.status !== 'idle' && (
        <FillerCandidatesPanel
          status={filler.status}
          candidates={fillerSegments}
          checkedIds={checkedFillerIds}
          progress={filler.progress}
          incomplete={filler.incomplete}
          errorMessage={filler.error ? translateError(filler.error) : null}
          isDeleting={isFillerDeleting}
          failedCount={fillerFailedCount}
          onToggle={handleToggleFillerCandidate}
          onSelectAll={() => setUncheckedFillerIds(new Set())}
          onClearAll={() => setUncheckedFillerIds(new Set(fillerSegments.map((s) => s.segmentId)))}
          onDeleteChecked={() => void handleDeleteCheckedFillers()}
          onJump={handleJumpToFiller}
          onRerun={handleStartFillerDetection}
          onClose={handleCloseFillerPanel}
        />
      )}

      {/* 完了セッションの読み取り専用通知 (Req 2.18, 2.19) */}
      {isReadOnly && (
        <div
          role="status"
          className="px-4 py-2 bg-blue-50 border-b border-blue-200 text-sm text-blue-700"
        >
          {t('page.readOnlyNotice')}
        </div>
      )}

      {/* 話者ラベル管理パネル (Req 2.13) */}
      {speakerManagerOpen && !isReadOnly && (
        <div className="px-4 py-2 border-b border-gray-200 bg-white">
          <SpeakerLabelManager
            segments={segments}
            masterLabels={masterSpeakerLabels}
            isOpen={speakerManagerOpen}
            onClose={() => setSpeakerManagerOpen(false)}
            onRenameConfirm={handleSpeakerRename}
            onAddLabel={onAddSpeakerLabel}
            onDeleteLabel={onDeleteSpeakerLabel}
          />
        </div>
      )}

      {/* セグメント一覧が更新されたことのお知らせ（他の Reviewer による分割など） */}
      {notice && (
        <div
          role="status"
          className="px-4 py-2 bg-amber-50 border-b border-amber-200 text-sm text-amber-800"
        >
          {notice}
        </div>
      )}
      {/* 保存エラー (Req 3.7) */}
      {saveError && (
        <div
          role="alert"
          className="px-4 py-2 bg-red-50 border-b border-red-200 text-sm text-red-700"
        >
          {saveError}
        </div>
      )}

      {/* Media deleted notice */}
      {mediaDeleted && (
        <div
          role="status"
          className="px-4 py-2 bg-gray-100 border-b border-gray-200 text-sm text-gray-600"
        >
          {t('page.mediaDeletedNotice')}
        </div>
      )}

      {/* Media error message */}
      {effectiveMediaError && !mediaDeleted && (
        <div
          role="alert"
          className="px-4 py-2 bg-amber-50 border-b border-amber-200 text-sm text-amber-700"
        >
          {effectiveMediaError}
        </div>
      )}

      {/* Main content area */}
      <div
        className={`flex-1 overflow-hidden ${
          layout === 'horizontal' ? 'flex flex-row' : 'flex flex-col'
        }`}
      >
        {/* MediaPlayer panel
            スクロール位置に関わらず再生エリアを常に画面上へ表示する。
            - horizontal: パネル内を overflow-auto のままにしつつ、中身を sticky top-0 で上部固定
            - vertical: パネル自体を sticky top-0 でビューポート上部に固定。左に再生エリア、右に画面内テキストと
              用語候補を並べる。右側は絶対配置にして再生エリアと同じ高さに収め、その中だけをスクロールさせる。
              こうするとパネルの高さは再生エリアのぶんだけになり、文字起こしの領域を押し出さない */}
        {showMediaPlayer && (
          <div
            className={`${
              layout === 'horizontal'
                ? 'w-1/2 border-r border-gray-200 overflow-auto'
                : 'h-auto shrink-0 border-b border-gray-200 sticky top-0 z-10 bg-white'
            } p-4`}
            aria-label={t('page.mediaPanelAriaLabel')}
          >
            <div
              className={layout === 'horizontal' ? 'sticky top-0' : 'relative'}
            >
              <div className={layout === 'vertical' ? 'w-1/2 pr-2 [&_video]:max-h-40' : undefined}>
                <MediaPlayer
                  mediaUrl={mediaUrl}
                  mediaUrlExpiresAt={mediaUrlExpiresAt}
                  mediaType={mediaType}
                  onTimeUpdate={handleTimeUpdate}
                  onError={handleMediaError}
                  onRefreshUrl={onRefreshMediaUrl}
                  seekTo={seekTo}
                  playToggleSignal={playToggleSignal}
                />
              </div>
              {/* vertical: 再生エリアの右に並べ、その高さの中だけでスクロールさせる */}
              <div
                className={
                  layout === 'vertical' ? 'absolute inset-y-0 right-0 w-1/2 pl-2 overflow-auto' : undefined
                }
                data-testid="media-extras"
              >
              {screenTextApi && mediaType === 'video' && (
                <ScreenTextPanel
                  view={screenText.view}
                  isLoading={screenText.isLoading}
                  error={screenText.error}
                  currentTime={currentTime}
                  onStartExtraction={mediaFileId ? handleStartScreenText : undefined}
                  isStarting={screenText.isStarting}
                  startError={screenText.startError}
                />
              )}
              {showTerms && (
                <details
                  className="mt-3"
                  open={termsOpen}
                  onToggle={(event) => setTermsOpen(event.currentTarget.open)}
                >
                  <summary className="text-sm font-medium text-blue-700 cursor-pointer focus:outline-none focus:ring-2 focus:ring-blue-500 rounded">
                    {tGlossary('terms.title')}
                  </summary>
                  <div className="mt-2">
                    <ScreenTermPanel
                      data={screenTerms.data}
                      isLoading={screenTerms.isLoading}
                      error={screenTerms.error}
                      busyTermKey={screenTerms.busyTermKey}
                      actionError={screenTerms.actionError}
                      onAct={screenTerms.act}
                    />
                  </div>
                </details>
              )}
              </div>
            </div>
          </div>
        )}

        {/* TranscriptionEditor panel */}
        <div
          className={`${
            showMediaPlayer
              ? layout === 'horizontal'
                ? 'w-1/2'
                : 'flex-1 min-h-0'
              : 'w-full'
          } overflow-hidden flex flex-col`}
          data-scroll-container
          aria-label={t('page.transcriptionPanelAriaLabel')}
        >
          <div className="flex-1 overflow-auto relative">
            <TranscriptionEditor
              masterSpeakerLabels={masterSpeakerLabels}
              segments={displayedSegments}
              error={error}
              isLoading={isLoading}
              highlightedSegmentId={highlightedSegmentId}
              focusedSegmentId={focusedSegmentId}
              searchQuery={search.keyword}
              displayCorrections={displayCorrections}
              correctedSegmentIds={correctedIds}
              editTexts={editTexts}
              onStartEdit={editingEnabled ? startEditWithDraft : undefined}
              onUpdateText={editingEnabled ? inlineEdit.updateEditText : undefined}
              onConfirmEdit={editingEnabled ? handleConfirmEdit : undefined}
              onCancelEdit={editingEnabled ? inlineEdit.cancelEdit : undefined}
              onSegmentClick={handleSegmentClickWithFocus}
              onSuggestionRequest={
                suggestionEnabled
                  ? (segmentId) => suggestionPopup.handleButtonClick(segmentId)
                  : undefined
              }
              onRevert={!isReadOnly && onRevertCorrection ? handleRevert : undefined}
              onSpeakerChange={editingEnabled ? handleSpeakerChange : undefined}
              pendingDeletedSegmentIds={pendingDeletedSegmentIds}
              selectedSegmentIds={selection.selectedIds}
              onToggleSelect={bulkDeleteEnabled ? selection.toggle : undefined}
              onDelete={editingEnabled && onDeleteSegments ? handleDeleteSegment : undefined}
              onUndoDelete={editingEnabled && onUndoDeleteSegment ? handleUndoDelete : undefined}
              onRestore={
                !isReadOnly && canDelete(resolvedRole) && onRestoreSegment
                  ? handleRestore
                  : undefined
              }
              onSplit={editingEnabled ? onSplitSegment : undefined}
              onUnsplit={editingEnabled ? onUnsplitSegment : undefined}
              getPlaybackTime={getPlaybackTime}
              onSegmentHoverStart={
                suggestionEnabled
                  ? (segmentId) => suggestionPopup.handleSegmentHoverStart(segmentId)
                  : undefined
              }
              onSegmentHoverEnd={
                suggestionEnabled ? suggestionPopup.handleSegmentHoverEnd : undefined
              }
              demonstrativeBadgeEnabled={suggestionEnabled && screenText.view?.status === 'COMPLETED'}
              suggestion={
                suggestionEnabled
                  ? {
                      isVisible: suggestionPopup.state.isVisible,
                      segmentId: suggestionPopup.state.segmentId,
                      suggestions: suggestionPopup.state.suggestions,
                      isLoading: suggestionPopup.state.isLoading,
                      hasError: suggestionPopup.state.hasError,
                      evidence: suggestionPopup.state.evidence,
                      onSelect: suggestionPopup.handleSelect,
                      onClose: suggestionPopup.closePopup,
                      onEditMode: suggestionPopup.handleEditMode,
                    }
                  : undefined
              }
            />
          </div>

          {/* TranscriptionDownload section */}
          {transcriptionApi && sessionId && sessionName && (
            <div className="border-t border-gray-200 p-4 bg-white">
              <TranscriptionDownload
                transcriptionApi={transcriptionApi}
                sessionId={sessionId}
                sessionName={sessionName}
              />
            </div>
          )}
        </div>
      </div>

      {/* Delete Media Confirm Dialog */}
      <DeleteConfirmDialog
        isOpen={deleteMediaDialogOpen}
        title={t('page.deleteMediaDialogTitle')}
        resourceName={mediaFileName || t('page.mediaFileFallbackName')}
        warningMessage={t('page.deleteMediaWarning')}
        onConfirm={handleDeleteMedia}
        onCancel={() => setDeleteMediaDialogOpen(false)}
      />

      {/* Delete Transcription Confirm Dialog */}
      <DeleteConfirmDialog
        isOpen={deleteTranscriptionDialogOpen}
        title={t('page.deleteTranscriptionDialogTitle')}
        resourceName={sessionName || t('page.transcriptionFallbackName')}
        warningMessage={t('page.deleteTranscriptionWarning')}
        onConfirm={handleDeleteTranscription}
        onCancel={() => setDeleteTranscriptionDialogOpen(false)}
      />
    </div>
  );
}

