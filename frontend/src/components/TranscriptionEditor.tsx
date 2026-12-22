import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import type { Segment } from '../types/segment';
import { sortSegmentsByTimestamp } from '../utils/segments';
import { mergeSpeakerLabels } from '../utils/speaker-labels';
import { SegmentEditor } from './SegmentEditor';
import { SuggestionPopup } from './SuggestionPopup';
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
  suggestion,
  masterSpeakerLabels,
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
              onStartEdit={isConfirmed ? undefined : onStartEdit}
              onUpdateText={isConfirmed ? undefined : onUpdateText}
              onConfirm={isConfirmed ? undefined : onConfirmEdit}
              onCancel={isConfirmed ? undefined : onCancelEdit}
              onClick={onSegmentClick}
              onSuggestionRequest={isConfirmed ? undefined : onSuggestionRequest}
              onRevert={isConfirmed ? undefined : onRevert}
              onSpeakerChange={isConfirmed ? undefined : onSpeakerChange}
              onHoverStart={isConfirmed ? undefined : onSegmentHoverStart}
              onHoverEnd={isConfirmed ? undefined : onSegmentHoverEnd}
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
