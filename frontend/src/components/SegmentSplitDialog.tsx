import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Segment } from '../types/segment';
import { formatTimestamp } from '../utils/segments';

/** 「新しい話者ラベル」を選ぶための select の値 */
const NEW_SPEAKER_OPTION = '__new__';

export interface SegmentSplitDialogProps {
  segment: Segment;
  /** セッション内の既存話者ラベル一覧 */
  availableSpeakerLabels: string[];
  /** ダイアログを開いた時点の再生位置（秒）。未取得なら undefined */
  playbackTime?: number;
  /**
   * 分割を実行する。成功で null、失敗で表示用エラーメッセージを返す。
   * 成功時はダイアログを閉じる。
   */
  onSubmit: (params: {
    splitIndex: number;
    splitTime?: number;
    secondSpeakerLabel: string;
  }) => Promise<string | null>;
  onClose: () => void;
}

/**
 * SegmentSplitDialog - セグメントを 2 つに分割するダイアログ
 *
 * 本文上でカーソル（クリック位置）を置いた位置で前半と後半に分ける。
 * 後半の話者は必須で、既存ラベルから選ぶか新しいラベルを入力する。
 * 再生位置がセグメントの範囲内なら再生位置を分割時刻に使い、範囲外なら
 * サーバーが文字位置から時刻を推定する。
 */
export function SegmentSplitDialog({
  segment,
  availableSpeakerLabels,
  playbackTime,
  onSubmit,
  onClose,
}: SegmentSplitDialogProps) {
  const { t } = useTranslation('review');
  const textRef = useRef<HTMLTextAreaElement>(null);
  const [splitIndex, setSplitIndex] = useState<number | null>(null);
  const defaultSpeaker =
    availableSpeakerLabels.find((label) => label !== segment.speakerLabel) ?? NEW_SPEAKER_OPTION;
  const [speakerChoice, setSpeakerChoice] = useState(defaultSpeaker);
  const [newSpeaker, setNewSpeaker] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const text = segment.originalText;
  const usePlaybackTime =
    typeof playbackTime === 'number' &&
    playbackTime > segment.startTime &&
    playbackTime < segment.endTime;

  useEffect(() => {
    textRef.current?.focus();
  }, []);

  const handleCursorChange = useCallback(() => {
    const el = textRef.current;
    if (!el) return;
    setSplitIndex(el.selectionStart);
  }, []);

  const secondSpeakerLabel =
    speakerChoice === NEW_SPEAKER_OPTION ? newSpeaker.trim() : speakerChoice;

  // 前半・後半のどちらも空にならない位置だけを有効にする（サーバーと同じ判定）
  const parts = useMemo(() => {
    if (splitIndex === null || splitIndex <= 0 || splitIndex >= text.length) return null;
    const first = text.slice(0, splitIndex).trim();
    const second = text.slice(splitIndex).trim();
    return first && second ? { first, second } : null;
  }, [splitIndex, text]);

  const canSubmit = parts !== null && secondSpeakerLabel !== '' && !isSubmitting;

  const handleSubmit = useCallback(async () => {
    if (!canSubmit || splitIndex === null) return;
    setIsSubmitting(true);
    setErrorMessage(null);
    const error = await onSubmit({
      splitIndex,
      ...(usePlaybackTime ? { splitTime: playbackTime } : {}),
      secondSpeakerLabel,
    });
    setIsSubmitting(false);
    if (error === null) {
      onClose();
    } else {
      setErrorMessage(error);
    }
  }, [canSubmit, splitIndex, usePlaybackTime, playbackTime, secondSpeakerLabel, onSubmit, onClose]);

  const titleId = `split-title-${segment.segmentId}`;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') onClose();
      }}
    >
      <div className="bg-white rounded-lg shadow-xl p-6 w-full max-w-lg mx-4 space-y-4">
        <h3 id={titleId} className="text-lg font-semibold text-gray-900">
          {t('segmentSplit.title')}
        </h3>
        <p className="text-sm text-gray-600">{t('segmentSplit.instruction')}</p>

        <textarea
          ref={textRef}
          readOnly
          value={text}
          rows={3}
          onClick={handleCursorChange}
          onKeyUp={handleCursorChange}
          onSelect={handleCursorChange}
          aria-label={t('segmentSplit.textAriaLabel')}
          className="w-full text-sm text-gray-900 border border-gray-300 rounded px-2 py-1 focus:outline-none focus:ring-2 focus:ring-blue-400"
        />

        <div className="space-y-1 text-sm" aria-live="polite">
          <div>
            <span className="font-medium text-gray-700">{t('segmentSplit.firstPart')}: </span>
            <span className="text-gray-900">{parts?.first ?? '—'}</span>
          </div>
          <div>
            <span className="font-medium text-gray-700">{t('segmentSplit.secondPart')}: </span>
            <span className="text-gray-900">{parts?.second ?? '—'}</span>
          </div>
        </div>

        {segment.originalSpeakerLabel !== undefined && (
          <p
            role="status"
            className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1"
          >
            {t('segmentSplit.speakerRevertNotice', {
              original: segment.originalSpeakerLabel || t('segmentSplit.noSpeaker'),
              current: segment.speakerLabel || t('segmentSplit.noSpeaker'),
            })}
          </p>
        )}

        <p className="text-xs text-gray-500">
          {usePlaybackTime
            ? t('segmentSplit.timeFromPlayback', { time: formatTimestamp(playbackTime as number) })
            : t('segmentSplit.timeEstimated')}
        </p>

        <div className="space-y-2">
          <label className="block text-sm font-medium text-gray-700" htmlFor={`${titleId}-speaker`}>
            {t('segmentSplit.secondSpeaker')}
          </label>
          <select
            id={`${titleId}-speaker`}
            value={speakerChoice}
            onChange={(e) => setSpeakerChoice(e.target.value)}
            className="w-full text-sm border border-gray-300 rounded px-2 py-1 focus:outline-none focus:ring-2 focus:ring-blue-400"
          >
            {availableSpeakerLabels.map((label) => (
              <option key={label} value={label}>
                {label}
              </option>
            ))}
            <option value={NEW_SPEAKER_OPTION}>{t('segmentSplit.newSpeaker')}</option>
          </select>
          {speakerChoice === NEW_SPEAKER_OPTION && (
            <input
              type="text"
              value={newSpeaker}
              maxLength={100}
              onChange={(e) => setNewSpeaker(e.target.value)}
              aria-label={t('segmentSplit.newSpeakerAriaLabel')}
              className="w-full text-sm border border-gray-300 rounded px-2 py-1 focus:outline-none focus:ring-2 focus:ring-blue-400"
            />
          )}
        </div>

        {errorMessage && (
          <p role="alert" className="text-sm text-red-700">
            {errorMessage}
          </p>
        )}

        <div className="flex gap-2 justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm font-medium text-gray-700 bg-gray-200 rounded hover:bg-gray-300 focus:outline-none focus:ring-2 focus:ring-gray-400 transition-colors"
          >
            {t('segmentSplit.cancel')}
          </button>
          <button
            type="button"
            onClick={() => void handleSubmit()}
            disabled={!canSubmit}
            className="px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-400 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {t('segmentSplit.submit')}
          </button>
        </div>
      </div>
    </div>
  );
}
