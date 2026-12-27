import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import type { Segment } from '../types/segment';
import { sortSegmentsByTimestamp } from '../utils/segments';
import { mergeSpeakerLabels } from '../utils/speaker-labels';
import { getDeletedState } from '../utils/deleted-segments';
import { SegmentEditor } from './SegmentEditor';
import { SuggestionPopup } from './SuggestionPopup';
import { findDemonstratives } from '../utils/demonstrative-detection';
import type { SuggestionCandidate, SuggestionEvidence } from '../hooks/useSuggestionPopup';

export interface TranscriptionEditorProps {
  segments: Segment[];
  /** 話者ラベルのマスタ一覧。セグメント由来ラベルとの和集合を話者プルダウンの選択肢にする */
  masterSpeakerLabels?: string[];
  error?: { message: string } | null;
  isLoading?: boolean;
  highlightedSegmentId?: string | null;
  /** キーボードカーソルでフォーカス中のセグメント（Tab 移動） */
  focusedSegmentId?: string | null;
  searchQuery?: string;
  /**
   * 修正済みセグメントの表示専用データ（segmentId -> 修正前/修正後）。
   * 該当する segmentId を持つ SegmentEditor に渡し、修正前/修正後の並列表示に使う（Req 1, 2）。
   */
  displayCorrections?: Map<string, { originalText: string; correctedText: string }>;
  /**
   * 修正済み（確定操作済み）の segmentId 集合。
   * テキストが変化していなくても確定された Segment を「修正済」として表示するために使う。
   */
  correctedSegmentIds?: Set<string>;
  /** 編集中Segmentごとの編集テキスト（useInlineEdit の editingEntries 由来） */
  editTexts?: Map<string, string>;
  /** 編集開始（Segmentクリック / キーボード） */
  onStartEdit?: (segmentId: string, originalText: string) => void;
  /** 編集テキスト更新 */
  onUpdateText?: (segmentId: string, text: string) => void;
  /** 編集確定 */
  onConfirmEdit?: (segmentId: string, newText: string) => void;
  /** 編集キャンセル */
  onCancelEdit?: (segmentId: string) => void;
  /** Segmentクリック（メディアシーク用） */
  onSegmentClick?: (segmentId: string) => void;
  /** 修正候補ボタンクリック */
  onSuggestionRequest?: (segmentId: string, originalText: string) => void;
  /** 修正済みセグメントを修正前テキストに戻す（要件A） */
  onRevert?: (segmentId: string) => void;
  /** 話者ラベル変更確定 */
  onSpeakerChange?: (segmentId: string, beforeSpeaker: string, afterSpeaker: string) => void;
  /** Segmentホバー開始（候補自動表示） */
  onSegmentHoverStart?: (segmentId: string, originalText: string) => void;
  /** Segmentホバー終了 */
  onSegmentHoverEnd?: () => void;
  /** 自分の削除（Consensus 確定待ち）の segmentId 集合。削除済みとして薄く表示する */
  pendingDeletedSegmentIds?: Set<string>;
  /** セグメント削除（未指定なら削除ボタンを表示しない） */
  onDelete?: (segmentId: string) => void;
  /** 自分の削除（確定待ち）を取り消す */
  onUndoDelete?: (segmentId: string) => void;
  /** 確定した削除を復元する（TeamLeader 以上のみ渡す） */
  onRestore?: (segmentId: string) => void;
  /** セグメントを 2 つに分割する（成功で null、失敗で表示用メッセージ）。未指定なら分割ボタンを出さない */
  onSplit?: (
    segmentId: string,
    params: { splitIndex: number; splitTime?: number; secondSpeakerLabel: string }
  ) => Promise<string | null>;
  /** 分割を取り消す（成功で null、失敗で表示用メッセージ）。未指定なら取り消しボタンを出さない */
  onUnsplit?: (segmentId: string) => Promise<string | null>;
  /** 現在の再生位置（秒）を返す。分割ダイアログが分割時刻に使う */
  getPlaybackTime?: () => number | undefined;
  /** 一括操作のために選択されている segmentId 集合 */
  selectedSegmentIds?: Set<string>;
  /** 選択のトグル（指定時のみ各行にチェックボックスを表示）。extendRange は Shift+クリック */
  onToggleSelect?: (segmentId: string, extendRange: boolean) => void;
  /**
   * 指示語を含むセグメントに目印（バッジ）を出す。
   * 画面内テキストの抽出が完了していて、修正候補が使えるときだけ true にする。
   */
  demonstrativeBadgeEnabled?: boolean;
  /** 修正候補ポップアップの表示状態（対象セグメント直下に表示, Req 8.x） */
  suggestion?: {
    isVisible: boolean;
    segmentId: string | null;
    suggestions: SuggestionCandidate[];
    isLoading: boolean;
    hasError: boolean;
    evidence?: SuggestionEvidence;
    onSelect: (text: string) => void;
    onClose: () => void;
    onEditMode: () => void;
  };
}

/**
 * TranscriptionEditor - Segment一覧の表示・編集コンポーネント
 *
 * スクロール可能な形式でSegmentを表示し、空状態・エラー状態・ローディング状態を処理する。
 * 各SegmentはSegmentEditorとしてインライン編集可能で、話者ラベル編集・修正候補ボタンを統合する。
 *
 * Requirements: 1.4, 1.5, 1.6, 2.1, 2.2, 2.8, 2.9, 8.1, 8.2
 */
export function TranscriptionEditor({
  segments,
  error,
  isLoading = false,
  highlightedSegmentId,
  focusedSegmentId,
  searchQuery,
  displayCorrections,
  correctedSegmentIds,
  editTexts,
  onStartEdit,
  onUpdateText,
  onConfirmEdit,
  onCancelEdit,
  onSegmentClick,
  onSuggestionRequest,
  onRevert,
  onSpeakerChange,
  onSegmentHoverStart,
  onSegmentHoverEnd,
  demonstrativeBadgeEnabled = false,
  suggestion,
  masterSpeakerLabels,
  pendingDeletedSegmentIds,
  onDelete,
  onUndoDelete,
  onRestore,
  onSplit,
  onUnsplit,
  getPlaybackTime,
  selectedSegmentIds,
  onToggleSelect,
}: TranscriptionEditorProps) {
  const { t } = useTranslation('review');

  if (isLoading) {
    return (
      <div
        role="status"
        aria-label={t('editor.loadingAriaLabel')}
        className="flex items-center justify-center h-full p-8"
      >
        <div className="flex flex-col items-center gap-3">
          <div
            className="w-8 h-8 border-4 border-gray-200 border-t-blue-500 rounded-full animate-spin"
            aria-hidden="true"
          />
          <span className="text-sm text-gray-600">{t('editor.loading')}</span>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div
        role="alert"
        aria-label={t('editor.errorAriaLabel')}
        className="flex items-center justify-center h-full p-8"
      >
        <div className="text-center max-w-md">
          <p className="text-red-600 font-medium mb-1">
            {t('editor.loadFailed')}
          </p>
          <p className="text-sm text-red-500">{error.message}</p>
        </div>
      </div>
    );
  }

  if (segments.length === 0) {
    return (
      <div
        role="status"
        aria-label={t('editor.emptyAriaLabel')}
        className="flex items-center justify-center h-full p-8"
      >
        <p className="text-gray-500">{t('editor.emptyState')}</p>
      </div>
    );
  }

  const sortedSegments = sortSegmentsByTimestamp(segments);
  // Requirement 2.8: 話者ラベル編集用の既存ラベル一覧
  const availableSpeakerLabels = mergeSpeakerLabels(segments, masterSpeakerLabels);

  return (
    <div
      role="list"
      aria-label={t('editor.listAriaLabel')}
      data-scroll-container
      className="overflow-y-auto h-full"
    >
      {sortedSegments.map((segment) => {
        const isEditing = editTexts?.has(segment.segmentId) ?? false;
        const displayCorrection = displayCorrections?.get(segment.segmentId);
        const isCorrected = correctedSegmentIds?.has(segment.segmentId) ?? false;
        const showSuggestion =
          suggestion?.isVisible === true &&
          suggestion.segmentId === segment.segmentId;
        // 確定済みセグメント（強制確定含む）は読み取り専用。確定結果を表示し、
        // 編集・候補・話者変更・修正前に戻す操作を抑止する
        // (force-confirm-consensus-display-fix, Req 2.3)。再生同期用の
        // onSegmentClick は維持する。
        const isConfirmed = segment.consensusStatus === 'CONFIRMED';
        // 削除済み（確定・確定待ち）の行は編集系操作を出さない。
        const deletedState = getDeletedState(segment, pendingDeletedSegmentIds);
        const isDeleted = deletedState !== null;
        return (
          <Fragment key={segment.segmentId}>
            <SegmentEditor
              segment={segment}
              isHighlighted={highlightedSegmentId === segment.segmentId}
              isFocused={focusedSegmentId === segment.segmentId}
              isEditing={isEditing}
              editText={editTexts?.get(segment.segmentId)}
              searchQuery={searchQuery}
              displayCorrection={displayCorrection}
              isCorrected={isCorrected}
              availableSpeakerLabels={availableSpeakerLabels}
              onStartEdit={isConfirmed || isDeleted ? undefined : onStartEdit}
              onUpdateText={isConfirmed || isDeleted ? undefined : onUpdateText}
              onConfirm={isConfirmed || isDeleted ? undefined : onConfirmEdit}
              onCancel={isConfirmed || isDeleted ? undefined : onCancelEdit}
              onClick={onSegmentClick}
              onSuggestionRequest={isConfirmed || isDeleted ? undefined : onSuggestionRequest}
              hasDemonstrative={
                demonstrativeBadgeEnabled &&
                !isCorrected &&
                !displayCorrection &&
                findDemonstratives(segment.originalText).length > 0
              }
              onRevert={isConfirmed || isDeleted ? undefined : onRevert}
              onSpeakerChange={isConfirmed || isDeleted ? undefined : onSpeakerChange}
              onHoverStart={isConfirmed || isDeleted ? undefined : onSegmentHoverStart}
              onHoverEnd={isConfirmed || isDeleted ? undefined : onSegmentHoverEnd}
              deletedState={deletedState}
              onDelete={isConfirmed || isDeleted ? undefined : onDelete}
              onUndoDelete={onUndoDelete}
              onRestore={onRestore}
              // 分割・取り消しを止めるのは本文が実際に変わった修正だけ。修正せずに確定した・修正前に戻した
              // セグメントは対象にできる（サーバーも同じ基準で判定する）。
              onSplit={
                isConfirmed || isDeleted || isEditing || displayCorrection ? undefined : onSplit
              }
              onUnsplit={
                isConfirmed || isDeleted || isEditing || displayCorrection ? undefined : onUnsplit
              }
              getPlaybackTime={getPlaybackTime}
              isSelected={selectedSegmentIds?.has(segment.segmentId) ?? false}
              onToggleSelect={isConfirmed || isDeleted ? undefined : onToggleSelect}
            />
            {/* 修正候補は対象セグメントの直下に表示する (Req 8.x) */}
            {/* list の直接の子は listitem である必要があるため、wrapper に role="listitem" を付与 */}
            {showSuggestion && suggestion && (
              <div role="listitem">
                <SuggestionPopup
                  segmentId={segment.segmentId}
                  suggestions={suggestion.suggestions}
                  isLoading={suggestion.isLoading}
                  hasError={suggestion.hasError}
                  evidence={suggestion.evidence}
                  onSelect={suggestion.onSelect}
                  onClose={suggestion.onClose}
                  onEditMode={suggestion.onEditMode}
                />
              </div>
            )}
          </Fragment>
        );
      })}
    </div>
  );
}
