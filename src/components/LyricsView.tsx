import {
  ArrowDown,
  Check,
  ChevronDown,
  FileText,
  ListMusic,
  Pause,
  Pencil,
  Play,
  RotateCcw,
  Search,
  Upload,
  X,
} from 'lucide-react';
import { motion } from 'motion/react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { LyricLine, Track } from '../types/audio';
import { detectAndParseLyrics, formatTime } from '../utils/audioMetadata';
import type { OnlineTtmlCandidate } from '../utils/onlineLyrics';
import { lockPortraitOrientation, unlockScreenOrientation } from '../utils/orientation';
import { Artwork } from './Artwork';

interface LyricsViewProps {
  track: Track | null;
  isPlaying: boolean;
  currentTime: number;
  lyricsOffsetMs: number;
  wordSyncEnabled: boolean;
  isSearchingOnline: boolean;
  loadingOnlineFile: string | null;
  onlineMatches: OnlineTtmlCandidate[];
  activeOnlineFile?: string;
  onlineErrorLogs: string[];
  onlineMessage: string | null;
  getPlaybackSnapshot: () => { time: number; seeking: boolean };
  onTogglePlay: () => void;
  onSeek: (seconds: number) => void;
  onSaveLyrics: (
    trackId: string,
    lyricsRaw: string,
    syncedLyrics: LyricLine[] | undefined,
    source: 'lrc' | 'ttml' | 'manual',
  ) => void;
  onSearchOnline: (customQuery?: string) => void;
  onSelectOnlineMatch: (candidate: OnlineTtmlCandidate) => void;
  onClearOnlineErrorLogs: () => void;
  onDismissOnlineMessage: () => void;
  onChangeLyricsOffset: (offsetMs: number) => void;
  onClose: () => void;
}

interface SyncedLyricRowProps {
  line: LyricLine;
  index: number;
  isCurrent: boolean;
  isFinishedInGap: boolean;
  isPast: boolean;
  isNextUp: boolean;
  distance: number;
  wordSyncEnabled: boolean;
  activeTimeSec: number; // only passed to active/gap row; -1 for all other rows to avoid re-renders
  nextLineStartSec?: number;
  onSelectLine: (index: number, startTimeSec: number) => void;
  registerRef: (index: number, el: HTMLButtonElement | null) => void;
}

const SyncedLyricRow = memo(function SyncedLyricRow({
  line,
  index,
  isCurrent,
  isFinishedInGap,
  isPast,
  isNextUp,
  distance,
  wordSyncEnabled,
  activeTimeSec,
  nextLineStartSec,
  onSelectLine,
  registerRef,
}: SyncedLyricRowProps) {
  const lineStartSec =
    typeof line.startTime === 'number' && Number.isFinite(line.startTime)
      ? line.startTime
      : line.timeMs / 1000;
  const lineEndSec =
    typeof line.endTime === 'number' && Number.isFinite(line.endTime)
      ? line.endTime
      : line.endMs !== undefined
        ? line.endMs / 1000
        : nextLineStartSec;

  const hasWordTiming =
    isCurrent &&
    wordSyncEnabled &&
    activeTimeSec >= 0 &&
    Boolean(line.words && line.words.length > 0);

  const spacingClass =
    index === 0 ? '' : line.stanzaBreakBefore ? 'mt-8' : 'mt-2.5';

  const opacityClass = isCurrent
    ? 'opacity-100'
    : isNextUp
      ? 'opacity-55 hover:opacity-85'
      : isPast
        ? distance <= 2
          ? 'opacity-26 hover:opacity-65'
          : 'opacity-18 hover:opacity-60'
        : distance <= 3
          ? 'opacity-42 hover:opacity-80'
          : 'opacity-26 hover:opacity-70';

  return (
    <div className={spacingClass}>
      <button
        ref={(el) => registerRef(index, el)}
        type="button"
        onClick={() => onSelectLine(index, lineStartSec)}
        className={`block w-full text-left px-3 py-2 -mx-3 rounded-2xl transition-opacity duration-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/50 ${opacityClass} ${
          line.isBackground
            ? 'text-[17px] sm:text-[20px] leading-[1.22] font-bold italic tracking-tight pl-6'
            : 'text-[22px] sm:text-[26px] leading-[1.18] font-bold tracking-tight text-white'
        }`}
      >
        {hasWordTiming && line.words ? (
          <span className="font-bold tracking-tight">
            {line.words.map((word, wIdx) => {
              const wordStart =
                typeof word.startTime === 'number' && Number.isFinite(word.startTime)
                  ? word.startTime
                  : word.timeMs / 1000;
              const nextWord = line.words![wIdx + 1];
              const nextWordStart = nextWord
                ? typeof nextWord.startTime === 'number' && Number.isFinite(nextWord.startTime)
                  ? nextWord.startTime
                  : nextWord.timeMs / 1000
                : undefined;
              const rawWordEnd =
                typeof word.endTime === 'number' && Number.isFinite(word.endTime)
                  ? word.endTime
                  : word.endMs !== undefined
                    ? word.endMs / 1000
                    : undefined;
              const wordEnd =
                rawWordEnd !== undefined && rawWordEnd > wordStart
                  ? rawWordEnd
                  : nextWordStart !== undefined && nextWordStart > wordStart
                    ? nextWordStart
                    : lineEndSec !== undefined && lineEndSec > wordStart
                      ? lineEndSec
                      : wordStart + 0.45;

              if (activeTimeSec >= wordEnd) {
                return (
                  <span key={`${wordStart}-${wIdx}`} className="font-bold text-white">
                    {word.text}
                  </span>
                );
              }

              if (activeTimeSec < wordStart) {
                return (
                  <span key={`${wordStart}-${wIdx}`} className="font-bold text-white/38">
                    {word.text}
                  </span>
                );
              }

              const spanDur = Math.max(0.05, wordEnd - wordStart);
              const progress = Math.min(1, Math.max(0, (activeTimeSec - wordStart) / spanDur));
              const sweepPct = Math.round(progress * 1000) / 10;

              return (
                <span
                  key={`${wordStart}-${wIdx}`}
                  className="font-bold"
                  style={{
                    backgroundImage: `linear-gradient(90deg, #ffffff ${sweepPct}%, rgba(255,255,255,0.38) ${Math.min(100, sweepPct + 8)}%)`,
                    WebkitBackgroundClip: 'text',
                    backgroundClip: 'text',
                    WebkitTextFillColor: 'transparent',
                  }}
                >
                  {word.text}
                </span>
              );
            })}
          </span>
        ) : (
          line.text || '···'
        )}
      </button>

      {isFinishedInGap &&
        activeTimeSec >= 0 &&
        lineEndSec !== undefined &&
        nextLineStartSec !== undefined &&
        nextLineStartSec > lineEndSec && (
          <div className="mt-4 mb-2 px-3">
            <div className="w-20 h-[2px] rounded-full bg-white/15 overflow-hidden">
              <div
                className="h-full rounded-full bg-white/70"
                style={{
                  width: `${Math.min(
                    100,
                    Math.max(
                      4,
                      ((activeTimeSec - lineEndSec) / Math.max(0.001, nextLineStartSec - lineEndSec)) *
                        100,
                    ),
                  )}%`,
                }}
              />
            </div>
          </div>
        )}
    </div>
  );
});

export function LyricsView({
  track,
  isPlaying,
  currentTime,
  lyricsOffsetMs,
  wordSyncEnabled,
  isSearchingOnline,
  loadingOnlineFile,
  onlineMatches,
  activeOnlineFile,
  onlineErrorLogs,
  onlineMessage,
  getPlaybackSnapshot,
  onTogglePlay,
  onSeek,
  onSaveLyrics,
  onSearchOnline,
  onSelectOnlineMatch,
  onClearOnlineErrorLogs,
  onDismissOnlineMessage,
  onChangeLyricsOffset,
  onClose,
}: LyricsViewProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [showMatchesDrawer, setShowMatchesDrawer] = useState(false);
  const [searchQueryInput, setSearchQueryInput] = useState('');
  const [draftText, setDraftText] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [liveTimeSec, setLiveTimeSec] = useState(() => currentTime);
  const [isUserScrolling, setIsUserScrolling] = useState(false);

  const lyricFileInputRef = useRef<HTMLInputElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const lineRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const userScrolledRef = useRef(false);
  const scrollTimerRef = useRef<number | null>(null);
  const seekHoldRef = useRef<{
    targetSec: number;
    clickedAt: number;
    minUntil: number;
    maxUntil: number;
  } | null>(null);

  useEffect(() => {
    setIsEditing(false);
    setShowMatchesDrawer(false);
    setImportError(null);
    userScrolledRef.current = false;
    setIsUserScrolling(false);
    seekHoldRef.current = null;
    if (track) {
      const cleanArtist =
        track.artist && track.artist.toLowerCase() !== 'unknown artist' ? track.artist : '';
      setSearchQueryInput([track.title, cleanArtist].filter(Boolean).join(' '));
    } else {
      setSearchQueryInput('');
    }
  }, [track?.id]);

  useEffect(() => {
    if (!isEditing) {
      setDraftText(track?.lyricsRaw ?? '');
    }
  }, [track?.lyricsRaw, isEditing]);

  useEffect(() => {
    void unlockScreenOrientation();
    return () => {
      void lockPortraitOrientation();
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const syncedLines = track?.syncedLyrics;
  const hasSynced = Boolean(syncedLines && syncedLines.length > 0);

  // Sync liveTimeSec directly to audio.currentTime when paused or on external updates
  useEffect(() => {
    const hold = seekHoldRef.current;
    if (hold) {
      const nowPerf = performance.now();
      const snap = getPlaybackSnapshot();
      const actualSec = snap.time;
      if (
        !snap.seeking &&
        nowPerf >= hold.minUntil &&
        Math.abs(actualSec - hold.targetSec) < 0.55
      ) {
        seekHoldRef.current = null;
        setLiveTimeSec(actualSec);
      } else if (nowPerf >= hold.maxUntil) {
        seekHoldRef.current = null;
        setLiveTimeSec(actualSec);
      }
      return;
    }

    if (!isPlaying) {
      setLiveTimeSec(currentTime);
    }
  }, [currentTime, isPlaying, getPlaybackSnapshot]);

  // 60fps animation frame reader polling live audio.currentTime while playing synced lyrics
  useEffect(() => {
    if (!isPlaying || !hasSynced || isEditing) return;
    let rafId = 0;

    const tick = () => {
      const nowPerf = performance.now();
      const snap = getPlaybackSnapshot();
      const actualSec = snap.time;
      const hold = seekHoldRef.current;

      if (hold) {
        const landed =
          !snap.seeking &&
          nowPerf >= hold.minUntil &&
          Math.abs(actualSec - hold.targetSec) < 0.55;

        if (landed || nowPerf >= hold.maxUntil) {
          seekHoldRef.current = null;
          setLiveTimeSec(actualSec);
        } else {
          setLiveTimeSec(hold.targetSec + (nowPerf - hold.clickedAt) / 1000);
        }
      } else {
        setLiveTimeSec(actualSec);
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, hasSynced, isEditing, getPlaybackSnapshot]);

  const lyricOffsetSec = lyricsOffsetMs / 1000;
  const effectiveTimeSec = liveTimeSec + lyricOffsetSec;

  const { activeIndices, scrollTargetIndex, lastEndedIndex, inInterlude } = useMemo(() => {
    const empty = {
      activeIndices: new Set<number>(),
      scrollTargetIndex: -1,
      lastEndedIndex: -1,
      inInterlude: false,
    };
    if (!syncedLines || syncedLines.length === 0) {
      return empty;
    }

    const active = new Set<number>();
    let primaryActive = -1;
    let lastStarted = -1;

    for (let i = 0; i < syncedLines.length; i++) {
      const line = syncedLines[i];
      const lineStart =
        typeof line.startTime === 'number' && Number.isFinite(line.startTime)
          ? line.startTime
          : line.timeMs / 1000;
      const nextLine = syncedLines[i + 1];
      const nextStart = nextLine
        ? typeof nextLine.startTime === 'number' && Number.isFinite(nextLine.startTime)
          ? nextLine.startTime
          : nextLine.timeMs / 1000
        : undefined;
      const explicitEnd =
        typeof line.endTime === 'number' && Number.isFinite(line.endTime)
          ? line.endTime
          : line.endMs !== undefined
            ? line.endMs / 1000
            : undefined;
      const lineEnd =
        explicitEnd !== undefined && explicitEnd > lineStart
          ? explicitEnd
          : nextStart !== undefined && nextStart > lineStart
            ? nextStart
            : Number.POSITIVE_INFINITY;

      if (effectiveTimeSec >= lineStart) {
        lastStarted = i;
      }

      if (effectiveTimeSec >= lineStart && effectiveTimeSec < lineEnd) {
        active.add(i);
        if (primaryActive < 0 || !line.isBackground) {
          primaryActive = i;
        }
      }
    }

    if (active.size > 0) {
      return {
        activeIndices: active,
        scrollTargetIndex: primaryActive,
        lastEndedIndex: primaryActive,
        inInterlude: false,
      };
    }

    if (lastStarted >= 0) {
      const prevLine = syncedLines[lastStarted];
      const nextLine = syncedLines[lastStarted + 1];
      const prevEnd =
        typeof prevLine.endTime === 'number' && Number.isFinite(prevLine.endTime)
          ? prevLine.endTime
          : prevLine.endMs !== undefined
            ? prevLine.endMs / 1000
            : undefined;
      const nextStart = nextLine
        ? typeof nextLine.startTime === 'number' && Number.isFinite(nextLine.startTime)
          ? nextLine.startTime
          : nextLine.timeMs / 1000
        : undefined;
      const gapLength =
        prevEnd !== undefined && nextStart !== undefined ? nextStart - prevEnd : 0;

      return {
        activeIndices: active,
        scrollTargetIndex: lastStarted,
        lastEndedIndex: lastStarted,
        inInterlude:
          prevEnd !== undefined &&
          effectiveTimeSec >= prevEnd &&
          (nextStart === undefined || gapLength > 1.2),
      };
    }

    return empty;
  }, [syncedLines, effectiveTimeSec]);

  const scrollLineToSweetSpot = useCallback((index: number, behavior: ScrollBehavior = 'smooth') => {
    const container = scrollContainerRef.current;
    const targetEl = lineRefs.current[index];
    if (!container || !targetEl) return;

    const containerHeight = container.clientHeight;
    const elTop = targetEl.offsetTop;
    const elHeight = targetEl.offsetHeight;
    const desiredTop = Math.max(0, elTop - containerHeight * 0.36 + elHeight / 2);

    try {
      container.scrollTo({
        top: desiredTop,
        behavior,
      });
    } catch {
      container.scrollTop = desiredTop;
    }
  }, []);

  // Auto-follow active line inside dedicated scroll stage
  useEffect(() => {
    if (!hasSynced || isEditing || scrollTargetIndex < 0) return;
    if (userScrolledRef.current) return;
    scrollLineToSweetSpot(scrollTargetIndex, 'smooth');
  }, [scrollTargetIndex, hasSynced, isEditing, scrollLineToSweetSpot]);

  const handleManualScrollIntent = () => {
    if (!userScrolledRef.current) {
      userScrolledRef.current = true;
      setIsUserScrolling(true);
    }
    if (scrollTimerRef.current) window.clearTimeout(scrollTimerRef.current);
    scrollTimerRef.current = window.setTimeout(() => {
      userScrolledRef.current = false;
      setIsUserScrolling(false);
    }, 4500);
  };

  const handleResumeSync = () => {
    if (scrollTimerRef.current) window.clearTimeout(scrollTimerRef.current);
    userScrolledRef.current = false;
    setIsUserScrolling(false);
    if (scrollTargetIndex >= 0) {
      scrollLineToSweetSpot(scrollTargetIndex, 'smooth');
    } else if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleSelectLine = useCallback(
    (index: number, startTimeSec: number) => {
      if (scrollTimerRef.current) window.clearTimeout(scrollTimerRef.current);
      userScrolledRef.current = false;
      setIsUserScrolling(false);

      // Optimistic lock so line highlights instantaneously without bouncing during async audio seek
      const targetSec = Math.max(0, startTimeSec - lyricOffsetSec);
      const nowPerf = performance.now();
      seekHoldRef.current = {
        targetSec,
        clickedAt: nowPerf,
        minUntil: nowPerf + 280,
        maxUntil: nowPerf + 950,
      };
      setLiveTimeSec(targetSec);
      scrollLineToSweetSpot(index, 'smooth');
      onSeek(targetSec);
    },
    [lyricOffsetSec, onSeek, scrollLineToSweetSpot],
  );

  const registerLineRef = useCallback((index: number, el: HTMLButtonElement | null) => {
    lineRefs.current[index] = el;
  }, []);

  const draftPreview = useMemo(() => {
    const trimmed = draftText.trim();
    if (!trimmed) return null;
    const parsed = detectAndParseLyrics(trimmed, track?.duration);
    if (parsed.format === 'ttml' && parsed.syncedLyrics) {
      return `TTML detected · ${parsed.syncedLyrics.length} synced lines`;
    }
    if (parsed.format === 'lrc' && parsed.syncedLyrics) {
      return `LRC detected · ${parsed.syncedLyrics.length} synced lines`;
    }
    const lineCount = (parsed.lyricsRaw ?? trimmed).split(/\r?\n/).filter(Boolean).length;
    return `Plain text · ${lineCount} ${lineCount === 1 ? 'line' : 'lines'}`;
  }, [draftText, track?.duration]);

  const handleImportLyricFile = async (file: File) => {
    if (!track) return;
    setImportError(null);
    try {
      const rawBuffer = await file.arrayBuffer();
      const bytes = new Uint8Array(rawBuffer);
      let text = '';
      if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
        text = new TextDecoder('utf-16le').decode(bytes.subarray(2));
      } else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
        text = new TextDecoder('utf-16be').decode(bytes.subarray(2));
      } else {
        text = new TextDecoder('utf-8').decode(bytes);
      }
      text = text.replace(/^\uFEFF/, '');

      if (!text.trim() || text.includes('\u0000')) {
        setImportError('Choose a readable lyric file (.ttml, .lrc, .txt, or .xml).');
        return;
      }

      const parsed = detectAndParseLyrics(text, track.duration);
      const lower = file.name.toLowerCase();
      const source: 'lrc' | 'ttml' | 'manual' =
        parsed.format === 'ttml'
          ? 'ttml'
          : parsed.format === 'lrc'
            ? 'lrc'
            : lower.endsWith('.ttml') || lower.endsWith('.xml')
              ? 'ttml'
              : lower.endsWith('.lrc')
                ? 'lrc'
                : 'manual';

      onSaveLyrics(track.id, parsed.lyricsRaw ?? text, parsed.syncedLyrics, source);
      setIsEditing(false);
    } catch {
      setImportError('Could not read the selected lyric file.');
    }
  };

  const handleSaveManual = () => {
    if (!track) return;
    setImportError(null);
    const trimmed = draftText.trim();
    if (!trimmed) {
      onSaveLyrics(track.id, '', undefined, 'manual');
      setIsEditing(false);
      return;
    }
    const parsed = detectAndParseLyrics(trimmed, track.duration);
    const source: 'lrc' | 'ttml' | 'manual' =
      parsed.format === 'ttml'
        ? 'ttml'
        : parsed.format === 'lrc'
          ? 'lrc'
          : 'manual';

    onSaveLyrics(track.id, parsed.lyricsRaw ?? trimmed, parsed.syncedLyrics, source);
    setIsEditing(false);
  };

  if (!track) {
    return null;
  }

  const hasAnyLyrics = Boolean(track.lyricsRaw && track.lyricsRaw.trim().length > 0);

  return (
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-label="Lyrics"
      initial={{ opacity: 0, y: 12, scale: 0.985 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 12, scale: 0.985 }}
      transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        const file = e.dataTransfer.files?.[0];
        if (file) void handleImportLyricFile(file);
      }}
      className="fixed inset-0 z-50 bg-black/85 backdrop-blur-2xl flex items-end sm:items-center justify-center pt-[max(env(safe-area-inset-top,0px),12px)] sm:p-6"
    >
      <div className="w-full h-full sm:h-[88dvh] sm:max-w-3xl bg-black border-t sm:border border-white/[0.16] rounded-t-3xl sm:rounded-3xl flex flex-col overflow-hidden pb-[env(safe-area-inset-bottom,0px)]">
        {/* Omit accept filter so OS/iOS file pickers never grey out .ttml or .lrc files */}
        <input
          ref={lyricFileInputRef}
          type="file"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void handleImportLyricFile(file);
            e.target.value = '';
          }}
        />

        {/* Drag / Sheet Handle */}
        <div className="pt-2.5 pb-1 flex justify-center sm:hidden shrink-0">
          <button
            type="button"
            onClick={onClose}
            aria-label="Close lyrics"
            className="w-10 h-1.5 rounded-full bg-white/25"
          />
        </div>

        {/* Pinned Pop-Up Header */}
        <header className="shrink-0 px-4 sm:px-6 pt-3 pb-4 flex items-center justify-between gap-3 border-b border-white/[0.12]">
          <div className="flex items-center gap-3 min-w-0">
            <Artwork
              src={track.artworkUrl}
              alt={track.title}
              sizeClass="w-10 h-10"
              roundedClass="rounded-xl"
              iconSize={16}
            />
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-semibold text-white truncate">
                {track.title}
              </h2>
              <div className="flex items-center gap-1.5 text-xs text-white/50 truncate">
                <span className="truncate">{track.artist}</span>
                {hasSynced && !isEditing && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums text-[11px] text-white/40 shrink-0">
                      {formatTime(liveTimeSec)}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onTogglePlay}
              aria-label={isPlaying ? 'Pause' : 'Play'}
              className="min-w-[44px] min-h-[44px] rounded-full border border-white/20 flex items-center justify-center text-white hover:border-white/60 transition-colors"
            >
              {isPlaying ? (
                <Pause size={15} className="fill-white" />
              ) : (
                <Play size={15} className="fill-white ml-0.5" />
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                setShowMatchesDrawer(true);
                onSearchOnline(searchQueryInput.trim() || undefined);
              }}
              disabled={isSearchingOnline}
              aria-label="Search Online Lyrics"
              title="Search Online Lyrics"
              className="min-h-[44px] px-3 rounded-full border border-white/20 text-xs font-medium text-white/85 hover:text-white hover:border-white/60 transition-colors flex items-center gap-1.5 whitespace-nowrap disabled:opacity-45"
            >
              <Search size={14} strokeWidth={1.6} className={isSearchingOnline ? 'animate-pulse' : ''} />
              <span className="hidden sm:inline">
                {isSearchingOnline ? 'Searching…' : 'Search Online Lyrics'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => lyricFileInputRef.current?.click()}
              aria-label="Import .lrc or .ttml file"
              className="min-h-[44px] px-3 rounded-full border border-white/20 text-xs font-medium text-white/85 hover:text-white hover:border-white/60 transition-colors flex items-center gap-1.5 whitespace-nowrap"
            >
              <Upload size={14} strokeWidth={1.6} />
              <span className="hidden sm:inline">.lrc / .ttml</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setDraftText(track.lyricsRaw ?? '');
                setIsEditing((v) => !v);
              }}
              aria-label={isEditing ? 'Cancel editing' : 'Input or edit lyrics'}
              className={`min-h-[44px] px-3 rounded-full border text-xs font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap ${
                isEditing
                  ? 'border-white bg-white text-black'
                  : 'border-white/20 text-white/85 hover:text-white hover:border-white/60'
              }`}
            >
              <Pencil size={13} strokeWidth={1.6} />
              <span className="hidden sm:inline">
                {isEditing ? 'Cancel' : hasAnyLyrics ? 'Edit' : 'Input'}
              </span>
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close lyrics"
              className="min-w-[44px] min-h-[44px] rounded-full border border-white/20 flex items-center justify-center text-white/75 hover:text-white hover:border-white/60 transition-colors"
            >
              <X size={16} strokeWidth={1.75} className="hidden sm:block" />
              <ChevronDown size={18} strokeWidth={1.75} className="sm:hidden" />
            </button>
          </div>
        </header>

        {importError && (
          <div className="shrink-0 px-4 sm:px-6 py-2.5 border-b border-white/[0.12] flex items-center justify-between gap-3 text-xs text-white/80">
            <span>{importError}</span>
            <button
              type="button"
              onClick={() => setImportError(null)}
              className="text-white/50 hover:text-white underline underline-offset-4 shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Online Lookup Error Log inside modal */}
        {onlineErrorLogs.length > 0 && (
          <div className="shrink-0 px-4 sm:px-6 py-2.5 border-b border-white/[0.14] bg-white/[0.03]">
            <div className="flex items-center justify-between gap-2 mb-1">
              <span className="text-[11px] font-mono uppercase tracking-wider text-white/75">
                Online Lookup Log
              </span>
              <button
                type="button"
                onClick={onClearOnlineErrorLogs}
                className="text-[11px] text-white/50 hover:text-white underline underline-offset-4"
              >
                Clear
              </button>
            </div>
            <div className="max-h-20 overflow-y-auto oled-scrollbar space-y-1">
              {onlineErrorLogs.map((entry, idx) => (
                <p key={`${idx}-${entry.slice(0, 16)}`} className="text-[11px] font-mono text-white/65 break-all">
                  {entry}
                </p>
              ))}
            </div>
          </div>
        )}

        {/* Online Lyrics Search Box & Matching Results (when lyrics are already displayed) */}
        {hasAnyLyrics && !isEditing && (showMatchesDrawer || onlineMatches.length > 0 || isSearchingOnline) && (
          <div className="shrink-0 border-b border-white/[0.12]">
            <div className="px-4 sm:px-6 py-2 flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setShowMatchesDrawer((v) => !v)}
                className="text-xs text-white/75 hover:text-white transition-colors flex items-center gap-2 min-h-[32px]"
              >
                <ListMusic size={14} strokeWidth={1.6} />
                <span>
                  {onlineMatches.length > 0
                    ? `${onlineMatches.length} online ${onlineMatches.length === 1 ? 'match' : 'matches'} · ${showMatchesDrawer ? 'Hide search' : 'Search / Switch version'}`
                    : showMatchesDrawer
                      ? 'Hide online search'
                      : 'Search online lyrics'}
                </span>
              </button>
              {activeOnlineFile && (
                <span className="text-[11px] font-mono text-white/40 truncate max-w-[45%]">
                  {activeOnlineFile}
                </span>
              )}
            </div>

            {showMatchesDrawer && (
              <div className="px-4 sm:px-6 pb-3.5 pt-2 border-t border-white/[0.08] space-y-3">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    onSearchOnline(searchQueryInput.trim() || undefined);
                  }}
                  className="rounded-2xl border border-white/[0.16] p-2.5 bg-black space-y-2"
                >
                  <div className="flex items-center gap-2">
                    <Search size={14} className="text-white/45 shrink-0 ml-1" />
                    <input
                      type="search"
                      value={searchQueryInput}
                      onChange={(e) => setSearchQueryInput(e.target.value)}
                      placeholder="Search song title or artist (e.g. Rap God)"
                      aria-label="Search online lyrics query"
                      className="flex-1 min-h-[36px] bg-transparent text-xs sm:text-sm text-white placeholder:text-white/35 focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={isSearchingOnline}
                      className="min-h-[36px] px-4 rounded-full bg-white text-black text-xs font-medium hover:bg-white/90 transition-colors disabled:opacity-50 shrink-0"
                    >
                      {isSearchingOnline ? 'Searching…' : 'Search'}
                    </button>
                  </div>

                  <div className="flex items-start justify-between gap-2 px-1 pt-1 border-t border-white/[0.08] text-[11px] font-mono text-white/65">
                    <span className="break-words leading-snug">
                      {onlineMessage ||
                        (isSearchingOnline
                          ? 'Searching database...'
                          : `${onlineMatches.length} matching ${onlineMatches.length === 1 ? 'result' : 'results'}`)}
                    </span>
                    {onlineMessage && !isSearchingOnline && (
                      <button
                        type="button"
                        onClick={onDismissOnlineMessage}
                        className="text-white/45 hover:text-white shrink-0"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </form>

                {onlineMatches.length > 0 && (
                  <div className="max-h-52 overflow-y-auto oled-scrollbar divide-y divide-white/[0.10] rounded-2xl border border-white/[0.14]">
                    {onlineMatches.map((candidate) => {
                      const isLoaded = activeOnlineFile === candidate.rawLyricFile;
                      const isLoadingRow = loadingOnlineFile === candidate.rawLyricFile;
                      return (
                        <button
                          key={candidate.id}
                          type="button"
                          disabled={isLoadingRow}
                          onClick={() => {
                            onSelectOnlineMatch(candidate);
                            setShowMatchesDrawer(false);
                          }}
                          className="w-full py-2.5 px-3 text-left flex items-center justify-between gap-3 hover:bg-white/[0.04] transition-colors disabled:opacity-50"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-white truncate flex items-center gap-1.5">
                              <span className="truncate">{candidate.title}</span>
                              {candidate.trackExplicitness === 'explicit' && (
                                <span
                                  title="Explicit"
                                  className="px-1 py-[1px] rounded bg-white/15 text-[9px] font-mono text-white/85 shrink-0"
                                >
                                  E
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-white/55 truncate mt-0.5">
                              {candidate.artists.length > 0
                                ? candidate.artists.join(', ')
                                : 'Unknown Artist'}
                              {candidate.album ? ` · ${candidate.album}` : ''}
                              {candidate.duration ? ` · ${formatTime(candidate.duration)}` : ''}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className="rounded-md border border-white/15 px-2 py-0.5 text-[10px] font-mono text-white/70">
                              {candidate.source === 'betterlyrics'
                                ? 'BetterLyrics'
                                : candidate.source === 'paxsenix'
                                  ? 'Paxsenix'
                                  : 'LRCLIB'}
                            </span>
                            <span className="rounded-md border border-white/15 px-2 py-0.5 text-[10px] font-mono text-white/60">
                              {candidate.hasWordSync
                                ? 'TTML'
                                : candidate.isSynced
                                  ? 'LRC'
                                  : 'Text'}
                            </span>
                            <span className="rounded-md border border-white/15 px-2 py-0.5 text-[10px] font-mono text-white/50">
                              {candidate.matchType === 'title+artist+duration'
                                ? 'Exact'
                                : candidate.matchType === 'title+artist'
                                  ? 'Title+Artist'
                                  : candidate.matchType === 'query'
                                    ? 'Query'
                                    : 'Title'}
                            </span>
                            {isLoadingRow ? (
                              <span className="text-[11px] font-mono text-white/75">
                                Loading…
                              </span>
                            ) : isLoaded ? (
                              <Check size={14} className="text-white" />
                            ) : null}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Body */}
        {isEditing || !hasAnyLyrics ? (
          <div className="flex-1 overflow-y-auto no-scrollbar px-4 sm:px-8 pt-6 pb-10">
            <div className="max-w-2xl mx-auto">
              {!hasAnyLyrics && !isEditing && (
                <div className="mb-6 pb-6 border-b border-white/[0.12]">
                  <div className="flex items-center gap-2.5 text-white">
                    <FileText size={18} strokeWidth={1.5} className="text-white/60" />
                    <h3 className="text-base font-medium">Search or import lyrics</h3>
                  </div>
                  <p className="text-sm text-white/50 mt-2 leading-relaxed">
                    Search online lyrics databases, choose a{' '}
                    <span className="font-mono text-white/75">.lrc</span> or{' '}
                    <span className="font-mono text-white/75">.ttml</span> file from your device,
                    or paste lyrics below.
                  </p>

                  {/* Visible Lyrics Search Box + Status */}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      onSearchOnline(searchQueryInput.trim() || undefined);
                    }}
                    className="mt-4 rounded-2xl border border-white/[0.18] p-3 bg-black space-y-2.5"
                  >
                    <div className="flex items-center gap-2">
                      <Search size={15} className="text-white/45 shrink-0 ml-1" />
                      <input
                        type="search"
                        value={searchQueryInput}
                        onChange={(e) => setSearchQueryInput(e.target.value)}
                        placeholder="Search song title or artist (e.g. Rap God)"
                        aria-label="Search online lyrics query"
                        className="flex-1 min-h-[40px] bg-transparent text-sm text-white placeholder:text-white/35 focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={isSearchingOnline}
                        className="min-h-[40px] px-4 rounded-full bg-white text-black text-xs font-medium hover:bg-white/90 transition-colors inline-flex items-center gap-1.5 disabled:opacity-50 shrink-0"
                      >
                        <span>
                          {isSearchingOnline ? 'Searching…' : 'Search Online Lyrics'}
                        </span>
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/[0.10] text-[11px] font-mono text-white/70">
                      <span className="break-words">
                        {isSearchingOnline
                          ? onlineMessage || 'Searching lyrics pipeline...'
                          : onlineMessage ||
                            'Ready to search Apple Music TTML (BetterLyrics / Paxsenix) & LRCLIB.'}
                      </span>
                      {onlineMessage && !isSearchingOnline && (
                        <button
                          type="button"
                          onClick={onDismissOnlineMessage}
                          className="text-white/45 hover:text-white shrink-0"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </form>

                  <div className="mt-3 flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => lyricFileInputRef.current?.click()}
                      className="min-h-[44px] px-4 rounded-full border border-white/25 text-xs font-medium text-white hover:border-white/70 transition-colors inline-flex items-center gap-2"
                    >
                      <Upload size={14} />
                      <span>Choose .lrc or .ttml File</span>
                    </button>
                  </div>

                  {onlineMatches.length > 0 && (
                    <div className="mt-5 pt-4 border-t border-white/[0.12]">
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-xs font-mono uppercase tracking-wider text-white/60">
                          Top Matching Results ({onlineMatches.length})
                        </span>
                      </div>
                      <div className="divide-y divide-white/[0.10] rounded-2xl border border-white/[0.14] overflow-hidden">
                        {onlineMatches.map((candidate) => {
                          const isLoadingRow = loadingOnlineFile === candidate.rawLyricFile;
                          return (
                            <button
                              key={candidate.id}
                              type="button"
                              disabled={isLoadingRow}
                              onClick={() => onSelectOnlineMatch(candidate)}
                              className="w-full px-3.5 py-3 text-left flex items-center justify-between gap-3 hover:bg-white/[0.05] transition-colors disabled:opacity-50"
                            >
                              <div className="min-w-0">
                                <div className="text-sm font-medium text-white truncate flex items-center gap-1.5">
                                  <span className="truncate">{candidate.title}</span>
                                  {candidate.trackExplicitness === 'explicit' && (
                                    <span
                                      title="Explicit"
                                      className="px-1 py-[1px] rounded bg-white/15 text-[9px] font-mono text-white/85 shrink-0"
                                    >
                                      E
                                    </span>
                                  )}
                                </div>
                                <div className="text-xs text-white/55 truncate mt-0.5">
                                  {candidate.artists.length > 0
                                    ? candidate.artists.join(', ')
                                    : 'Unknown Artist'}
                                  {candidate.album ? ` · ${candidate.album}` : ''}
                                  {candidate.duration ? ` · ${formatTime(candidate.duration)}` : ''}
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <span className="rounded-md border border-white/15 px-2 py-0.5 text-[10px] font-mono text-white/70">
                                  {candidate.source === 'betterlyrics'
                                    ? 'BetterLyrics'
                                    : candidate.source === 'paxsenix'
                                      ? 'Paxsenix'
                                      : 'LRCLIB'}
                                </span>
                                <span className="rounded-md border border-white/15 px-2 py-0.5 text-[10px] font-mono text-white/60">
                                  {candidate.hasWordSync
                                    ? 'TTML'
                                    : candidate.isSynced
                                      ? 'LRC'
                                      : 'Text'}
                                </span>
                                <span className="rounded-md border border-white/15 px-2 py-0.5 text-[10px] font-mono text-white/50">
                                  {candidate.matchType === 'title+artist+duration'
                                    ? 'Exact'
                                    : candidate.matchType === 'title+artist'
                                      ? 'Title+Artist'
                                      : candidate.matchType === 'query'
                                        ? 'Query'
                                        : 'Title'}
                                </span>
                                {isLoadingRow && (
                                  <span className="text-[11px] font-mono text-white">
                                    Loading…
                                  </span>
                                )}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="flex items-center justify-between gap-2 mb-2">
                <label htmlFor="lyrics-textarea" className="text-xs font-mono text-white/50">
                  Plain text, LRC, or TTML
                </label>
                {draftPreview && (
                  <span className="text-[11px] font-mono text-white/65">{draftPreview}</span>
                )}
              </div>

              <textarea
                id="lyrics-textarea"
                value={draftText}
                onChange={(e) => setDraftText(e.target.value)}
                rows={11}
                placeholder={
                  '[00:12.40] Synced LRC line\n\nor TTML:\n<tt><body><div><p begin="00:12.40" end="00:16.80">Synced TTML line</p></div></body></tt>'
                }
                className="w-full rounded-2xl bg-black border border-white/20 p-4 text-sm text-white placeholder:text-white/25 leading-relaxed focus:outline-none focus:border-white/60 font-sans"
              />

              <div className="flex items-center justify-between gap-3 mt-4">
                {hasAnyLyrics ? (
                  <button
                    type="button"
                    onClick={() => {
                      onSaveLyrics(track.id, '', undefined, 'manual');
                      setDraftText('');
                      setIsEditing(false);
                    }}
                    className="min-h-[44px] px-5 rounded-full border border-white/20 text-xs text-white/60 hover:text-white hover:border-white/50 transition-colors"
                  >
                    Clear Lyrics
                  </button>
                ) : (
                  <span />
                )}

                <button
                  type="button"
                  onClick={handleSaveManual}
                  className="min-h-[44px] px-6 rounded-full bg-white text-black text-sm font-medium hover:bg-white/90 transition-colors"
                >
                  Save Lyrics
                </button>
              </div>
            </div>
          </div>
        ) : hasSynced && syncedLines ? (
          <>
            <div className="relative flex-1 min-h-0">
              <div
                ref={scrollContainerRef}
                onWheel={handleManualScrollIntent}
                onTouchMove={handleManualScrollIntent}
                className="h-full overflow-y-auto no-scrollbar relative px-5 sm:px-8 [mask-image:linear-gradient(to_bottom,transparent_0%,black_10%,black_86%,transparent_100%)]"
              >
                <div className="max-w-2xl mx-auto py-[26vh]">
                  {lastEndedIndex < 0 &&
                    syncedLines.length > 0 &&
                    (syncedLines[0].startTime ?? syncedLines[0].timeMs / 1000) > 1.2 && (
                      <div className="mb-8 px-3">
                        <div className="w-20 h-[2px] rounded-full bg-white/15 overflow-hidden">
                          <div
                            className="h-full rounded-full bg-white/70"
                            style={{
                              width: `${Math.min(
                                100,
                                Math.max(
                                  4,
                                  (effectiveTimeSec /
                                    Math.max(
                                      0.001,
                                      syncedLines[0].startTime ?? syncedLines[0].timeMs / 1000,
                                    )) *
                                    100,
                                ),
                              )}%`,
                            }}
                          />
                        </div>
                      </div>
                    )}

                  {syncedLines.map((line, idx) => {
                    const isCurrent = activeIndices.has(idx);
                    const isFinishedInGap = !isCurrent && inInterlude && idx === lastEndedIndex;
                    const lineStartSec =
                      typeof line.startTime === 'number' && Number.isFinite(line.startTime)
                        ? line.startTime
                        : line.timeMs / 1000;
                    const isPast = !isCurrent && (effectiveTimeSec >= lineStartSec || isFinishedInGap);
                    const refIdx = scrollTargetIndex >= 0 ? scrollTargetIndex : 0;
                    const distance = Math.abs(idx - refIdx);
                    const isNextUp =
                      !isCurrent &&
                      (scrollTargetIndex >= 0
                        ? idx === scrollTargetIndex + 1
                        : lastEndedIndex >= 0 && idx === lastEndedIndex + 1);
                    const nextLine = syncedLines[idx + 1];
                    const nextLineStartSec = nextLine
                      ? typeof nextLine.startTime === 'number' && Number.isFinite(nextLine.startTime)
                        ? nextLine.startTime
                        : nextLine.timeMs / 1000
                      : undefined;
                    const needsLiveClock = isCurrent || isFinishedInGap;

                    return (
                      <SyncedLyricRow
                        key={`${lineStartSec}-${idx}`}
                        line={line}
                        index={idx}
                        isCurrent={isCurrent}
                        isFinishedInGap={isFinishedInGap}
                        isPast={isPast}
                        isNextUp={isNextUp}
                        distance={distance}
                        wordSyncEnabled={wordSyncEnabled}
                        activeTimeSec={needsLiveClock ? effectiveTimeSec : -1}
                        nextLineStartSec={nextLineStartSec}
                        onSelectLine={handleSelectLine}
                        registerRef={registerLineRef}
                      />
                    );
                  })}
                </div>
              </div>

              {isUserScrolling && (
                <div className="absolute bottom-5 left-0 right-0 flex justify-center pointer-events-none">
                  <button
                    type="button"
                    onClick={handleResumeSync}
                    className="pointer-events-auto liquid-glass min-h-[40px] px-4 rounded-full text-xs font-medium text-white flex items-center gap-1.5 hover:border-white/50 transition-colors"
                  >
                    <ArrowDown size={13} strokeWidth={1.75} />
                    <span>Sync to playback</span>
                  </button>
                </div>
              )}
            </div>

            {/* Manual Sync Offset Control Bar */}
            <div className="shrink-0 px-4 sm:px-6 py-2.5 border-t border-white/[0.10] bg-black flex items-center justify-between gap-3">
              <span className="text-[11px] font-mono uppercase tracking-wider text-white/45 shrink-0">
                Sync Offset
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onChangeLyricsOffset(Math.max(-10000, lyricsOffsetMs - 100))}
                  aria-label="Delay lyrics by 0.1 seconds"
                  className="min-h-[34px] px-3 rounded-full border border-white/20 text-xs font-mono text-white/85 hover:text-white hover:border-white/60 transition-colors"
                >
                  -0.1s
                </button>
                <span className="min-w-[54px] text-center font-mono tabular-nums text-xs text-white">
                  {lyricsOffsetMs === 0
                    ? '0.0s'
                    : `${lyricsOffsetMs > 0 ? '+' : ''}${(lyricsOffsetMs / 1000).toFixed(1)}s`}
                </span>
                <button
                  type="button"
                  onClick={() => onChangeLyricsOffset(Math.min(10000, lyricsOffsetMs + 100))}
                  aria-label="Advance lyrics by 0.1 seconds"
                  className="min-h-[34px] px-3 rounded-full border border-white/20 text-xs font-mono text-white/85 hover:text-white hover:border-white/60 transition-colors"
                >
                  +0.1s
                </button>
                <button
                  type="button"
                  onClick={() => onChangeLyricsOffset(0)}
                  disabled={lyricsOffsetMs === 0}
                  aria-label="Reset sync offset to 0.0s"
                  className={`min-h-[34px] px-2.5 rounded-full border text-[11px] font-mono inline-flex items-center gap-1 transition-colors ${
                    lyricsOffsetMs === 0
                      ? 'border-white/10 text-white/30 cursor-default'
                      : 'border-white/25 text-white/80 hover:text-white hover:border-white/60'
                  }`}
                >
                  <RotateCcw size={11} />
                  <span>0.0s</span>
                </button>
              </div>
            </div>
          </>
        ) : (
          <div className="flex-1 overflow-y-auto no-scrollbar px-5 sm:px-8 [mask-image:linear-gradient(to_bottom,transparent_0%,black_6%,black_90%,transparent_100%)]">
            <div className="pt-8 pb-16 max-w-2xl mx-auto">
              <div className="text-[11px] font-mono text-white/40 pb-3 border-b border-white/[0.10]">
                {track.lyricsSource === 'embedded' ? 'Embedded Lyrics' : 'Lyrics'}
              </div>
              <div className="pt-6 text-xl leading-[1.3] font-bold tracking-tight text-white/90 whitespace-pre-wrap">
                {track.lyricsRaw}
              </div>
            </div>
          </div>
        )}
      </div>
    </motion.div>
  );
}
