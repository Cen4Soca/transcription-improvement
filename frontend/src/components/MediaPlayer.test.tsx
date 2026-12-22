import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import i18n from '../i18n';
import { MediaPlayer, type MediaPlayerProps } from './MediaPlayer';

const tm = (key: string, opts?: Record<string, unknown>) =>
  i18n.t(`review:mediaPlayer.${key}`, opts);
const speedName = (speed: number) => tm('speedAriaLabel', { speed });

// Mock HTMLMediaElement methods
beforeEach(() => {
  // Mock play/pause on HTMLMediaElement prototype
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  Object.defineProperty(HTMLMediaElement.prototype, 'duration', {
    get() {
      return 120;
    },
    configurable: true,
  });
});

describe('MediaPlayer', () => {
  const defaultProps = {
    mediaUrl: 'https://cdn.example.com/media/test.mp3',
    mediaType: 'audio' as const,
  };

  it('renders media player when mediaUrl is provided', () => {
    render(<MediaPlayer {...defaultProps} />);

    expect(screen.getByRole('region', { name: tm('playerAriaLabel') })).toBeInTheDocument();
  });

  it('shows unavailable message when mediaUrl is null', () => {
    render(<MediaPlayer mediaUrl={null} />);

    expect(screen.queryByRole('region', { name: tm('playerAriaLabel') })).not.toBeInTheDocument();
    expect(screen.getByRole('status', { name: tm('unavailableAriaLabel') })).toBeInTheDocument();
    expect(screen.getByText(tm('unavailable'))).toBeInTheDocument();
  });

  it('renders play button initially', () => {
    render(<MediaPlayer {...defaultProps} />);

    expect(screen.getByRole('button', { name: tm('play') })).toBeInTheDocument();
  });

  it('renders all playback speed buttons', () => {
    render(<MediaPlayer {...defaultProps} />);

    expect(screen.getByRole('button', { name: speedName(0.5) })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: speedName(1) })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: speedName(1.25) })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: speedName(1.5) })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: speedName(2) })).toBeInTheDocument();
  });

  it('marks 1.0x speed as active by default', () => {
    render(<MediaPlayer {...defaultProps} />);

    const activeButton = screen.getByRole('button', { name: speedName(1) });
    expect(activeButton).toHaveAttribute('aria-pressed', 'true');
  });

  it('renders seek slider', () => {
    render(<MediaPlayer {...defaultProps} />);

    expect(screen.getByRole('slider', { name: tm('seek') })).toBeInTheDocument();
  });

  it('calls onPlayStateChange when play is triggered', async () => {
    const onPlayStateChange = vi.fn();
    render(<MediaPlayer {...defaultProps} onPlayStateChange={onPlayStateChange} />);

    const playButton = screen.getByRole('button', { name: tm('play') });
    await userEvent.click(playButton);

    // Simulate the play event firing
    const audio = document.querySelector('audio')!;
    fireEvent.play(audio);

    expect(onPlayStateChange).toHaveBeenCalledWith(true);
  });

  it('calls onPlayStateChange when pause is triggered', () => {
    const onPlayStateChange = vi.fn();
    render(<MediaPlayer {...defaultProps} onPlayStateChange={onPlayStateChange} />);

    const audio = document.querySelector('audio')!;
    fireEvent.pause(audio);

    expect(onPlayStateChange).toHaveBeenCalledWith(false);
  });

  it('calls onTimeUpdate during playback', () => {
    const onTimeUpdate = vi.fn();
    render(<MediaPlayer {...defaultProps} onTimeUpdate={onTimeUpdate} />);

    const audio = document.querySelector('audio')!;
    Object.defineProperty(audio, 'currentTime', { value: 42.5, writable: true });
    fireEvent.timeUpdate(audio);

    expect(onTimeUpdate).toHaveBeenCalledWith(42.5);
  });

  it('changes playback speed when speed button is clicked', async () => {
    render(<MediaPlayer {...defaultProps} />);

    const speedButton = screen.getByRole('button', { name: speedName(1.5) });
    await userEvent.click(speedButton);

    expect(speedButton).toHaveAttribute('aria-pressed', 'true');
    // Previous active button should no longer be pressed
    const prevButton = screen.getByRole('button', { name: speedName(1) });
    expect(prevButton).toHaveAttribute('aria-pressed', 'false');
  });

  it('applies playbackRate to media element for all speeds (0.5x, 1.0x, 1.25x, 1.5x, 2.0x)', async () => {
    render(<MediaPlayer {...defaultProps} />);
    const audio = document.querySelector('audio')!;

    const speeds = [0.5, 1.0, 1.25, 1.5, 2.0];
    for (const speed of speeds) {
      const speedButton = screen.getByRole('button', { name: speedName(speed) });
      await userEvent.click(speedButton);
      expect(audio.playbackRate).toBe(speed);
    }
  });

  it('updates currentTime when seek slider is changed', () => {
    render(<MediaPlayer {...defaultProps} />);

    const audio = document.querySelector('audio')!;
    // Verify the audio element exists (mediaRef.current is set)
    expect(audio).toBeInTheDocument();

    // Simulate seek via slider - use fireEvent which directly sets target.value
    const slider = screen.getByRole('slider', { name: tm('seek') });

    // fireEvent.change triggers React's onChange with the specified target value
    Object.defineProperty(slider, 'value', { value: '45.5', writable: true, configurable: true });
    fireEvent.change(slider, { target: { value: '45.5' } });

    // The component's handleSeek sets mediaRef.current.currentTime and calls setCurrentTime
    // Verify the time display updated
    expect(screen.getByLabelText(tm('playbackTime'))).toHaveTextContent('00:45');
  });

  it('shows error message and calls onError when media fails to load', () => {
    const onError = vi.fn();
    render(<MediaPlayer {...defaultProps} onError={onError} />);

    const audio = document.querySelector('audio')!;
    fireEvent.error(audio);

    expect(onError).toHaveBeenCalledWith(tm('loadError'));
    // After re-render, the player controls should be replaced by error message
    expect(screen.queryByRole('region', { name: tm('playerAriaLabel') })).not.toBeInTheDocument();
    expect(screen.getByRole('alert', { name: tm('errorAriaLabel') })).toBeInTheDocument();
    expect(screen.getByText(tm('loadError'))).toBeInTheDocument();
  });

  it('seeks to specified time when seekTo prop changes', () => {
    const { rerender } = render(<MediaPlayer {...defaultProps} seekTo={null} />);

    const audio = document.querySelector('audio')!;
    Object.defineProperty(audio, 'currentTime', { value: 0, writable: true, configurable: true });

    rerender(<MediaPlayer {...defaultProps} seekTo={30} />);

    expect(audio.currentTime).toBe(30);
  });

  it('renders video element when mediaType is video', () => {
    render(<MediaPlayer mediaUrl="https://cdn.example.com/video.mp4" mediaType="video" />);

    expect(document.querySelector('video')).toBeInTheDocument();
  });

  it('renders audio element when mediaType is audio', () => {
    render(<MediaPlayer {...defaultProps} mediaType="audio" />);

    expect(document.querySelector('audio')).toBeInTheDocument();
  });

  it('auto-detects video type from URL extension (.mp4)', () => {
    render(<MediaPlayer mediaUrl="https://cdn.example.com/media/file.mp4" />);

    expect(document.querySelector('video')).toBeInTheDocument();
    expect(document.querySelector('audio')).not.toBeInTheDocument();
  });

  it('auto-detects video type from URL extension (.webm)', () => {
    render(<MediaPlayer mediaUrl="https://cdn.example.com/media/file.webm" />);

    expect(document.querySelector('video')).toBeInTheDocument();
  });

  it('auto-detects video type from URL extension (.mov)', () => {
    render(<MediaPlayer mediaUrl="https://cdn.example.com/media/file.mov" />);

    expect(document.querySelector('video')).toBeInTheDocument();
  });

  it('auto-detects audio type for non-video extensions (.mp3)', () => {
    render(<MediaPlayer mediaUrl="https://cdn.example.com/media/file.mp3" />);

    expect(document.querySelector('audio')).toBeInTheDocument();
    expect(document.querySelector('video')).not.toBeInTheDocument();
  });

  it('explicit mediaType prop overrides URL detection', () => {
    render(<MediaPlayer mediaUrl="https://cdn.example.com/media/file.mp4" mediaType="audio" />);

    expect(document.querySelector('audio')).toBeInTheDocument();
    expect(document.querySelector('video')).not.toBeInTheDocument();
  });

  it('has proper ARIA attributes for accessibility', () => {
    render(<MediaPlayer {...defaultProps} />);

    const region = screen.getByRole('region', { name: tm('playerAriaLabel') });
    expect(region).toBeInTheDocument();

    const speedGroup = screen.getByRole('group', { name: tm('playbackSpeed') });
    expect(speedGroup).toBeInTheDocument();
  });

  it('displays time display element', () => {
    render(<MediaPlayer {...defaultProps} />);

    expect(screen.getByLabelText(tm('playbackTime'))).toBeInTheDocument();
  });

  // --- 再生速度変更テスト (Requirement 4.7) ---
  describe('再生速度変更 (Requirement 4.7)', () => {
    it('maintains playback rate after seeking', async () => {
      render(<MediaPlayer {...defaultProps} />);
      const audio = document.querySelector('audio')!;

      // Set speed to 1.5x
      await userEvent.click(screen.getByRole('button', { name: speedName(1.5) }));
      expect(audio.playbackRate).toBe(1.5);

      // Seek to a different position
      const slider = screen.getByRole('slider', { name: tm('seek') });
      fireEvent.change(slider, { target: { value: '60' } });

      // Playback rate should remain 1.5x after seek
      expect(audio.playbackRate).toBe(1.5);
    });

    it('only one speed button is active at a time', async () => {
      render(<MediaPlayer {...defaultProps} />);

      // Click 2.0x
      await userEvent.click(screen.getByRole('button', { name: speedName(2) }));

      // Verify only 2.0x is pressed
      expect(screen.getByRole('button', { name: speedName(0.5) })).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByRole('button', { name: speedName(1) })).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByRole('button', { name: speedName(1.25) })).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByRole('button', { name: speedName(1.5) })).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByRole('button', { name: speedName(2) })).toHaveAttribute('aria-pressed', 'true');
    });

    it('can switch between speeds rapidly', async () => {
      render(<MediaPlayer {...defaultProps} />);
      const audio = document.querySelector('audio')!;

      await userEvent.click(screen.getByRole('button', { name: speedName(0.5) }));
      expect(audio.playbackRate).toBe(0.5);

      await userEvent.click(screen.getByRole('button', { name: speedName(2) }));
      expect(audio.playbackRate).toBe(2.0);

      await userEvent.click(screen.getByRole('button', { name: speedName(1.25) }));
      expect(audio.playbackRate).toBe(1.25);
    });
  });

  // --- シーク操作テスト (Requirement 4.7) ---
  describe('シーク操作 (Requirement 4.7)', () => {
    it('does not seek when in error state', () => {
      const { rerender } = render(<MediaPlayer {...defaultProps} seekTo={null} />);

      const audio = document.querySelector('audio')!;
      Object.defineProperty(audio, 'currentTime', { value: 0, writable: true, configurable: true });

      // Trigger error
      fireEvent.error(audio);

      // Try to seek - should not work since player is in error state
      rerender(<MediaPlayer {...defaultProps} seekTo={50} />);

      // The error state renders a different UI, so audio element is gone
      expect(document.querySelector('audio')).not.toBeInTheDocument();
    });

    it('seeks to beginning (time 0)', () => {
      const { rerender } = render(<MediaPlayer {...defaultProps} seekTo={null} />);

      const audio = document.querySelector('audio')!;
      Object.defineProperty(audio, 'currentTime', { value: 60, writable: true, configurable: true });

      rerender(<MediaPlayer {...defaultProps} seekTo={0} />);

      expect(audio.currentTime).toBe(0);
    });

    it('updates time display after seek via slider', () => {
      render(<MediaPlayer {...defaultProps} />);

      const audio = document.querySelector('audio')!;
      // Trigger loadedmetadata so duration state is set
      Object.defineProperty(audio, 'duration', { value: 120, writable: true, configurable: true });
      fireEvent.loadedMetadata(audio);

      const slider = screen.getByRole('slider', { name: tm('seek') });
      fireEvent.change(slider, { target: { value: '90' } });

      expect(screen.getByLabelText(tm('playbackTime'))).toHaveTextContent('01:30');
    });

    it('calls onTimeUpdate when media time updates after seek', () => {
      const onTimeUpdate = vi.fn();
      render(<MediaPlayer {...defaultProps} onTimeUpdate={onTimeUpdate} />);

      const audio = document.querySelector('audio')!;
      Object.defineProperty(audio, 'currentTime', { value: 75, writable: true, configurable: true });
      fireEvent.timeUpdate(audio);

      expect(onTimeUpdate).toHaveBeenCalledWith(75);
    });

    it('maintains play state after external seekTo', async () => {
      const onPlayStateChange = vi.fn();
      const { rerender } = render(
        <MediaPlayer {...defaultProps} seekTo={null} onPlayStateChange={onPlayStateChange} />
      );

      const audio = document.querySelector('audio')!;
      Object.defineProperty(audio, 'currentTime', { value: 0, writable: true, configurable: true });

      // Start playing
      fireEvent.play(audio);
      expect(onPlayStateChange).toHaveBeenCalledWith(true);

      // Seek via prop - should not trigger pause
      rerender(<MediaPlayer {...defaultProps} seekTo={30} onPlayStateChange={onPlayStateChange} />);

      // play state change should not have been called with false
      expect(onPlayStateChange).not.toHaveBeenCalledWith(false);
    });
  });

  // --- エラー時の MediaPlayer 非表示テスト (Requirement 4.8) ---
  describe('エラー時の MediaPlayer 非表示 (Requirement 4.8)', () => {
    it('hides all player controls on error', () => {
      render(<MediaPlayer {...defaultProps} />);

      const audio = document.querySelector('audio')!;
      fireEvent.error(audio);

      // Player controls should be gone
      expect(screen.queryByRole('button', { name: tm('play') })).not.toBeInTheDocument();
      expect(screen.queryByRole('slider', { name: tm('seek') })).not.toBeInTheDocument();
      expect(screen.queryByRole('group', { name: tm('playbackSpeed') })).not.toBeInTheDocument();
    });

    it('shows error alert with descriptive message', () => {
      render(<MediaPlayer {...defaultProps} />);

      const audio = document.querySelector('audio')!;
      fireEvent.error(audio);

      const alert = screen.getByRole('alert', { name: tm('errorAriaLabel') });
      expect(alert).toBeInTheDocument();
      expect(alert).toHaveTextContent(tm('loadError'));
    });

    it('does not allow play/pause toggle after error', () => {
      render(<MediaPlayer {...defaultProps} />);

      const audio = document.querySelector('audio')!;
      fireEvent.error(audio);

      // Play button should not exist
      expect(screen.queryByRole('button', { name: tm('play') })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: tm('pause') })).not.toBeInTheDocument();
    });

    it('invokes onError callback with error message', () => {
      const onError = vi.fn();
      render(<MediaPlayer {...defaultProps} onError={onError} />);

      const audio = document.querySelector('audio')!;
      fireEvent.error(audio);

      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError).toHaveBeenCalledWith(tm('loadError'));
    });
  });
});

// --- 署名付きURL失効の保全テスト（失効条件を満たさない入力。修正前後ともに通ること） ---
describe('MediaPlayer: signed URL expiry (preservation)', () => {
  const url = 'https://cdn.example.com/media/test.mp3';
  const withExpiry = (iso: string) =>
    ({ mediaUrlExpiresAt: iso }) as unknown as Partial<MediaPlayerProps>;
  const validExpiry = () => new Date(Date.now() + 200_000).toISOString();

  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** axe uses timers, so run it with real timers. */
  const expectNoViolations = async (container: HTMLElement) => {
    vi.useRealTimers();
    expect(await axe(container)).toHaveNoViolations();
  };

  it('does not call onRefreshUrl or change src while 200 seconds remain (Requirement 3.5)', async () => {
    vi.useFakeTimers();
    const onRefreshUrl = vi.fn().mockResolvedValue(null);
    const { container } = render(
      <MediaPlayer
        mediaUrl={url}
        mediaType="audio"
        onRefreshUrl={onRefreshUrl}
        {...withExpiry(validExpiry())}
      />,
    );
    const audio = document.querySelector('audio')!;
    expect(audio).toHaveAttribute('src', url);

    // 100 seconds later the remaining validity is still 100 seconds (> 60)
    await vi.advanceTimersByTimeAsync(100_000);
    fireEvent.pause(audio);
    await vi.advanceTimersByTimeAsync(0);

    expect(onRefreshUrl).not.toHaveBeenCalled();
    expect(document.querySelector('audio')).toHaveAttribute('src', url);
    await expectNoViolations(container);
  });

  it('seeking with ample validity does not refresh or swap the URL (Requirement 3.5)', async () => {
    const onRefreshUrl = vi.fn().mockResolvedValue(null);
    const props = {
      mediaUrl: url,
      mediaType: 'audio' as const,
      onRefreshUrl,
      ...withExpiry(validExpiry()),
    };
    const { container, rerender } = render(<MediaPlayer {...props} seekTo={null} />);
    const audio = document.querySelector('audio')!;
    Object.defineProperty(audio, 'currentTime', { value: 0, writable: true, configurable: true });

    rerender(<MediaPlayer {...props} seekTo={30} />);

    expect(audio.currentTime).toBe(30);
    expect(onRefreshUrl).not.toHaveBeenCalled();
    expect(document.querySelector('audio')).toHaveAttribute('src', url);
    await expectNoViolations(container);
  });

  it('play and pause buttons toggle playback (Requirement 3.3)', async () => {
    const onPlayStateChange = vi.fn();
    const { container } = render(
      <MediaPlayer
        mediaUrl={url}
        mediaType="audio"
        onPlayStateChange={onPlayStateChange}
        {...withExpiry(validExpiry())}
      />,
    );
    const audio = document.querySelector('audio')!;

    fireEvent.click(screen.getByRole('button', { name: tm('play') }));
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
    // The element's real state decides the toggle (jsdom never updates `paused`)
    Object.defineProperty(audio, 'paused', { value: false, writable: true, configurable: true });
    fireEvent.play(audio);
    expect(onPlayStateChange).toHaveBeenLastCalledWith(true);

    fireEvent.click(screen.getByRole('button', { name: tm('pause') }));
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
    fireEvent.pause(audio);
    expect(onPlayStateChange).toHaveBeenLastCalledWith(false);
    expect(screen.getByRole('button', { name: tm('play') })).toBeInTheDocument();
    await expectNoViolations(container);
  });

  it('seek bar moves the playback position (Requirement 3.3)', async () => {
    const { container } = render(
      <MediaPlayer mediaUrl={url} mediaType="audio" {...withExpiry(validExpiry())} />,
    );
    const audio = document.querySelector('audio')!;
    Object.defineProperty(audio, 'currentTime', { value: 0, writable: true, configurable: true });
    // The slider max follows duration, so load metadata first
    fireEvent.loadedMetadata(audio);

    fireEvent.change(screen.getByRole('slider', { name: tm('seek') }), {
      target: { value: '75' },
    });

    expect(audio.currentTime).toBe(75);
    expect(screen.getByLabelText(tm('playbackTime'))).toHaveTextContent('01:15');
    await expectNoViolations(container);
  });

  it('speed change applies to the element and survives a pause (Requirement 3.3)', async () => {
    const { container } = render(
      <MediaPlayer mediaUrl={url} mediaType="audio" {...withExpiry(validExpiry())} />,
    );
    const audio = document.querySelector('audio')! as HTMLAudioElement;

    fireEvent.click(screen.getByRole('button', { name: speedName(1.5) }));
    fireEvent.pause(audio);

    expect(audio.playbackRate).toBe(1.5);
    expect(screen.getByRole('button', { name: speedName(1.5) })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expectNoViolations(container);
  });

  it('playToggleSignal (Space key) toggles play and pause (Requirement 3.3)', async () => {
    const props = { mediaUrl: url, mediaType: 'audio' as const, ...withExpiry(validExpiry()) };
    const { container, rerender } = render(<MediaPlayer {...props} playToggleSignal={0} />);
    const audio = document.querySelector('audio')!;
    const play = vi.mocked(HTMLMediaElement.prototype.play);
    const pause = vi.mocked(HTMLMediaElement.prototype.pause);
    play.mockClear();
    pause.mockClear();

    rerender(<MediaPlayer {...props} playToggleSignal={1} />);
    expect(play).toHaveBeenCalledTimes(1);
    Object.defineProperty(audio, 'paused', { value: false, writable: true, configurable: true });
    fireEvent.play(audio);

    rerender(<MediaPlayer {...props} playToggleSignal={2} />);
    expect(pause).toHaveBeenCalledTimes(1);
    await expectNoViolations(container);
  });

  it('shows the error when loading fails and onRefreshUrl is not provided (Requirement 3.3)', async () => {
    const onError = vi.fn();
    const { container } = render(
      <MediaPlayer
        mediaUrl={url}
        mediaType="audio"
        onError={onError}
        {...withExpiry(validExpiry())}
      />,
    );

    fireEvent.error(document.querySelector('audio')!);

    expect(onError).toHaveBeenCalledWith(tm('loadError'));
    expect(screen.getByRole('alert', { name: tm('errorAriaLabel') })).toHaveTextContent(
      tm('loadError'),
    );
    expect(document.querySelector('audio')).not.toBeInTheDocument();
    await expectNoViolations(container);
  });
});

// --- 署名付きURL失効の探索テスト（修正前は失敗することが期待結果） ---
describe('MediaPlayer: signed URL expiry (bug condition exploration)', () => {
  const url = 'https://cdn.example.com/media/test.mp3';

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // Design: onRefreshUrl returns { url, expiresAt } | null (current type is string | null)
  type NewRefresh = () => Promise<{ url: string; expiresAt: string } | null>;
  const asRefreshProp = (fn: NewRefresh) =>
    fn as unknown as MediaPlayerProps['onRefreshUrl'];
  const withExpiry = (iso: string) =>
    ({ mediaUrlExpiresAt: iso }) as unknown as Partial<MediaPlayerProps>;

  it('calls onRefreshUrl once the remaining validity reaches 60 seconds (Requirements 1.3, 2.1)', async () => {
    const onRefreshUrl = vi.fn<NewRefresh>().mockResolvedValue({
      url: 'https://cdn.example.com/media/test.mp3?sig=new',
      expiresAt: new Date(Date.now() + 360_000).toISOString(),
    });
    render(
      <MediaPlayer
        mediaUrl={url}
        mediaType="audio"
        onRefreshUrl={asRefreshProp(onRefreshUrl)}
        {...withExpiry(new Date(Date.now() + 60_000).toISOString())}
      />,
    );

    await vi.advanceTimersByTimeAsync(60_000);

    expect(onRefreshUrl).toHaveBeenCalledTimes(1);
  });

  it('restores playback speed after refresh-on-error reload (Requirement 2.8)', async () => {
    const newUrl = 'https://cdn.example.com/media/test.mp3?sig=new';
    const onRefreshUrl = vi.fn<NewRefresh>().mockResolvedValue({
      url: newUrl,
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    });
    render(
      <MediaPlayer
        mediaUrl={url}
        mediaType="audio"
        onRefreshUrl={asRefreshProp(onRefreshUrl)}
        {...withExpiry(new Date(Date.now() + 300_000).toISOString())}
      />,
    );
    const audio = document.querySelector('audio')! as HTMLAudioElement;

    fireEvent.click(screen.getByRole('button', { name: speedName(1.5) }));
    expect(audio.playbackRate).toBe(1.5);

    // Load error → refresh once
    fireEvent.error(audio);
    await vi.advanceTimersByTimeAsync(0);
    expect(onRefreshUrl).toHaveBeenCalledTimes(1);

    // Per the HTML spec, reloading resets playbackRate to defaultPlaybackRate
    audio.playbackRate = 1.0;
    fireEvent.loadedMetadata(audio);

    expect(audio.playbackRate).toBe(1.5);
  });
});
// --- 署名付きURLの先回り取得と差し替え（Requirements 2.1〜2.7） ---
describe('MediaPlayer: signed URL prefetch and swap', () => {
  const url = 'https://cdn.example.com/media/test.mp3';
  const newUrl = 'https://cdn.example.com/media/test.mp3?sig=new';
  type Refreshed = { url: string; expiresAt: string } | null;
  const inSeconds = (s: number) => new Date(Date.now() + s * 1000).toISOString();
  const freshResult = (): Refreshed => ({ url: newUrl, expiresAt: inSeconds(300) });
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
    vi.mocked(HTMLMediaElement.prototype.play).mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const expectNoViolations = async (container: HTMLElement) => {
    vi.useRealTimers();
    expect(await axe(container)).toHaveNoViolations();
  };
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const getAudio = () => {
    const audio = document.querySelector('audio')! as HTMLAudioElement;
    Object.defineProperty(audio, 'currentTime', { value: 0, writable: true, configurable: true });
    Object.defineProperty(audio, 'paused', { value: true, writable: true, configurable: true });
    return audio;
  };
  const setPlaying = (audio: HTMLAudioElement, playing: boolean) => {
    Object.defineProperty(audio, 'paused', { value: !playing, writable: true, configurable: true });
  };

  it('fetches once at 60 seconds remaining and keeps src while playing (Requirement 2.1)', async () => {
    const onRefreshUrl = vi.fn<() => Promise<Refreshed>>().mockResolvedValue(freshResult());
    const { container } = render(
      <MediaPlayer mediaUrl={url} mediaType="audio" onRefreshUrl={onRefreshUrl} mediaUrlExpiresAt={inSeconds(120)} />,
    );
    const audio = getAudio();
    setPlaying(audio, true);
    await advance(59_000);
    expect(onRefreshUrl).not.toHaveBeenCalled();
    await advance(1_000);
    expect(onRefreshUrl).toHaveBeenCalledTimes(1);
    await advance(60_000);
    expect(onRefreshUrl).toHaveBeenCalledTimes(1);
    expect(audio).toHaveAttribute('src', url);
    await expectNoViolations(container);
  });

  it('swaps src while paused and restores position and speed (Requirement 2.2)', async () => {
    const onRefreshUrl = vi.fn<() => Promise<Refreshed>>().mockResolvedValue(freshResult());
    const { container } = render(
      <MediaPlayer mediaUrl={url} mediaType="audio" onRefreshUrl={onRefreshUrl} mediaUrlExpiresAt={inSeconds(60)} />,
    );
    const audio = getAudio();
    fireEvent.click(screen.getByRole('button', { name: speedName(1.5) }));
    audio.currentTime = 42;
    await advance(0);
    expect(onRefreshUrl).toHaveBeenCalledTimes(1);
    expect(audio).toHaveAttribute('src', newUrl);
    // Reload resets position and speed
    audio.currentTime = 0;
    audio.playbackRate = 1;
    fireEvent.loadedMetadata(audio);
    expect(audio.currentTime).toBe(42);
    expect(audio.playbackRate).toBe(1.5);
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    await expectNoViolations(container);
  });

  it('keeps src while playing and swaps on pause (Requirement 2.5)', async () => {
    const onRefreshUrl = vi.fn<() => Promise<Refreshed>>().mockResolvedValue(freshResult());
    const { container } = render(
      <MediaPlayer mediaUrl={url} mediaType="audio" onRefreshUrl={onRefreshUrl} mediaUrlExpiresAt={inSeconds(60)} />,
    );
    const audio = getAudio();
    setPlaying(audio, true);
    fireEvent.play(audio);
    await advance(0);
    expect(onRefreshUrl).toHaveBeenCalledTimes(1);
    expect(audio).toHaveAttribute('src', url);
    await advance(30_000);
    expect(audio).toHaveAttribute('src', url);
    // A pause (also what the browser fires at the end of media) applies the held URL
    setPlaying(audio, false);
    fireEvent.pause(audio);
    expect(audio).toHaveAttribute('src', newUrl);
    await expectNoViolations(container);
  });

  it('swaps to the held URL on seek during playback, aligns to the target and resumes (Requirements 2.3, 2.5)', async () => {
    const onRefreshUrl = vi.fn<() => Promise<Refreshed>>().mockResolvedValue(freshResult());
    const props = { mediaUrl: url, mediaType: 'audio' as const, onRefreshUrl, mediaUrlExpiresAt: inSeconds(60) };
    const { container, rerender } = render(<MediaPlayer {...props} seekTo={null} />);
    const audio = getAudio();
    setPlaying(audio, true);
    fireEvent.play(audio);
    await advance(0);
    expect(audio).toHaveAttribute('src', url);
    rerender(<MediaPlayer {...props} seekTo={80} />);
    expect(audio).toHaveAttribute('src', newUrl);
    expect(onRefreshUrl).toHaveBeenCalledTimes(1);
    audio.currentTime = 0;
    fireEvent.loadedMetadata(audio);
    expect(audio.currentTime).toBe(80);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
    await expectNoViolations(container);
  });

  it('fetches before swapping when seeking with no held URL and 10 seconds or less remain (Requirement 2.4)', async () => {
    const onRefreshUrl = vi.fn<() => Promise<Refreshed>>().mockResolvedValue(freshResult());
    const props = { mediaUrl: url, mediaType: 'audio' as const, onRefreshUrl, mediaUrlExpiresAt: inSeconds(8) };
    const { container, rerender } = render(<MediaPlayer {...props} seekTo={null} />);
    const audio = getAudio();
    rerender(<MediaPlayer {...props} seekTo={55} />);
    expect(onRefreshUrl).toHaveBeenCalledTimes(1);
    expect(audio).toHaveAttribute('src', url);
    await act(async () => { await Promise.resolve(); });
    expect(audio).toHaveAttribute('src', newUrl);
    audio.currentTime = 0;
    fireEvent.loadedMetadata(audio);
    expect(audio.currentTime).toBe(55);
    await expectNoViolations(container);
  });

  it('falls back to a plain seek when the synchronous fetch fails (Requirement 2.4)', async () => {
    const onRefreshUrl = vi.fn<() => Promise<Refreshed>>().mockResolvedValue(null);
    const props = { mediaUrl: url, mediaType: 'audio' as const, onRefreshUrl, mediaUrlExpiresAt: inSeconds(8) };
    const { container, rerender } = render(<MediaPlayer {...props} seekTo={null} />);
    const audio = getAudio();
    rerender(<MediaPlayer {...props} seekTo={55} />);
    await act(async () => { await Promise.resolve(); });
    expect(audio.currentTime).toBe(55);
    expect(audio).toHaveAttribute('src', url);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await expectNoViolations(container);
  });

  it('re-evaluates on visibilitychange and fetches when expiry is near (Requirement 2.6)', async () => {
    const onRefreshUrl = vi.fn<() => Promise<Refreshed>>().mockResolvedValue(freshResult());
    const { container } = render(
      <MediaPlayer mediaUrl={url} mediaType="audio" onRefreshUrl={onRefreshUrl} mediaUrlExpiresAt={inSeconds(300)} />,
    );
    const audio = getAudio();
    setPlaying(audio, true);
    // Simulate a sleep: the clock jumps without the timers firing
    vi.setSystemTime(Date.now() + 250_000);
    expect(onRefreshUrl).not.toHaveBeenCalled();
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await advance(0);
    expect(onRefreshUrl).toHaveBeenCalledTimes(1);
    expect(audio).toHaveAttribute('src', url);
    await expectNoViolations(container);
  });

  it('shows no error when prefetch fails and retries after 30 seconds (Requirement 2.7)', async () => {
    const onRefreshUrl = vi
      .fn<() => Promise<Refreshed>>()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValue(freshResult());
    const { container } = render(
      <MediaPlayer mediaUrl={url} mediaType="audio" onRefreshUrl={onRefreshUrl} mediaUrlExpiresAt={inSeconds(60)} />,
    );
    const audio = getAudio();
    setPlaying(audio, true);
    await advance(0);
    expect(onRefreshUrl).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(audio).toHaveAttribute('src', url);
    await advance(29_999);
    expect(onRefreshUrl).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(onRefreshUrl).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await expectNoViolations(container);
  });
});

// --- エラー時再取得（Requirements 2.8〜2.10） ---
describe('MediaPlayer: refresh on load error', () => {
  const url = 'https://cdn.example.com/media/test.mp3';
  const newUrl = 'https://cdn.example.com/media/test.mp3?sig=new';
  type Refreshed = { url: string; expiresAt: string } | null;
  const inSeconds = (s: number) => new Date(Date.now() + s * 1000).toISOString();
  const freshResult = (): Refreshed => ({ url: newUrl, expiresAt: inSeconds(300) });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
    vi.mocked(HTMLMediaElement.prototype.play).mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const expectNoViolations = async (container: HTMLElement) => {
    vi.useRealTimers();
    expect(await axe(container)).toHaveNoViolations();
  };
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const getAudio = () => {
    const audio = document.querySelector('audio')! as HTMLAudioElement;
    Object.defineProperty(audio, 'currentTime', { value: 0, writable: true, configurable: true });
    Object.defineProperty(audio, 'paused', { value: true, writable: true, configurable: true });
    return audio;
  };
  const renderPlayer = (
    onRefreshUrl: () => Promise<Refreshed>,
    extra: Partial<MediaPlayerProps> = {},
  ) =>
    render(
      <MediaPlayer
        mediaUrl={url}
        mediaType="audio"
        onRefreshUrl={onRefreshUrl}
        mediaUrlExpiresAt={inSeconds(300)}
        {...extra}
      />,
    );

  it('restores position, playing state and speed after refresh on error (Requirement 2.8)', async () => {
    const onRefreshUrl = vi.fn<() => Promise<Refreshed>>().mockResolvedValue(freshResult());
    const { container } = renderPlayer(onRefreshUrl);
    const audio = getAudio();
    fireEvent.click(screen.getByRole('button', { name: speedName(1.5) }));
    audio.currentTime = 42;
    Object.defineProperty(audio, 'paused', { value: false, writable: true, configurable: true });

    fireEvent.error(audio);
    await advance(0);
    expect(onRefreshUrl).toHaveBeenCalledTimes(1);
    expect(audio).toHaveAttribute('src', newUrl);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    // Reloading resets position and speed
    audio.currentTime = 0;
    audio.playbackRate = 1;
    fireEvent.loadedMetadata(audio);
    expect(audio.currentTime).toBe(42);
    expect(audio.playbackRate).toBe(1.5);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
    await expectNoViolations(container);
  });

  it('shows the error and does not retry when the refresh returns null (Requirement 2.9)', async () => {
    const onRefreshUrl = vi.fn<() => Promise<Refreshed>>().mockResolvedValue(null);
    const onError = vi.fn();
    const { container } = renderPlayer(onRefreshUrl, { onError });
    const audio = getAudio();

    fireEvent.error(audio);
    await advance(0);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(onError).toHaveBeenCalledTimes(1);
    await advance(120_000);
    expect(onRefreshUrl).toHaveBeenCalledTimes(1);
    await expectNoViolations(container);
  });

  it('shows the error and does not retry when onRefreshUrl throws (Requirement 2.9)', async () => {
    const onRefreshUrl = vi.fn<() => Promise<Refreshed>>().mockRejectedValue(new Error('403'));
    const { container } = renderPlayer(onRefreshUrl);
    const audio = getAudio();

    fireEvent.error(audio);
    await advance(0);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    await advance(120_000);
    expect(onRefreshUrl).toHaveBeenCalledTimes(1);
    await expectNoViolations(container);
  });

  it('shows the error when the refreshed URL fails again, without refreshing twice (Requirement 2.9)', async () => {
    const onRefreshUrl = vi.fn<() => Promise<Refreshed>>().mockResolvedValue(freshResult());
    const { container } = renderPlayer(onRefreshUrl);
    const audio = getAudio();

    fireEvent.error(audio);
    await advance(0);
    expect(audio).toHaveAttribute('src', newUrl);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    // The reloaded URL fails before metadata is loaded
    fireEvent.error(audio);
    await advance(0);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    await advance(120_000);
    expect(onRefreshUrl).toHaveBeenCalledTimes(1);
    await expectNoViolations(container);
  });

  it('allows one more refresh after metadata loads (Requirement 2.10)', async () => {
    const onRefreshUrl = vi.fn<() => Promise<Refreshed>>().mockResolvedValue(freshResult());
    const { container } = renderPlayer(onRefreshUrl);
    const audio = getAudio();

    fireEvent.error(audio);
    await advance(0);
    expect(onRefreshUrl).toHaveBeenCalledTimes(1);
    fireEvent.loadedMetadata(audio);

    fireEvent.error(audio);
    await advance(0);
    expect(onRefreshUrl).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await expectNoViolations(container);
  });

  it('recovers with the held prefetched URL instead of fetching again (Requirement 5.6)', async () => {
    const onRefreshUrl = vi.fn<() => Promise<Refreshed>>().mockResolvedValue(freshResult());
    const { container } = renderPlayer(onRefreshUrl, { mediaUrlExpiresAt: inSeconds(60) });
    const audio = getAudio();
    // Playing, so the prefetched URL is held rather than applied
    Object.defineProperty(audio, 'paused', { value: false, writable: true, configurable: true });
    await advance(0);
    expect(onRefreshUrl).toHaveBeenCalledTimes(1);
    expect(audio).toHaveAttribute('src', url);

    audio.currentTime = 30;
    fireEvent.error(audio);
    await advance(0);
    expect(onRefreshUrl).toHaveBeenCalledTimes(1);
    expect(audio).toHaveAttribute('src', newUrl);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    audio.currentTime = 0;
    fireEvent.loadedMetadata(audio);
    expect(audio.currentTime).toBe(30);
    await expectNoViolations(container);
  });
});

// --- 再生状態とシーク要求の扱い（bug condition exploration, Requirements 1.4, 1.5, 2.11〜2.13） ---
describe('MediaPlayer: play state and seek request after URL swap (bug condition exploration)', () => {
  const url = 'https://cdn.example.com/media/test.mp3';
  const newUrl = 'https://cdn.example.com/media/test.mp3?sig=new';
  type Refreshed = { url: string; expiresAt: string } | null;
  const inSeconds = (s: number) => new Date(Date.now() + s * 1000).toISOString();
  const freshResult = (): Refreshed => ({ url: newUrl, expiresAt: inSeconds(300) });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
    vi.mocked(HTMLMediaElement.prototype.play).mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const getAudio = () => {
    const audio = document.querySelector('audio')! as HTMLAudioElement;
    Object.defineProperty(audio, 'currentTime', { value: 0, writable: true, configurable: true });
    Object.defineProperty(audio, 'paused', { value: true, writable: true, configurable: true });
    return audio;
  };
  const setPaused = (audio: HTMLAudioElement, paused: boolean) => {
    Object.defineProperty(audio, 'paused', { value: paused, writable: true, configurable: true });
  };
  const ui = (
    onRefreshUrl: () => Promise<Refreshed>,
    seekTo: number | null,
  ) => (
    <MediaPlayer
      mediaUrl={url}
      mediaType="audio"
      onRefreshUrl={onRefreshUrl}
      mediaUrlExpiresAt={inSeconds(5)}
      seekTo={seekTo}
    />
  );

  it('returns to the play state and resumes via play() when play() is rejected after a swap (Requirements 1.4, 2.11)', async () => {
    const onRefreshUrl = vi.fn<() => Promise<Refreshed>>().mockResolvedValue(freshResult());
    const { rerender } = render(ui(onRefreshUrl, null));
    const audio = getAudio();
    // Playing
    setPaused(audio, false);
    fireEvent.play(audio);
    expect(screen.getByRole('button', { name: tm('pause') })).toBeInTheDocument();

    // Segment click swaps the URL while playing
    rerender(ui(onRefreshUrl, 10));
    await advance(0);
    expect(audio).toHaveAttribute('src', newUrl);

    // The browser stops on src change without a pause event; autoplay is then rejected
    setPaused(audio, true);
    vi.mocked(HTMLMediaElement.prototype.play).mockClear();
    vi.mocked(HTMLMediaElement.prototype.play).mockImplementation(() =>
      Promise.reject(new DOMException('blocked', 'NotAllowedError')),
    );
    fireEvent.loadedMetadata(audio);
    await advance(0);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);

    const button = screen.getByRole('button', { name: tm('play') });
    vi.mocked(HTMLMediaElement.prototype.play).mockClear();
    vi.mocked(HTMLMediaElement.prototype.play).mockImplementation(() => Promise.resolve());
    fireEvent.click(button);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
  });

  it('calls play() from the button when the element stopped with only an emptied event (Requirements 2.11, 2.12)', async () => {
    render(<MediaPlayer mediaUrl={url} mediaType="audio" />);
    const audio = getAudio();
    setPaused(audio, false);
    fireEvent.play(audio);
    expect(screen.getByRole('button', { name: tm('pause') })).toBeInTheDocument();

    // Element stopped by a reload: paused=true, no pause event
    setPaused(audio, true);
    fireEvent(audio, new Event('emptied'));

    vi.mocked(HTMLMediaElement.prototype.play).mockClear();
    vi.mocked(HTMLMediaElement.prototype.pause).mockClear();
    // The label differs before/after the fix; the click target is the same toggle button
    const toggle = screen.getAllByRole('button').find((b) =>
      [tm('play'), tm('pause')].includes(b.getAttribute('aria-label') ?? ''),
    )!;
    fireEvent.click(toggle);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
    expect(HTMLMediaElement.prototype.pause).not.toHaveBeenCalled();
  });

  it('still swaps the URL and seeks when seekTo returns to null right after being set (Requirements 1.5, 2.13)', async () => {
    const onRefreshUrl = vi.fn<() => Promise<Refreshed>>().mockResolvedValue(freshResult());
    const { rerender } = render(ui(onRefreshUrl, null));
    const audio = getAudio();

    // Same tick: value, then null (as useMediaSync does with setTimeout 0)
    rerender(ui(onRefreshUrl, 30));
    rerender(ui(onRefreshUrl, null));
    await advance(0);

    expect(audio).toHaveAttribute('src', newUrl);
    audio.currentTime = 0;
    fireEvent.loadedMetadata(audio);
    expect(audio.currentTime).toBe(30);
  });
});

// --- 復元待ち中に保持したURLの適用（bug condition exploration, Requirements 2.5, 2.14） ---
describe('MediaPlayer: held URL prefetched while waiting for metadata restore (bug condition exploration)', () => {
  const url = 'https://cdn.example.com/media/test.mp3';
  const seekUrl = 'https://cdn.example.com/media/test.mp3?sig=seek';
  const heldUrl = 'https://cdn.example.com/media/test.mp3?sig=held';
  type Refreshed = { url: string; expiresAt: string } | null;
  const inSeconds = (s: number) => new Date(Date.now() + s * 1000).toISOString();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
    vi.mocked(HTMLMediaElement.prototype.play).mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const expectNoViolations = async (container: HTMLElement) => {
    vi.useRealTimers();
    expect(await axe(container)).toHaveNoViolations();
  };
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const getAudio = () => {
    const audio = document.querySelector('audio')! as HTMLAudioElement;
    Object.defineProperty(audio, 'currentTime', { value: 0, writable: true, configurable: true });
    Object.defineProperty(audio, 'paused', { value: true, writable: true, configurable: true });
    return audio;
  };
  const setPaused = (audio: HTMLAudioElement, paused: boolean) => {
    Object.defineProperty(audio, 'paused', { value: paused, writable: true, configurable: true });
  };
  const deferred = () => {
    let resolve!: (v: Refreshed) => void;
    const promise = new Promise<Refreshed>((r) => { resolve = r; });
    return { promise, resolve };
  };

  /**
   * Seek (<=10s remaining, no held URL) starts a synchronous fetch (#1) while the prefetch
   * timer fires a second fetch (#2). #1 resolves first and swaps (resumeRef set);
   * #2 resolves before loadedmetadata, so the held URL cannot be applied yet.
   */
  const setup = async (playingAtSeek: boolean) => {
    const seekFetch = deferred();
    const prefetch = deferred();
    const onRefreshUrl = vi
      .fn<() => Promise<Refreshed>>()
      .mockReturnValueOnce(seekFetch.promise)
      .mockReturnValueOnce(prefetch.promise)
      .mockResolvedValue(null);
    const props = { mediaUrl: url, mediaType: 'audio' as const, onRefreshUrl, mediaUrlExpiresAt: inSeconds(8) };
    const view = render(<MediaPlayer {...props} seekTo={null} />);
    const audio = getAudio();
    fireEvent.click(screen.getByRole('button', { name: speedName(1.5) }));
    setPaused(audio, !playingAtSeek);
    if (playingAtSeek) fireEvent.play(audio);
    view.rerender(<MediaPlayer {...props} seekTo={55} />);
    await advance(0); // prefetch timer fires -> fetch #2 while #1 is still pending
    expect(onRefreshUrl).toHaveBeenCalledTimes(2);
    await act(async () => { seekFetch.resolve({ url: seekUrl, expiresAt: inSeconds(300) }); });
    expect(audio).toHaveAttribute('src', seekUrl);
    await act(async () => { prefetch.resolve({ url: heldUrl, expiresAt: inSeconds(600) }); });
    // Still waiting for loadedmetadata: nothing applied yet
    expect(audio).toHaveAttribute('src', seekUrl);
    return { audio, container: view.container };
  };

  it('swaps to the held URL after restore when still paused (Requirements 2.5, 2.14)', async () => {
    const { audio, container } = await setup(false);
    // Reload resets position and speed
    audio.currentTime = 0;
    audio.playbackRate = 1;
    fireEvent.loadedMetadata(audio);
    expect(audio.currentTime).toBe(55);
    expect(audio.playbackRate).toBe(1.5);
    await advance(0);

    expect(audio).toHaveAttribute('src', heldUrl);
    // Position and speed survive the chained swap
    audio.currentTime = 0;
    audio.playbackRate = 1;
    fireEvent.loadedMetadata(audio);
    expect(audio.currentTime).toBe(55);
    expect(audio.playbackRate).toBe(1.5);
    await expectNoViolations(container);
  });

  it('swaps to the held URL when play() is rejected after restore (Requirements 2.5, 2.14)', async () => {
    const { audio, container } = await setup(true);
    // The browser stops on src change; autoplay is then rejected
    setPaused(audio, true);
    vi.mocked(HTMLMediaElement.prototype.play).mockImplementation(() =>
      Promise.reject(new DOMException('blocked', 'NotAllowedError')),
    );
    audio.currentTime = 0;
    audio.playbackRate = 1;
    fireEvent.loadedMetadata(audio);
    await advance(0);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);

    expect(audio).toHaveAttribute('src', heldUrl);
    audio.currentTime = 0;
    audio.playbackRate = 1;
    fireEvent.loadedMetadata(audio);
    expect(audio.currentTime).toBe(55);
    expect(audio.playbackRate).toBe(1.5);
    await expectNoViolations(container);
  });

  it('keeps src while playing after restore (Requirement 2.5 preservation)', async () => {
    const { audio, container } = await setup(true);
    // play() succeeds: the element is playing after restore
    vi.mocked(HTMLMediaElement.prototype.play).mockImplementation(() => {
      setPaused(audio, false);
      return Promise.resolve();
    });
    audio.currentTime = 0;
    audio.playbackRate = 1;
    fireEvent.loadedMetadata(audio);
    await advance(0);

    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
    expect(audio.currentTime).toBe(55);
    expect(audio).toHaveAttribute('src', seekUrl);
    await expectNoViolations(container);
  });
});
