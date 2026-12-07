import {
  Airplay,
  AlignLeft,
  ArrowLeft,
  Disc3,
  Heart,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import {
  EQ_BAND_LABELS,
  EQ_PRESETS,
  type EqBandGains,
  type LyricLine,
  type Track,
} from '../types/audio';
import { formatTime } from '../utils/audioMetadata';
import type { OnlineTtmlCandidate } from '../utils/onlineLyrics';
import { Artwork } from './Artwork';
import { LyricsView } from './LyricsView';

interface NowPlayingViewProps {
  track: Track | null;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  shuffle: boolean;
  eqEnabled: boolean;
  eqGains: EqBandGains;
  skipIntervalSeconds: number;
  lyricsOffsetMs: number;
  wordSyncEnabled: boolean;
  playbackError: string | null;
  airPlayAvailable: boolean;
  isAirPlayActive: boolean;
  isSearchingOnlineLyrics: boolean;
  loadingOnlineFile: string | null;
  onlineMatches: OnlineTtmlCandidate[];
  activeOnlineFile?: string;
  onlineErrorLogs: string[];
  onlineLyricsMessage: string | null;
  getPlaybackSnapshot: () => { time: number; seeking: boolean };
  onTogglePlay: () => void;
  onNext: () => void;
  onPrev: () => void;
  onSeek: (seconds: number) => void;
  onSkipBy: (deltaSeconds: number) => void;
  onToggleShuffle: () => void;
  onToggleFavorite: (trackId: string) => void;
  onUpdateEqGains: (gains: EqBandGains) => void;
  onToggleEqEnabled: () => void;
  onOpenAirPlay: () => boolean;
  onSaveLyrics: (
    trackId: string,
    lyricsRaw: string,
    syncedLyrics: LyricLine[] | undefined,
    source: 'lrc' | 'ttml' | 'manual',
  ) => void;
  onSearchOnlineLyrics: (customQuery?: string) => void;
  onSelectOnlineMatch: (candidate: OnlineTtmlCandidate) => void;
  onClearOnlineErrorLogs: () => void;
  onDismissOnlineLyricsMessage: () => void;
  onChangeLyricsOffset: (offsetMs: number) => void;
  backLabel?: string;
  onBack: () => void;
}

export function NowPlayingView({
  track,
  isPlaying,
  currentTime,
  duration,
  shuffle,
  eqEnabled,
  eqGains,
  skipIntervalSeconds,
  lyricsOffsetMs,
  wordSyncEnabled,
  playbackError,
  airPlayAvailable,
  isAirPlayActive,
  isSearchingOnlineLyrics,
  loadingOnlineFile,
  onlineMatches,
  activeOnlineFile,
  onlineErrorLogs,
  onlineLyricsMessage,
  getPlaybackSnapshot,
  onTogglePlay,
  onNext,
  onPrev,
  onSeek,
  onSkipBy,
  onToggleShuffle,
  onToggleFavorite,
  onUpdateEqGains,
  onToggleEqEnabled,
  onOpenAirPlay,
  onSaveLyrics,
  onSearchOnlineLyrics,
  onSelectOnlineMatch,
  onClearOnlineErrorLogs,
  onDismissOnlineLyricsMessage,
  onChangeLyricsOffset,
  backLabel,
  onBack,
}: NowPlayingViewProps) {
  const scrubberRef = useRef<HTMLDivElement | null>(null);
  const [isDraggingScrubber, setIsDraggingScrubber] = useState(false);
  const [dragPreviewTime, setDragPreviewTime] = useState(0);
  const [isEqOpen, setIsEqOpen] = useState(false);
  const [isLyricsOpen, setIsLyricsOpen] = useState(false);
  const [airPlayNotice, setAirPlayNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!isEqOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsEqOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isEqOpen]);

  useEffect(() => {
    if (isAirPlayActive) {
      setAirPlayNotice(null);
    }
  }, [isAirPlayActive]);

  useEffect(() => {
    if (!airPlayNotice) return;
    const timer = window.setTimeout(() => setAirPlayNotice(null), 4500);
    return () => window.clearTimeout(timer);
  }, [airPlayNotice]);

  const activePresetId =
    EQ_PRESETS.find((p) => p.gains.every((g, i) => g === eqGains[i]))?.id ?? 'custom';

  const displayTime = isDraggingScrubber ? dragPreviewTime : currentTime;
  const safeDuration = duration > 0 ? duration : 0;
  const progressRatio = safeDuration > 0 ? Math.min(1, Math.max(0, displayTime / safeDuration)) : 0;

  const computeTimeFromPointer = (clientX: number) => {
    const el = scrubberRef.current;
    if (!el || safeDuration <= 0) return 0;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return ratio * safeDuration;
  };

  if (!track) {
    return (
      <div className="h-[100dvh] w-full max-w-5xl mx-auto px-5 sm:px-8 pt-[env(safe-area-inset-top,0px)] pb-[calc(env(safe-area-inset-bottom,0px)+5.5rem)] overflow-hidden flex flex-col items-center justify-center text-center">
        <div className="w-20 h-20 rounded-3xl border border-white/[0.14] flex items-center justify-center mb-5">
          <Disc3 size={30} strokeWidth={1.25} className="text-white/35" />
        </div>
        <h1 className="text-xl font-semibold tracking-tight text-white">Nothing playing</h1>
        <p className="text-sm text-white/45 mt-2 max-w-xs">
          Select a song from your Library to start offline playback.
        </p>
        <button
          type="button"
          onClick={onBack}
          className="mt-6 min-h-[44px] px-6 rounded-full border border-white/25 text-sm font-medium text-white hover:border-white/70 active:scale-95 transition-all inline-flex items-center gap-2"
        >
          <ArrowLeft size={16} strokeWidth={1.6} />
          <span>{backLabel ? `Back to ${backLabel}` : 'Open Library'}</span>
        </button>
      </div>
    );
  }

  const formatBadgeText =
    track.bitrateKbps > 0 ? `${track.format} ${track.bitrateKbps} kbps` : track.format;

  return (
    <>
      <div className="h-[100dvh] w-full max-w-5xl mx-auto px-5 sm:px-8 pt-[max(0.75rem,env(safe-area-inset-top,0px))] pb-[calc(env(safe-area-inset-bottom,0px)+5.5rem)] overflow-hidden flex flex-col">
        {/* Compact Top Bar */}
        <div className="flex items-center justify-between border-b border-white/[0.10] pb-2 shrink-0">
          <button
            type="button"
            onClick={onBack}
            className="min-h-[40px] pr-4 rounded-full flex items-center gap-2 text-sm font-medium text-white/75 hover:text-white active:scale-95 transition-all min-w-0"
          >
            <ArrowLeft size={18} strokeWidth={1.6} className="shrink-0" />
            <span className="truncate">{backLabel || 'Library'}</span>
          </button>
        </div>

        {/* Zero-Scroll Centered Stack */}
        <div className="flex-1 min-h-0 max-w-[400px] w-full mx-auto flex flex-col justify-evenly py-1.5">
          {/* Responsive Square Artwork (max 34vh) */}
          <div className="h-[min(78vw,34vh)] w-[min(78vw,34vh)] max-w-[330px] max-h-[330px] mx-auto shrink-0">
            <Artwork
              src={track.artworkUrl}
              alt={`${track.album} artwork`}
              sizeClass="w-full h-full"
              roundedClass="rounded-3xl"
              iconSize={44}
            />
          </div>

          {/* Track Details & Favorite */}
          <div className="flex items-center justify-between gap-3 w-full shrink-0">
            <div className="min-w-0 flex-1">
              <h1 className="text-lg sm:text-xl font-bold tracking-tight text-white truncate">
                {track.title}
              </h1>
              <p className="text-xs sm:text-sm text-white/60 truncate mt-0.5">
                {track.artist}
                {track.album ? ` · ${track.album}` : ''}
              </p>
              <div className="mt-1.5 flex items-center gap-2">
                <span className="inline-block rounded-md border border-white/25 px-2 py-0.5 text-[10px] font-mono tabular-nums tracking-[0.06em] uppercase text-white/90">
                  {formatBadgeText}
                </span>
                {track.sampleRate && (
                  <span className="font-mono tabular-nums text-[10px] text-white/40 truncate">
                    {(track.sampleRate / 1000).toFixed(1).replace(/\.0$/, '')} kHz
                    {track.bitDepth ? ` / ${track.bitDepth}-bit` : ''}
                  </span>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={() => onToggleFavorite(track.id)}
              aria-label={track.isFavorite ? 'Remove from favorites' : 'Add to favorites'}
              className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center shrink-0 text-white/60 hover:text-white active:scale-95 transition-all"
            >
              <Heart
                size={22}
                strokeWidth={1.6}
                className={track.isFavorite ? 'text-white fill-white' : 'text-white/45'}
              />
            </button>
          </div>

          {/* Scrubber */}
          <div className="w-full shrink-0">
            <div
              ref={scrubberRef}
              role="slider"
              tabIndex={0}
              aria-label="Playback position"
              aria-valuemin={0}
              aria-valuemax={Math.round(safeDuration)}
              aria-valuenow={Math.round(displayTime)}
              onPointerDown={(e) => {
                try {
                  e.currentTarget.setPointerCapture(e.pointerId);
                } catch {
                  // Ignore unsupported or synthetic pointer capture
                }
                setIsDraggingScrubber(true);
                setDragPreviewTime(computeTimeFromPointer(e.clientX));
              }}
              onPointerMove={(e) => {
                if (!isDraggingScrubber) return;
                setDragPreviewTime(computeTimeFromPointer(e.clientX));
              }}
              onPointerUp={(e) => {
                if (!isDraggingScrubber) return;
                const finalTime = computeTimeFromPointer(e.clientX);
                setIsDraggingScrubber(false);
                onSeek(finalTime);
              }}
              onPointerCancel={() => setIsDraggingScrubber(false)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowRight') onSkipBy(5);
                if (e.key === 'ArrowLeft') onSkipBy(-5);
              }}
              className="relative min-h-[32px] flex items-center cursor-pointer touch-none select-none group focus-visible:outline-none"
            >
              <div className="w-full h-[3px] rounded-full bg-white/20 relative">
                <div
                  className="h-full rounded-full bg-white"
                  style={{ width: `${progressRatio * 100}%` }}
                />
                <div
                  className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full bg-white transition-transform group-hover:scale-110"
                  style={{ left: `${progressRatio * 100}%` }}
                />
              </div>
            </div>

            <div className="flex items-center justify-between font-mono tabular-nums text-[11px] text-white/50 -mt-0.5">
              <span>{formatTime(displayTime)}</span>
              <span>-{formatTime(Math.max(0, safeDuration - displayTime))}</span>
            </div>
          </div>

          {/* Primary Transport Controls (Shuffle · Prev · SkipBack · Play/Pause · SkipFwd · Next · Lyrics) */}
          <div className="w-full flex items-center justify-between shrink-0">
            <button
              type="button"
              onClick={onToggleShuffle}
              aria-label={shuffle ? 'Disable shuffle' : 'Enable shuffle'}
              aria-pressed={shuffle}
              className={`min-w-[40px] sm:min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center active:scale-95 transition-all ${
                shuffle ? 'text-white' : 'text-white/35 hover:text-white/75'
              }`}
            >
              <Shuffle size={18} strokeWidth={shuffle ? 2 : 1.5} />
            </button>

            <button
              type="button"
              onClick={onPrev}
              aria-label="Previous track"
              className="min-w-[40px] sm:min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center text-white/85 hover:text-white active:scale-95 transition-all"
            >
              <SkipBack size={21} strokeWidth={1.6} />
            </button>

            <button
              type="button"
              onClick={() => onSkipBy(-skipIntervalSeconds)}
              aria-label={`Back ${skipIntervalSeconds} seconds`}
              className="min-w-[40px] sm:min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center text-white/75 hover:text-white active:scale-95 transition-all relative"
            >
              <RotateCcw size={21} strokeWidth={1.5} />
              <span className="absolute text-[8px] font-mono font-medium mt-[2px]">
                {skipIntervalSeconds}
              </span>
            </button>

            <button
              type="button"
              onClick={onTogglePlay}
              aria-label={isPlaying ? 'Pause' : 'Play'}
              className="w-14 h-14 rounded-full bg-white text-black flex items-center justify-center hover:bg-white/90 active:scale-95 transition-transform shrink-0"
            >
              {isPlaying ? (
                <Pause size={22} className="fill-black" />
              ) : (
                <Play size={22} className="fill-black ml-0.5" />
              )}
            </button>

            <button
              type="button"
              onClick={() => onSkipBy(skipIntervalSeconds)}
              aria-label={`Forward ${skipIntervalSeconds} seconds`}
              className="min-w-[40px] sm:min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center text-white/75 hover:text-white active:scale-95 transition-all relative"
            >
              <RotateCw size={21} strokeWidth={1.5} />
              <span className="absolute text-[8px] font-mono font-medium mt-[2px]">
                {skipIntervalSeconds}
              </span>
            </button>

            <button
              type="button"
              onClick={onNext}
              aria-label="Next track"
              className="min-w-[40px] sm:min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center text-white/85 hover:text-white active:scale-95 transition-all"
            >
              <SkipForward size={21} strokeWidth={1.6} />
            </button>

            <button
              type="button"
              onClick={() => setIsLyricsOpen(true)}
              aria-label="Open lyrics"
              aria-expanded={isLyricsOpen}
              className={`min-w-[40px] sm:min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center active:scale-95 transition-all ${
                track.lyricsRaw ? 'text-white/95 hover:text-white' : 'text-white/40 hover:text-white/80'
              }`}
            >
              <AlignLeft size={19} strokeWidth={track.lyricsRaw ? 1.9 : 1.5} />
            </button>
          </div>

          {/* Utility Row: Equalizer · AirPlay */}
          <div className="pt-2.5 border-t border-white/[0.10] w-full flex items-center justify-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setIsEqOpen(true)}
              aria-expanded={isEqOpen}
              aria-haspopup="dialog"
              className={`min-h-[38px] px-4 rounded-full flex items-center justify-center gap-1.5 text-xs font-medium border active:scale-95 transition-all whitespace-nowrap ${
                isEqOpen || eqEnabled
                  ? 'border-white text-white bg-white/[0.08]'
                  : 'border-white/20 text-white/80 hover:text-white hover:border-white/45'
              }`}
            >
              <SlidersHorizontal size={13} strokeWidth={1.6} />
              <span>
                {eqEnabled
                  ? `EQ · ${EQ_PRESETS.find((p) => p.id === activePresetId)?.name ?? 'Custom'}`
                  : 'Equalizer'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                const opened = onOpenAirPlay();
                if (!opened) {
                  setAirPlayNotice(
                    'Apple AirPlay is only available in Safari on iOS, iPadOS, and macOS.',
                  );
                } else if (!airPlayAvailable && !isAirPlayActive) {
                  setAirPlayNotice(
                    'No AirPlay devices detected yet—open AirPlay from Control Center.',
                  );
                } else {
                  setAirPlayNotice(null);
                }
              }}
              aria-pressed={isAirPlayActive}
              aria-label="Apple AirPlay"
              className={`min-h-[38px] px-4 rounded-full flex items-center justify-center gap-1.5 text-xs font-medium border active:scale-95 transition-all whitespace-nowrap ${
                isAirPlayActive
                  ? 'border-white text-black bg-white'
                  : airPlayAvailable
                    ? 'border-white/35 text-white hover:border-white/65'
                    : 'border-white/20 text-white/75 hover:text-white hover:border-white/45'
              }`}
            >
              <Airplay size={13} strokeWidth={1.6} />
              <span>{isAirPlayActive ? 'AirPlay · On' : 'AirPlay'}</span>
            </button>
          </div>

          {(playbackError || airPlayNotice) && (
            <p className="text-center text-[11px] text-white/60 truncate shrink-0">
              {playbackError || airPlayNotice}
            </p>
          )}
        </div>
      </div>

      {/* Half-Screen Pop-Up Equalizer Sheet */}
      <AnimatePresence>
        {isEqOpen && (
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="10-Band Equalizer"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            onClick={() => setIsEqOpen(false)}
            className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xl flex items-end sm:items-center justify-center sm:p-6"
          >
            <motion.div
              initial={{ opacity: 0, y: 36 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 32 }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="w-full sm:max-w-lg min-h-[48vh] max-h-[62vh] bg-black border-t sm:border border-white/[0.18] rounded-t-3xl sm:rounded-3xl flex flex-col justify-between overflow-y-auto px-5 pt-2.5 pb-[calc(env(safe-area-inset-bottom,0px)+1.5rem)]"
            >
              <div>
                {/* Sheet Handle (mobile) */}
                <div className="pb-2 flex justify-center sm:hidden">
                  <div className="w-10 h-1.5 rounded-full bg-white/25" />
                </div>

                <div className="flex items-center justify-between pb-3 border-b border-white/[0.12] gap-3">
                  <div className="min-w-0">
                    <h2 className="text-sm font-semibold text-white">10-Band Equalizer</h2>
                    <p className="text-[11px] font-mono text-white/45 mt-0.5 truncate">
                      32 Hz – 16 kHz ·{' '}
                      {eqEnabled
                        ? EQ_PRESETS.find((p) => p.id === activePresetId)?.name ?? 'Custom'
                        : 'Bypassed'}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={onToggleEqEnabled}
                      aria-pressed={eqEnabled}
                      className={`min-h-[38px] px-3.5 rounded-full text-xs font-mono uppercase tracking-wider border transition-colors ${
                        eqEnabled
                          ? 'border-white text-black bg-white font-medium'
                          : 'border-white/25 text-white/55 hover:text-white'
                      }`}
                    >
                      {eqEnabled ? 'On' : 'Off'}
                    </button>

                    <button
                      type="button"
                      onClick={() => setIsEqOpen(false)}
                      aria-label="Close equalizer"
                      className="min-w-[38px] min-h-[38px] rounded-full border border-white/15 flex items-center justify-center text-white/60 hover:text-white hover:border-white/45 transition-colors"
                    >
                      <X size={16} strokeWidth={1.75} />
                    </button>
                  </div>
                </div>

                {/* EQ Presets */}
                <div className="flex flex-wrap gap-1.5 py-3 border-b border-white/[0.12]">
                  {EQ_PRESETS.map((preset) => {
                    const selected = activePresetId === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => onUpdateEqGains([...preset.gains] as EqBandGains)}
                        className={`min-h-[32px] px-3 rounded-full text-xs transition-colors border whitespace-nowrap ${
                          selected
                            ? 'border-white text-white bg-white/[0.08] font-medium'
                            : 'border-white/[0.14] text-white/55 hover:text-white hover:border-white/35'
                        }`}
                      >
                        {preset.name}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 10 Vertical Hairline Faders (32 Hz – 16 kHz) */}
              <div className="pt-4 grid grid-cols-10 gap-0.5 sm:gap-1">
                {EQ_BAND_LABELS.map((label, bandIdx) => {
                  const gain = eqGains[bandIdx] ?? 0;
                  return (
                    <EqBandFader
                      key={label}
                      label={label}
                      gain={gain}
                      disabled={!eqEnabled}
                      onChange={(nextGain) => {
                        const nextGains = [...eqGains] as EqBandGains;
                        nextGains[bandIdx] = nextGain;
                        onUpdateEqGains(nextGains);
                      }}
                    />
                  );
                })}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Pop-Up Lyrics Sheet inside Now Playing */}
      <AnimatePresence>
        {isLyricsOpen && (
          <LyricsView
            track={track}
            isPlaying={isPlaying}
            currentTime={currentTime}
            lyricsOffsetMs={lyricsOffsetMs}
            wordSyncEnabled={wordSyncEnabled}
            isSearchingOnline={isSearchingOnlineLyrics}
            loadingOnlineFile={loadingOnlineFile}
            onlineMatches={onlineMatches}
            activeOnlineFile={activeOnlineFile}
            onlineErrorLogs={onlineErrorLogs}
            onlineMessage={onlineLyricsMessage}
            getPlaybackSnapshot={getPlaybackSnapshot}
            onTogglePlay={onTogglePlay}
            onSeek={onSeek}
            onSaveLyrics={onSaveLyrics}
            onSearchOnline={onSearchOnlineLyrics}
            onSelectOnlineMatch={onSelectOnlineMatch}
            onClearOnlineErrorLogs={onClearOnlineErrorLogs}
            onDismissOnlineMessage={onDismissOnlineLyricsMessage}
            onChangeLyricsOffset={onChangeLyricsOffset}
            onClose={() => setIsLyricsOpen(false)}
          />
        )}
      </AnimatePresence>
    </>
  );
}

interface EqBandFaderProps {
  label: string;
  gain: number;
  disabled: boolean;
  onChange: (nextGain: number) => void;
}

function EqBandFader({ label, gain, disabled, onChange }: EqBandFaderProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);

  const updateFromClientY = (clientY: number) => {
    const el = trackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.height <= 0) return;
    const ratio = 1 - Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
    const db = Math.round((ratio * 24 - 12) * 2) / 2;
    onChange(db);
  };

  const percentFromBottom = ((gain + 12) / 24) * 100;
  const formattedGain = gain > 0 ? `+${gain}` : `${gain}`;

  return (
    <div className={`flex flex-col items-center min-w-0 ${disabled ? 'opacity-40' : ''}`}>
      <span className="font-mono tabular-nums text-[9px] sm:text-[10px] text-white/60 mb-3 whitespace-nowrap">
        {formattedGain}
      </span>

      <div
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label={`${label} Hz gain`}
        aria-valuemin={-12}
        aria-valuemax={12}
        aria-valuenow={gain}
        onPointerDown={(e) => {
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // Ignore unsupported or synthetic pointer capture
          }
          setDragging(true);
          updateFromClientY(e.clientY);
        }}
        onPointerMove={(e) => {
          if (!dragging) return;
          updateFromClientY(e.clientY);
        }}
        onPointerUp={() => setDragging(false)}
        onPointerCancel={() => setDragging(false)}
        onDoubleClick={() => onChange(0)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp') onChange(Math.min(12, gain + 1));
          if (e.key === 'ArrowDown') onChange(Math.max(-12, gain - 1));
        }}
        className="relative h-36 w-full max-w-[36px] rounded-full flex justify-center items-center cursor-ns-resize touch-none select-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/60"
      >
        <div className="w-[2px] rounded-full h-full bg-white/20 relative">
          <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-2 h-[1px] bg-white/30" />

          {gain >= 0 ? (
            <div
              className="absolute left-0 w-full rounded-full bg-white"
              style={{
                bottom: '50%',
                height: `${(gain / 12) * 50}%`,
              }}
            />
          ) : (
            <div
              className="absolute left-0 w-full rounded-full bg-white"
              style={{
                top: '50%',
                height: `${(Math.abs(gain) / 12) * 50}%`,
              }}
            />
          )}

          <div
            className="absolute left-1/2 -translate-x-1/2 translate-y-1/2 w-3.5 sm:w-4 h-1.5 rounded-full bg-white"
            style={{ bottom: `${percentFromBottom}%` }}
          />
        </div>
      </div>

      <button
        type="button"
        onClick={() => onChange(0)}
        title="Double-tap or click to reset to 0 dB"
        className="mt-3 min-h-[32px] w-full rounded-full font-mono text-[9px] sm:text-[10px] text-white/50 hover:text-white transition-colors text-center whitespace-nowrap"
      >
        {label}
      </button>
    </div>
  );
}
