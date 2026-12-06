import { Heart, MoreHorizontal, Pause, Play } from 'lucide-react';
import { useRef, useState } from 'react';
import type { Track } from '../types/audio';
import { formatTime } from '../utils/audioMetadata';
import { Artwork } from './Artwork';

interface TrackRowProps {
  track: Track;
  isActive: boolean;
  isPlaying: boolean;
  onPlay: (track: Track) => void;
  onToggleFavorite: (trackId: string) => void;
  onOpenOptions: (track: Track) => void;
  showAlbum?: boolean;
}

const LONG_PRESS_MS = 420;
const MOVE_CANCEL_PX = 10;

export function TrackRow({
  track,
  isActive,
  isPlaying,
  onPlay,
  onToggleFavorite,
  onOpenOptions,
  showAlbum = true,
}: TrackRowProps) {
  const [isHolding, setIsHolding] = useState(false);
  const timerRef = useRef<number | null>(null);
  const startPosRef = useRef<{ x: number; y: number } | null>(null);
  const longPressTriggeredRef = useRef(false);

  const clearHoldTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setIsHolding(false);
  };

  const triggerOptions = () => {
    longPressTriggeredRef.current = true;
    clearHoldTimer();
    try {
      navigator.vibrate?.(15);
    } catch {
      // Ignore unsupported vibrate
    }
    onOpenOptions(track);
  };

  return (
    <div
      onPointerDown={(e) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        // Ignore long press if user pressed the Favorite or Options action buttons
        if ((e.target as HTMLElement).closest('[data-row-action="true"]')) return;

        longPressTriggeredRef.current = false;
        startPosRef.current = { x: e.clientX, y: e.clientY };
        setIsHolding(true);
        if (timerRef.current !== null) window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(() => {
          triggerOptions();
        }, LONG_PRESS_MS);
      }}
      onPointerMove={(e) => {
        if (!startPosRef.current || timerRef.current === null) return;
        const dx = Math.abs(e.clientX - startPosRef.current.x);
        const dy = Math.abs(e.clientY - startPosRef.current.y);
        if (dx > MOVE_CANCEL_PX || dy > MOVE_CANCEL_PX) {
          clearHoldTimer();
        }
      }}
      onPointerUp={() => {
        clearHoldTimer();
      }}
      onPointerCancel={() => {
        clearHoldTimer();
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        triggerOptions();
      }}
      className={`group flex items-center gap-2 py-2.5 px-2 -mx-2 rounded-2xl border-b border-white/[0.10] select-none [-webkit-touch-callout:none] transition-transform duration-150 ${
        isHolding
          ? 'scale-[0.985] bg-white/[0.07]'
          : isActive
            ? 'bg-white/[0.04]'
            : 'hover:bg-white/[0.025]'
      }`}
    >
      <button
        type="button"
        onClick={() => {
          if (longPressTriggeredRef.current) {
            longPressTriggeredRef.current = false;
            return;
          }
          onPlay(track);
        }}
        className="flex items-center gap-3.5 flex-1 min-w-0 text-left min-h-[44px] rounded-xl focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/60"
      >
        <div className="relative shrink-0">
          <Artwork
            src={track.artworkUrl}
            alt={`${track.album} artwork`}
            sizeClass="w-11 h-11"
            roundedClass="rounded-xl"
            iconSize={18}
          />
          {isActive && (
            <div className="absolute inset-0 rounded-xl bg-black/60 flex items-center justify-center">
              {isPlaying ? (
                <Pause size={15} className="text-white fill-white" />
              ) : (
                <Play size={15} className="text-white fill-white ml-0.5" />
              )}
            </div>
          )}
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span
              className={`text-[15px] truncate tracking-[0.005em] ${
                isActive ? 'font-semibold text-white' : 'font-medium text-white/95'
              }`}
            >
              {track.title}
            </span>
          </div>
          <div className="flex items-center gap-1.5 text-[12px] text-white/50 truncate mt-0.5">
            <span className="truncate">{track.artist}</span>
            {showAlbum && track.album && (
              <>
                <span aria-hidden="true">·</span>
                <span className="truncate">{track.album}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span className="font-mono text-[11px] uppercase shrink-0">
              {track.format}
            </span>
          </div>
        </div>

        <span className="font-mono tabular-nums text-[12px] text-white/45 shrink-0 pr-1">
          {formatTime(track.duration)}
        </span>
      </button>

      <div className="flex items-center shrink-0" data-row-action="true">
        <button
          type="button"
          onClick={() => onToggleFavorite(track.id)}
          aria-label={track.isFavorite ? 'Remove from favorites' : 'Add to favorites'}
          className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center text-white/50 hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/60"
        >
          <Heart
            size={17}
            strokeWidth={1.6}
            className={track.isFavorite ? 'text-white fill-white' : 'text-white/40'}
          />
        </button>

        <button
          type="button"
          onClick={() => onOpenOptions(track)}
          aria-label={`Options for ${track.title}`}
          className="min-w-[40px] min-h-[44px] rounded-full flex items-center justify-center text-white/35 hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/60"
        >
          <MoreHorizontal size={16} strokeWidth={1.6} />
        </button>
      </div>
    </div>
  );
}
