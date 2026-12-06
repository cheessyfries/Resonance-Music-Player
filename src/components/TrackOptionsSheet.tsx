import { FileX, Heart, ListPlus, Pause, Play, Trash2, X } from 'lucide-react';
import { motion } from 'motion/react';
import { useEffect, useState } from 'react';
import type { Track } from '../types/audio';
import { formatTime } from '../utils/audioMetadata';
import { Artwork } from './Artwork';

interface TrackOptionsSheetProps {
  track: Track;
  isActive: boolean;
  isPlaying: boolean;
  onPlay: (track: Track) => void;
  onPlayNext: (trackId: string) => void;
  onToggleFavorite: (trackId: string) => void;
  onDelete: (trackId: string) => void;
  onClearLyrics?: (trackId: string) => void;
  onClose: () => void;
}

export function TrackOptionsSheet({
  track,
  isActive,
  isPlaying,
  onPlay,
  onPlayNext,
  onToggleFavorite,
  onDelete,
  onClearLyrics,
  onClose,
}: TrackOptionsSheetProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const formatBadge =
    track.bitrateKbps > 0 ? `${track.format} ${track.bitrateKbps} kbps` : track.format;

  return (
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-label={`Options for ${track.title}`}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18 }}
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xl flex items-end sm:items-center justify-center sm:p-6"
    >
      <motion.div
        initial={{ opacity: 0, y: 28, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 24, scale: 0.98 }}
        transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-md bg-black border-t sm:border border-white/[0.18] rounded-t-3xl sm:rounded-3xl overflow-hidden pb-[calc(env(safe-area-inset-bottom,0px)+1.5rem)] sm:pb-3"
      >
        {/* Sheet Handle (mobile) */}
        <div className="pt-2.5 pb-1 flex justify-center sm:hidden">
          <div className="w-10 h-1.5 rounded-full bg-white/25" />
        </div>

        {/* Track Header */}
        <div className="px-5 py-4 flex items-center justify-between gap-3 border-b border-white/[0.12]">
          <div className="flex items-center gap-3.5 min-w-0">
            <Artwork
              src={track.artworkUrl}
              alt={track.album}
              sizeClass="w-12 h-12"
              roundedClass="rounded-xl"
              iconSize={20}
            />
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold text-white truncate">{track.title}</h2>
              <p className="text-xs text-white/55 truncate mt-0.5">
                {track.artist}
                {track.album ? ` · ${track.album}` : ''}
              </p>
              <p className="text-[11px] font-mono text-white/40 mt-0.5 tabular-nums">
                {formatBadge} · {formatTime(track.duration)}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close options"
            className="min-w-[44px] min-h-[44px] rounded-full border border-white/15 flex items-center justify-center text-white/60 hover:text-white hover:border-white/45 transition-colors shrink-0"
          >
            <X size={16} strokeWidth={1.75} />
          </button>
        </div>

        {/* Options List */}
        <div className="px-3 py-2">
          <button
            type="button"
            onClick={() => {
              onPlay(track);
              onClose();
            }}
            className="w-full min-h-[52px] px-3 rounded-2xl flex items-center gap-3.5 text-left text-[15px] font-medium text-white hover:bg-white/[0.06] active:bg-white/[0.1] transition-colors border-b border-white/[0.08]"
          >
            {isActive && isPlaying ? (
              <Pause size={18} strokeWidth={1.6} className="text-white/75 shrink-0" />
            ) : (
              <Play size={18} strokeWidth={1.6} className="text-white/75 shrink-0" />
            )}
            <span>{isActive && isPlaying ? 'Pause' : isActive ? 'Resume' : 'Play Now'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onPlayNext(track.id);
              onClose();
            }}
            className="w-full min-h-[52px] px-3 rounded-2xl flex items-center gap-3.5 text-left text-[15px] font-medium text-white hover:bg-white/[0.06] active:bg-white/[0.1] transition-colors border-b border-white/[0.08]"
          >
            <ListPlus size={18} strokeWidth={1.6} className="text-white/75 shrink-0" />
            <span>Play Next</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onToggleFavorite(track.id);
              onClose();
            }}
            className="w-full min-h-[52px] px-3 rounded-2xl flex items-center gap-3.5 text-left text-[15px] font-medium text-white hover:bg-white/[0.06] active:bg-white/[0.1] transition-colors border-b border-white/[0.08]"
          >
            <Heart
              size={18}
              strokeWidth={1.6}
              className={`shrink-0 ${track.isFavorite ? 'text-white fill-white' : 'text-white/75'}`}
            />
            <span>{track.isFavorite ? 'Remove from Favorites' : 'Add to Favorites'}</span>
          </button>

          {Boolean(track.lyricsRaw) && (
            <button
              type="button"
              onClick={() => {
                onClearLyrics?.(track.id);
                onClose();
              }}
              className="w-full min-h-[52px] px-3 rounded-2xl flex items-center gap-3.5 text-left text-[15px] font-medium text-white hover:bg-white/[0.06] active:bg-white/[0.1] transition-colors border-b border-white/[0.08]"
            >
              <FileX size={18} strokeWidth={1.6} className="text-white/75 shrink-0" />
              <span>Clear Saved Lyrics</span>
            </button>
          )}

          {!confirmDelete ? (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="w-full min-h-[52px] px-3 rounded-2xl flex items-center gap-3.5 text-left text-[15px] font-medium text-white/75 hover:text-white hover:bg-white/[0.06] active:bg-white/[0.1] transition-colors"
            >
              <Trash2 size={18} strokeWidth={1.6} className="text-white/60 shrink-0" />
              <span>Delete from Device</span>
            </button>
          ) : (
            <div className="px-3 py-3 mt-1 rounded-2xl border border-white/20 flex items-center justify-between gap-3">
              <span className="text-xs text-white/75 leading-snug">
                Delete this song permanently from device?
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="min-h-[38px] px-3.5 rounded-full border border-white/20 text-xs text-white/70 hover:text-white transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onDelete(track.id);
                    onClose();
                  }}
                  className="min-h-[38px] px-4 rounded-full bg-white text-black text-xs font-semibold hover:bg-white/90 transition-colors"
                >
                  Delete
                </button>
              </div>
            </div>
          )}
        </div>
      </motion.div>
    </motion.div>
  );
}
