import { useRef, useEffect, useState, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  PREFETCH_RETRY_INTERVAL_MS,
  decideIdleAction,
  decideSeekAction,
  prefetchDelayMs,
  recoveryReducer,
  remainingSeconds,
  type RecoveryEvent,
  type RecoveryState,
} from '../utils/media-url-expiry';

export interface MediaPlayerProps {
  mediaUrl: string | null;
  /** mediaUrl の有効期限（ISO 8601）。先回り更新のタイミング判定に使う。 */
  mediaUrlExpiresAt?: string | null;
  mediaType?: 'audio' | 'video';
  onTimeUpdate?: (currentTime: number) => void;
  onError?: (error: string) => void;
  /**
   * 読み込み失敗時（署名付きURLの失効など）に新しいURLを取得するコールバック。
   * 新しいURLが取得できれば再生位置を復元して再読み込みし、null ならエラー表示にする。
   */
  onRefreshUrl?: () => Promise<{ url: string; expiresAt: string } | null>;
  onPlayStateChange?: (isPlaying: boolean) => void;
  seekTo?: number | null;
  /**
   * 外部からの再生/一時停止トグル要求。値が変化するたびにトグルを実行する
   * （seekTo と同じく「変化を検知して副作用を起こす」パターン）。
   * ReviewPage の Space ショートカットから使う。
   */
  playToggleSignal?: number;
}

/**
 * Detect media type from URL extension.
 * Returns 'video' for known video extensions, 'audio' otherwise.
 */
function detectMediaType(url: string): 'audio' | 'video' {
  const videoExtensions = ['.mp4', '.webm', '.mkv', '.avi', '.mov'];
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    if (videoExtensions.some((ext) => pathname.endsWith(ext))) {
      return 'video';
    }
  } catch {
    // If URL parsing fails, fall back to audio
  }
  return 'audio';
}

interface ResumeState {
  time: number;
  wasPlaying: boolean;
  playbackRate: number;
}

const PLAYBACK_SPEEDS = [0.5, 1.0, 1.25, 1.5, 2.0] as const;

/**
 * MediaPlayer - 音声・動画の再生コンポーネント
 * CloudFront Signed URL 経由でメディアストリーミングを行い、
 * 再生・一時停止・シーク・速度変更を提供する。
 * Requirements: 4.4, 4.7, 4.8
 */
export function MediaPlayer({
  mediaUrl,
  mediaUrlExpiresAt,
  mediaType,
  onTimeUpdate,
  onError,
  onRefreshUrl,
  onPlayStateChange,
  seekTo,
  playToggleSignal,
}: MediaPlayerProps) {
  const { t } = useTranslation('review');
  const mediaRef = useRef<HTMLAudioElement | HTMLVideoElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1.0);
  const [hasError, setHasError] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const recoveryRef = useRef<RecoveryState>({ attempted: false });

  // 再生に使用中のURLと有効期限。prop が変わったら置き換える（render 中の派生 state 更新）。
  const [activeUrl, setActiveUrl] = useState<string | null>(mediaUrl);
  const [activeExpiresAt, setActiveExpiresAt] = useState<string | null>(mediaUrlExpiresAt ?? null);
  const [prevProps, setPrevProps] = useState({ mediaUrl, mediaUrlExpiresAt });
  if (prevProps.mediaUrl !== mediaUrl || prevProps.mediaUrlExpiresAt !== mediaUrlExpiresAt) {
    setPrevProps({ mediaUrl, mediaUrlExpiresAt });
    setActiveUrl(mediaUrl);
    setActiveExpiresAt(mediaUrlExpiresAt ?? null);
  }
  const resumeRef = useRef<ResumeState | null>(null);
  // 先回り取得した未適用のURL（5.3 で使用）。差し替え時に空にする。
  const pendingRef = useRef<{ url: string; expiresAt: string } | null>(null);

  // 現在の要素から再生位置・再生状態・再生速度を取得する（速度は state を正とする）
  const captureResume = useCallback((): ResumeState => {
    const el = mediaRef.current;
    return {
      time: el && isFinite(el.currentTime) ? el.currentTime : 0,
      wasPlaying: el ? !el.paused : false,
      playbackRate,
    };
  }, [playbackRate]);

  // URL を差し替える。再読み込み後（loadedmetadata）に resume を復元する。
  const applyUrl = useCallback(
    (next: { url: string; expiresAt: string }, resume: ResumeState) => {
      resumeRef.current = resume;
      pendingRef.current = null;
      setActiveExpiresAt(next.expiresAt);
      if (next.url === activeUrl) {
        // URL 文字列が同じ場合は src の変更で再読み込みされないため、明示的に読み込み直す
        mediaRef.current?.load();
      } else {
        setActiveUrl(next.url);
      }
    },
    [activeUrl],
  );

  // 最新の onRefreshUrl を ref で参照する（コールバックの identity 変化でタイマーを張り直さない）
  const onRefreshUrlRef = useRef(onRefreshUrl);
  useEffect(() => {
    onRefreshUrlRef.current = onRefreshUrl;
  }, [onRefreshUrl]);
  const hasRefreshUrl = !!onRefreshUrl;

  // 一時停止中に保持URLがあれば、位置・再生速度を保って差し替える。
  // 再生状態は state ではなく要素の実際の状態（el.paused）で判定する。
  const seekRefreshCountRef = useRef(0);
  const swapIfIdle = useCallback(() => {
    // シーク起因の取得中、または差し替え後の復元待ち（loadedmetadata 前）は、位置を失わないよう差し替えない
    if (seekRefreshCountRef.current > 0 || resumeRef.current) return;
    const el = mediaRef.current;
    const pending = pendingRef.current;
    const isPlayingNow = el ? !el.paused : false;
    if (decideIdleAction({ isPlaying: isPlayingNow, hasPending: !!pending }) !== 'swap') return;
    if (!pending) return;
    applyUrl(pending, { ...captureResume(), wasPlaying: false });
  }, [applyUrl, captureResume]);

  // 先回り取得の完了後に呼ばれる hook ポイント（最新の swapIfIdle を参照する）
  const onPrefetchedRef = useRef<() => void>(() => {});
  useEffect(() => {
    onPrefetchedRef.current = swapIfIdle;
  }, [swapIfIdle]);

  const prefetchInFlightRef = useRef(false);
  // 現在有効な先回り取得スケジューラの「再試行」入口（effect が張り直された後の失敗を拾う）
  const prefetchRetryRef = useRef<(() => void) | null>(null);

  // 親から新しい mediaUrl が渡されたら、保持中の先回り取得URLは破棄する
  useEffect(() => {
    pendingRef.current = null;
  }, [mediaUrl, mediaUrlExpiresAt]);

  // 先回り取得: 残り有効期間が 60 秒以下になったら新URLを取得して pendingRef に保持する。
  // 差し替えはここでは行わない。失敗時はエラー表示せず、期限まで一定間隔で再試行する。
  useEffect(() => {
    if (!activeExpiresAt || !hasRefreshUrl) return;
    const expiresAt = activeExpiresAt;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const clearTimer = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const isExpired = () => remainingSeconds(expiresAt, Date.now()) <= 0;

    const run = async () => {
      timer = null;
      if (cancelled || pendingRef.current || prefetchInFlightRef.current || isExpired()) return;
      prefetchInFlightRef.current = true;
      let result: { url: string; expiresAt: string } | null = null;
      try {
        result = (await onRefreshUrlRef.current?.()) ?? null;
      } catch {
        result = null;
      } finally {
        prefetchInFlightRef.current = false;
      }
      if (result) {
        if (!pendingRef.current) {
          pendingRef.current = result;
          onPrefetchedRef.current();
        }
        return;
      }
      if (cancelled) {
        // 実行中に effect が張り直された場合は、最新のスケジューラに再試行を任せる
        prefetchRetryRef.current?.();
        return;
      }
      retry();
    };

    const retry = () => {
      clearTimer();
      if (cancelled || pendingRef.current || isExpired()) return;
      timer = setTimeout(() => void run(), PREFETCH_RETRY_INTERVAL_MS);
    };

    const schedule = () => {
      clearTimer();
      if (cancelled || pendingRef.current) return;
      const remaining = remainingSeconds(expiresAt, Date.now());
      if (remaining <= 0) return; // 期限切れ後は先回りしない（エラー時再取得に任せる）
      timer = setTimeout(() => void run(), prefetchDelayMs(remaining));
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') schedule();
    };

    prefetchRetryRef.current = retry;
    document.addEventListener('visibilitychange', handleVisibility);
    schedule();

    return () => {
      cancelled = true;
      clearTimer();
      document.removeEventListener('visibilitychange', handleVisibility);
      if (prefetchRetryRef.current === retry) prefetchRetryRef.current = null;
    };
  }, [activeExpiresAt, hasRefreshUrl]);

  // Determine effective media type: explicit prop > URL detection > default 'audio'
  const effectiveMediaType = useMemo(() => {
    if (mediaType) return mediaType;
    if (activeUrl) return detectMediaType(activeUrl);
    return 'audio';
  }, [mediaType, activeUrl]);

  // Handle seekTo prop changes from external sources (e.g., segment click)
  // 最新の activeExpiresAt / applyUrl / captureResume を参照する ref（effect は seekTo の変化でのみ走らせる）
  const seekContextRef = useRef({ activeExpiresAt, applyUrl, captureResume });
  useEffect(() => {
    seekContextRef.current = { activeExpiresAt, applyUrl, captureResume };
  }, [activeExpiresAt, applyUrl, captureResume]);
  // 最新のシーク要求のみ有効にするためのトークン
  const seekTokenRef = useRef(0);

  useEffect(() => {
    // seekTo が null に戻っても進行中のシーク要求を無効にしない（トークンは実際にシークを開始するときだけ進める）
    if (seekTo == null || !mediaRef.current || hasError) return;
    const token = ++seekTokenRef.current;
    const target = seekTo;
    const { activeExpiresAt: expiresAt } = seekContextRef.current;

    const plainSeek = () => {
      if (mediaRef.current) mediaRef.current.currentTime = target;
    };
    const resumeAt = (): ResumeState => ({ ...seekContextRef.current.captureResume(), time: target });

    const remaining = expiresAt ? remainingSeconds(expiresAt, Date.now()) : NaN;
    const hasPending = !!pendingRef.current;
    const action =
      !onRefreshUrlRef.current || !Number.isFinite(remaining)
        ? 'seek-only'
        : decideSeekAction({ remainingSec: remaining, hasPending });

    if (action === 'swap-pending' && pendingRef.current) {
      seekContextRef.current.applyUrl(pendingRef.current, resumeAt());
      return;
    }
    if (action === 'refresh-then-swap') {
      seekRefreshCountRef.current += 1;
      void (async () => {
        let result: { url: string; expiresAt: string } | null = null;
        try {
          result = (await onRefreshUrlRef.current?.()) ?? null;
        } catch {
          result = null;
        } finally {
          seekRefreshCountRef.current -= 1;
        }
        if (token !== seekTokenRef.current) return; // 後続のシークに置き換えられた
        if (result) {
          seekContextRef.current.applyUrl(result, resumeAt());
        } else {
          plainSeek();
        }
      })();
      return;
    }
    plainSeek();
  }, [seekTo, hasError]);

  // Handle playback rate changes
  useEffect(() => {
    if (mediaRef.current) {
      mediaRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate]);

  const handleTimeUpdate = useCallback(() => {
    if (mediaRef.current) {
      const time = mediaRef.current.currentTime;
      setCurrentTime(time);
      onTimeUpdate?.(time);
    }
  }, [onTimeUpdate]);

  // 再生状態の表示用 state を更新し、変化があるときだけ通知する
  const isPlayingRef = useRef(false);
  const setIsPlayingSynced = useCallback(
    (value: boolean) => {
      const changed = isPlayingRef.current !== value;
      isPlayingRef.current = value;
      setIsPlaying(value);
      if (changed) onPlayStateChange?.(value);
    },
    [onPlayStateChange],
  );

  const handleLoadedMetadata = useCallback(() => {
    const el = mediaRef.current;
    if (!el) return;
    setDuration(el.duration);
    recoveryRef.current = recoveryReducer(recoveryRef.current, 'metadata-loaded').state;
    // URL 再取得後の再読み込みなら、失敗時点の再生位置・再生状態を復元する
    const resume = resumeRef.current;
    if (resume) {
      resumeRef.current = null;
      el.currentTime = resume.time;
      el.playbackRate = resume.playbackRate;
      if (resume.wasPlaying) {
        // 自動再生がブロックされた場合は一時停止状態のままにする
        // 失敗時は一時停止に戻した後で、保持URLの差し替えを再評価する
        void Promise.resolve(el.play()).catch(() => {
          setIsPlayingSynced(false);
          onPrefetchedRef.current();
        });
      } else {
        // 復元後に一時停止中で保持URLがあれば、次の操作を待たずに差し替える
        onPrefetchedRef.current();
      }
    }
  }, [setIsPlayingSynced]);

  const handlePlay = useCallback(() => {
    isPlayingRef.current = true;
    setIsPlaying(true);
    onPlayStateChange?.(true);
  }, [onPlayStateChange]);

  const handlePause = useCallback(() => {
    isPlayingRef.current = false;
    setIsPlaying(false);
    onPlayStateChange?.(false);
    // 再生中に溜まった保持URLを、一時停止（メディア終端を含む）のタイミングで適用する
    swapIfIdle();
  }, [onPlayStateChange, swapIfIdle]);

  // pause イベントなしで要素が停止した場合（ソース差し替え等）も表示を実状態に合わせる
  const handleEmptied = useCallback(() => {
    setIsPlayingSynced(false);
  }, [setIsPlayingSynced]);

  const failWithError = useCallback(() => {
    setHasError(true);
    const message = t('mediaPlayer.loadError');
    setErrorMessage(message);
    onError?.(message);
  }, [onError, t]);

  // 署名付きURL失効などで読み込みに失敗した場合、URL を再取得して再生位置を復元する。
  // 遷移は recoveryReducer に従い、再取得は「正常に読み込めるまで」1回に限定する。
  const handleMediaError = useCallback(async () => {
    const dispatch = (event: RecoveryEvent) => {
      const result = recoveryReducer(recoveryRef.current, event);
      recoveryRef.current = result.state;
      return result.effect;
    };
    const showError = () => {
      resumeRef.current = null;
      failWithError();
    };
    if (!onRefreshUrl) {
      showError();
      return;
    }
    if (dispatch('load-error') !== 'refresh') {
      showError();
      return;
    }
    const resume = captureResume();
    // 先回り取得済みのURLがあれば取得し直さずに使う（試行は1回として数え済み）
    const pending = pendingRef.current;
    if (pending) {
      applyUrl(pending, resume);
      return;
    }
    let refreshed: { url: string; expiresAt: string } | null = null;
    try {
      refreshed = (await onRefreshUrl()) ?? null;
    } catch {
      refreshed = null;
    }
    if (!refreshed) {
      dispatch('refresh-failed');
      showError();
      return;
    }
    applyUrl(refreshed, resume);
  }, [onRefreshUrl, captureResume, applyUrl, failWithError]);

  const togglePlayPause = useCallback(() => {
    const el = mediaRef.current;
    if (!el || hasError) return;
    // state ではなく要素の実際の状態で判定する
    if (el.paused) {
      // play() が reject されても未処理 rejection にせず、一時停止状態のままにする
      void Promise.resolve(el.play()).catch(() => {
        setIsPlayingSynced(false);
      });
    } else {
      el.pause();
    }
  }, [hasError, setIsPlayingSynced]);

  // 外部トグル要求（Space ショートカット）。playToggleSignal の変化で再生状態を切り替える。
  // 初期マウント時（undefined → 値なし）は何もしないよう、前回値と比較する。
  const prevToggleSignalRef = useRef<number | undefined>(playToggleSignal);
  useEffect(() => {
    if (playToggleSignal === undefined) return;
    if (prevToggleSignalRef.current === playToggleSignal) return;
    prevToggleSignalRef.current = playToggleSignal;
    togglePlayPause();
  }, [playToggleSignal, togglePlayPause]);

  const handleSeek = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    if (!mediaRef.current || hasError) return;
    const newTime = parseFloat(e.target.value);
    mediaRef.current.currentTime = newTime;
    setCurrentTime(newTime);
  }, [hasError]);

  const handleSpeedChange = useCallback((speed: number) => {
    setPlaybackRate(speed);
  }, []);

  const formatTime = (seconds: number): string => {
    if (!isFinite(seconds) || isNaN(seconds)) return '00:00';
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  // If there's an error, show error message
  if (hasError) {
    return (
      <div
        className="p-4 bg-red-50 border border-red-200 rounded-lg"
        role="alert"
        aria-label={t('mediaPlayer.errorAriaLabel')}
      >
        <p className="text-sm text-red-700">
          {errorMessage || t('mediaPlayer.loadError')}
        </p>
      </div>
    );
  }

  // If no URL provided, show unavailable message
  if (!activeUrl) {
    return (
      <div
        className="p-4 bg-yellow-50 border border-yellow-200 rounded-lg"
        role="status"
        aria-label={t('mediaPlayer.unavailableAriaLabel')}
      >
        <p className="text-sm text-yellow-700">
          {t('mediaPlayer.unavailable')}
        </p>
      </div>
    );
  }

  const mediaProps = {
    ref: mediaRef as React.RefObject<HTMLAudioElement & HTMLVideoElement>,
    src: activeUrl,
    onTimeUpdate: handleTimeUpdate,
    onLoadedMetadata: handleLoadedMetadata,
    onPlay: handlePlay,
    onPause: handlePause,
    onEmptied: handleEmptied,
    onError: handleMediaError,
    preload: 'metadata' as const,
    'aria-label': t('mediaPlayer.playerAriaLabel'),
  };

  return (
    <div
      className="flex flex-col gap-3 p-4 bg-gray-50 rounded-lg border border-gray-200"
      role="region"
      aria-label={t('mediaPlayer.playerAriaLabel')}
    >
      {/* Media element */}
      {effectiveMediaType === 'video' ? (
        <video
          {...mediaProps}
          ref={mediaRef as React.RefObject<HTMLVideoElement>}
          className="w-full rounded bg-black max-h-64"
        />
      ) : (
        <audio
          {...mediaProps}
          ref={mediaRef as React.RefObject<HTMLAudioElement>}
          className="hidden"
        />
      )}

      {/* Controls */}
      <div className="flex items-center gap-3">
        {/* Play/Pause button */}
        <button
          type="button"
          onClick={togglePlayPause}
          aria-label={isPlaying ? t('mediaPlayer.pause') : t('mediaPlayer.play')}
          className="flex items-center justify-center w-10 h-10 rounded-full bg-blue-600 text-white hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 transition-colors"
        >
          {isPlaying ? (
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 24 24"
              fill="currentColor"
              className="w-5 h-5"
              aria-hidden="true"
            >
              <path
                fillRule="evenodd"
                d="M6.75 5.25a.75.75 0 0 1 .75-.75H9a.75.75 0 0 1 .75.75v13.5a.75.75 0 0 1-.75.75H7.5a.75.75 0 0 1-.75-.75V5.25Zm7.5 0A.75.75 0 0 1 15 4.5h1.5a.75.75 0 0 1 .75.75v13.5a.75.75 0 0 1-.75.75H15a.75.75 0 0 1-.75-.75V5.25Z"
                clipRule="evenodd"
              />
            </svg>
          ) : (
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 24 24"
              fill="currentColor"
              className="w-5 h-5"
              aria-hidden="true"
            >
              <path
                fillRule="evenodd"
                d="M4.5 5.653c0-1.427 1.529-2.33 2.779-1.643l11.54 6.347c1.295.712 1.295 2.573 0 3.286L7.28 19.99c-1.25.687-2.779-.217-2.779-1.643V5.653Z"
                clipRule="evenodd"
              />
            </svg>
          )}
        </button>

        {/* Time display */}
        <span
          className="text-xs font-mono text-gray-600 min-w-[90px]"
          aria-label={t('mediaPlayer.playbackTime')}
          aria-live="polite"
        >
          {formatTime(currentTime)} / {formatTime(duration)}
        </span>

        {/* Seek slider */}
        <input
          type="range"
          min={0}
          max={duration || 0}
          step={0.1}
          value={currentTime}
          onChange={handleSeek}
          aria-label={t('mediaPlayer.seek')}
          aria-valuemin={0}
          aria-valuemax={duration}
          aria-valuenow={currentTime}
          aria-valuetext={`${formatTime(currentTime)} / ${formatTime(duration)}`}
          className="flex-1 h-2 bg-gray-200 rounded-lg appearance-none cursor-pointer accent-blue-600"
        />

        {/* Playback speed selector */}
        <div className="flex items-center gap-1" role="group" aria-label={t('mediaPlayer.playbackSpeed')}>
          {PLAYBACK_SPEEDS.map((speed) => (
            <button
              key={speed}
              type="button"
              onClick={() => handleSpeedChange(speed)}
              aria-label={t('mediaPlayer.speedAriaLabel', { speed })}
              aria-pressed={playbackRate === speed}
              className={`px-2 py-1 text-xs rounded font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500 ${
                playbackRate === speed
                  ? 'bg-blue-600 text-white'
                  : 'bg-gray-200 text-gray-700 hover:bg-gray-300'
              }`}
            >
              {speed}x
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
