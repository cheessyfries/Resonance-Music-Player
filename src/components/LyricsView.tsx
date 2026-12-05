import { ArrowDown, ChevronDown, FileText, Pause, Pencil, Play, Upload, X } from 'lucide-react';
import { motion } from 'motion/react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { LyricLine, Track } from '../types/audio';
import { detectAndParseLyrics, formatTime } from '../utils/audioMetadata';
import { Artwork } from './Artwork';

interface LyricsViewProps {
  track: Track | null;
  isPlaying: boolean;
  currentTime: number;
  lyricsOffsetMs: number;
  wordSyncEnabled: boolean;
  getPlaybackSnapshot: () => { time: number; seeking: boolean };
  onTogglePlay: () => void;
  onSeek: (seconds: number) => void;
  onSaveLyrics: (
    trackId: string,
    lyricsRaw: string,
    syncedLyrics: LyricLine[] | undefined,
    source: 'lrc' | 'ttml' | 'manual',
  ) => void;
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
  activeNowMs: number; // only passed to active row; -1 for all other rows to avoid re-renders
  nextLineTime?: number;
  onSelectLine: (index: number, timeMs: number) => void;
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
  activeNowMs,
  nextLineTime,
  onSelectLine,
  registerRef,
}: SyncedLyricRowProps) {
  const hasWordTiming =
    isCurrent && wordSyncEnabled && activeNowMs >= 0 && Boolean(line.words && line.words.length > 0);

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
        onClick={() => onSelectLine(index, line.timeMs)}
        className={`block w-full text-left px-3 py-2 -mx-3 rounded-2xl transition-opacity duration-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/50 ${opacityClass} ${
          line.isBackground
            ? 'text-[17px] sm:text-[19px] leading-[1.38] font-normal italic pl-6'
            : 'text-[20px] sm:text-[23px] leading-[1.35] font-semibold tracking-[-0.015em] text-white'
        }`}
      >
        {hasWordTiming && line.words ? (
          <span>
            {line.words.map((word, wIdx) => {
              const nextWordStart = line.words![wIdx + 1]?.timeMs;
              const wordStart = word.timeMs;
              const wordEnd =
                word.endMs ??
                nextWordStart ??
                line.endMs ??
                nextLineTime ??
                wordStart + 450;
              const spanDur = Math.max(80, wordEnd - wordStart);
              const progress = Math.min(1, Math.max(0, (activeNowMs - wordStart) / spanDur));
              const sweepPct = Math.round(progress * 1000) / 10;

              if (progress >= 1) {
                return (
                  <span key={`${word.timeMs}-${wIdx}`} className="text-white">
                    {word.text}
                  </span>
                );
              }

              if (progress <= 0) {
                return (
                  <span key={`${word.timeMs}-${wIdx}`} className="text-white/38">
                    {word.text}
                  </span>
                );
              }

              return (
                <span
                  key={`${word.timeMs}-${wIdx}`}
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
        activeNowMs >= 0 &&
        line.endMs !== undefined &&
        nextLineTime !== undefined && (
          <div className="mt-4 mb-2 px-3">
            <div className="w-20 h-[2px] rounded-full bg-white/15 overflow-hidden">
              <div
                className="h-full rounded-full bg-white/70"
                style={{
                  width: `${Math.min(
                    100,
                    Math.max(
                      4,
                      ((activeNowMs - line.endMs) / Math.max(1, nextLineTime - line.endMs)) * 100,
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
  getPlaybackSnapshot,
  onTogglePlay,
  onSeek,
  onSaveLyrics,
  onClose,
}: LyricsViewProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [draftText, setDraftText] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [liveMs, setLiveMs] = useState(() => currentTime * 1000);
  const [isUserScrolling, setIsUserScrolling] = useState(false);

  const lyricFileInputRef = useRef<HTMLInputElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const lineRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const userScrolledRef = useRef(false);
  const scrollTimerRef = useRef<number | null>(null);
  const seekHoldRef = useRef<{
    targetMs: number;
    clickedAt: number;
    minUntil: number;
    maxUntil: number;
  } | null>(null);

  useEffect(() => {
    setIsEditing(false);
    setDraftText(track?.lyricsRaw ?? '');
    setImportError(null);
    userScrolledRef.current = false;
    setIsUserScrolling(false);
    seekHoldRef.current = null;
  }, [track?.id, track?.lyricsRaw]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const syncedLines = track?.syncedLyrics;
  const hasSynced = Boolean(syncedLines && syncedLines.length > 0);

  // Sync liveMs when paused or when external currentTime updates (unless seek-holding)
  useEffect(() => {
    const hold = seekHoldRef.current;
    if (hold) {
      const nowPerf = performance.now();
      const snap = getPlaybackSnapshot();
      const actualMs = snap.time * 1000;
      if (
        !snap.seeking &&
        nowPerf >= hold.minUntil &&
        Math.abs(actualMs - hold.targetMs) < 550
      ) {
        seekHoldRef.current = null;
        setLiveMs(actualMs);
      } else if (nowPerf >= hold.maxUntil) {
        seekHoldRef.current = null;
        setLiveMs(actualMs);
      }
      return;
    }

    if (!isPlaying) {
      setLiveMs(currentTime * 1000);
    }
  }, [currentTime, isPlaying, getPlaybackSnapshot]);

  // 60fps animation frame clock while playing synced lyrics (respecting seekHoldRef!)
  useEffect(() => {
    if (!isPlaying || !hasSynced || isEditing) return;
    let rafId = 0;

    const tick = () => {
      const nowPerf = performance.now();
      const snap = getPlaybackSnapshot();
      const actualMs = snap.time * 1000;
      const hold = seekHoldRef.current;

      if (hold) {
        const landed =
          !snap.seeking &&
          nowPerf >= hold.minUntil &&
          Math.abs(actualMs - hold.targetMs) < 550;

        if (landed || nowPerf >= hold.maxUntil) {
          seekHoldRef.current = null;
          setLiveMs(actualMs);
        } else {
          // Hold smoothly from targetMs while browser finishes audio seek
          setLiveMs(hold.targetMs + (nowPerf - hold.clickedAt));
        }
      } else {
        setLiveMs(actualMs);
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, hasSynced, isEditing, getPlaybackSnapshot]);

  const nowMs = liveMs + lyricsOffsetMs + 80;

  const { activeLineIndex, inInterlude } = useMemo(() => {
    if (!syncedLines || syncedLines.length === 0) {
      return { activeLineIndex: -1, inInterlude: false };
    }

    let active = -1;
    for (let i = 0; i < syncedLines.length; i++) {
      if (syncedLines[i].timeMs <= nowMs) {
        active = i;
      } else {
        break;
      }
    }

    if (active >= 0) {
      const cur = syncedLines[active];
      const next = syncedLines[active + 1];
      if (
        cur.endMs !== undefined &&
        nowMs > cur.endMs + 350 &&
        (!next || next.timeMs - cur.endMs > 1200)
      ) {
        return { activeLineIndex: active, inInterlude: true };
      }
    }

    return { activeLineIndex: active, inInterlude: false };
  }, [syncedLines, nowMs]);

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
    if (!hasSynced || isEditing || activeLineIndex < 0) return;
    if (userScrolledRef.current) return;
    scrollLineToSweetSpot(activeLineIndex, 'smooth');
  }, [activeLineIndex, hasSynced, isEditing, scrollLineToSweetSpot]);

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
    if (activeLineIndex >= 0) {
      scrollLineToSweetSpot(activeLineIndex, 'smooth');
    } else if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleSelectLine = useCallback(
    (index: number, timeMs: number) => {
      if (scrollTimerRef.current) window.clearTimeout(scrollTimerRef.current);
      userScrolledRef.current = false;
      setIsUserScrolling(false);

      // Optimistic lock so line highlights instantaneously without bouncing during async audio seek
      const targetMs = Math.max(0, timeMs - lyricsOffsetMs);
      const nowPerf = performance.now();
      seekHoldRef.current = {
        targetMs,
        clickedAt: nowPerf,
        minUntil: nowPerf + 280,
        maxUntil: nowPerf + 950,
      };
      setLiveMs(targetMs);
      scrollLineToSweetSpot(index, 'smooth');
      onSeek(targetMs / 1000);
    },
    [lyricsOffsetMs, onSeek, scrollLineToSweetSpot],
  );

  const registerLineRef = useCallback((index: number, el: HTMLButtonElement | null) => {
    lineRefs.current[index] = el;
  }, []);

  const draftPreview = useMemo(() => {
    const trimmed = draftText.trim();
    if (!trimmed) return null;
    const parsed = detectAndParseLyrics(trimmed);
    if (parsed.format === 'ttml' && parsed.syncedLyrics) {
      return `TTML detected · ${parsed.syncedLyrics.length} synced lines`;
    }
    if (parsed.format === 'lrc' && parsed.syncedLyrics) {
      return `LRC detected · ${parsed.syncedLyrics.length} synced lines`;
    }
    const lineCount = (parsed.lyricsRaw ?? trimmed).split(/\r?\n/).filter(Boolean).length;
    return `Plain text · ${lineCount} ${lineCount === 1 ? 'line' : 'lines'}`;
  }, [draftText]);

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

      const parsed = detectAndParseLyrics(text);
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
    const parsed = detectAndParseLyrics(trimmed);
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
      initial={{ opacity: 0, y: 24 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 24 }}
      transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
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
      className="fixed inset-0 z-50 bg-black/85 backdrop-blur-2xl flex items-end sm:items-center justify-center sm:p-6"
    >
      <div className="w-full h-[94dvh] sm:h-[88dvh] sm:max-w-3xl bg-black border-t sm:border border-white/[0.16] rounded-t-3xl sm:rounded-3xl flex flex-col overflow-hidden">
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
                      {formatTime(liveMs / 1000)}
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

        {/* Body */}
        {isEditing || !hasAnyLyrics ? (
          <div className="flex-1 overflow-y-auto no-scrollbar px-4 sm:px-8 pt-6 pb-10">
            <div className="max-w-2xl mx-auto">
              {!hasAnyLyrics && !isEditing && (
                <div className="mb-6 pb-6 border-b border-white/[0.12]">
                  <div className="flex items-center gap-2.5 text-white">
                    <FileText size={18} strokeWidth={1.5} className="text-white/60" />
                    <h3 className="text-base font-medium">Input lyrics</h3>
                  </div>
                  <p className="text-sm text-white/50 mt-2 leading-relaxed">
                    Paste plain text, <span className="font-mono text-white/75">.lrc</span> timestamps, or{' '}
                    <span className="font-mono text-white/75">TTML</span> XML below, or import a file from your device.
                  </p>
                  <div className="mt-4">
                    <button
                      type="button"
                      onClick={() => lyricFileInputRef.current?.click()}
                      className="min-h-[44px] px-4 rounded-full border border-white/25 text-xs font-medium text-white hover:border-white/70 transition-colors inline-flex items-center gap-2"
                    >
                      <Upload size={14} />
                      <span>Choose .lrc or .ttml File</span>
                    </button>
                  </div>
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
          <div className="relative flex-1 min-h-0">
            <div
              ref={scrollContainerRef}
              onWheel={handleManualScrollIntent}
              onTouchMove={handleManualScrollIntent}
              className="h-full overflow-y-auto no-scrollbar relative px-5 sm:px-8 [mask-image:linear-gradient(to_bottom,transparent_0%,black_10%,black_86%,transparent_100%)]"
            >
              <div className="max-w-2xl mx-auto py-[26vh]">
                {activeLineIndex < 0 &&
                  syncedLines.length > 0 &&
                  syncedLines[0].timeMs > 1200 && (
                    <div className="mb-8 px-3">
                      <div className="w-20 h-[2px] rounded-full bg-white/15 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-white/70"
                          style={{
                            width: `${Math.min(100, Math.max(4, (nowMs / syncedLines[0].timeMs) * 100))}%`,
                          }}
                        />
                      </div>
                    </div>
                  )}

                {syncedLines.map((line, idx) => {
                  const isCurrent = idx === activeLineIndex && !inInterlude;
                  const isFinishedInGap = idx === activeLineIndex && inInterlude;
                  const isPast =
                    activeLineIndex >= 0 && (idx < activeLineIndex || isFinishedInGap);
                  const distance =
                    activeLineIndex >= 0 ? Math.abs(idx - activeLineIndex) : idx;
                  const isNextUp = activeLineIndex >= 0 && idx === activeLineIndex + 1;
                  const nextLineTime = syncedLines[idx + 1]?.timeMs;
                  const needsLiveClock = isCurrent || isFinishedInGap;

                  return (
                    <SyncedLyricRow
                      key={`${line.timeMs}-${idx}`}
                      line={line}
                      index={idx}
                      isCurrent={isCurrent}
                      isFinishedInGap={isFinishedInGap}
                      isPast={isPast}
                      isNextUp={isNextUp}
                      distance={distance}
                      wordSyncEnabled={wordSyncEnabled}
                      activeNowMs={needsLiveClock ? nowMs : -1}
                      nextLineTime={nextLineTime}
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
        ) : (
          <div className="flex-1 overflow-y-auto no-scrollbar px-5 sm:px-8 [mask-image:linear-gradient(to_bottom,transparent_0%,black_6%,black_90%,transparent_100%)]">
            <div className="pt-8 pb-16 max-w-2xl mx-auto">
              <div className="text-[11px] font-mono text-white/40 pb-3 border-b border-white/[0.10]">
                {track.lyricsSource === 'embedded' ? 'Embedded Lyrics' : 'Lyrics'}
              </div>
              <div className="pt-6 text-lg leading-relaxed text-white/85 whitespace-pre-wrap">
                {track.lyricsRaw}
              </div>
            </div>
          </div>
        )}
      </div>
    </motion.div>
  );
}
