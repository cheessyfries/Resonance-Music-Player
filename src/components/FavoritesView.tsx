import { Heart, Play, Shuffle } from 'lucide-react';
import type { Track } from '../types/audio';
import { TrackRow } from './TrackRow';

interface FavoritesViewProps {
  tracks: Track[];
  currentTrackId?: string;
  isPlaying: boolean;
  onPlayTrack: (track: Track, queueIds?: string[]) => void;
  onToggleFavorite: (trackId: string) => void;
  onOpenTrackOptions: (track: Track, queueIds?: string[]) => void;
}

export function FavoritesView({
  tracks,
  currentTrackId,
  isPlaying,
  onPlayTrack,
  onToggleFavorite,
  onOpenTrackOptions,
}: FavoritesViewProps) {
  const favorites = tracks.filter((t) => t.isFavorite);
  const favQueue = favorites.map((t) => t.id);

  return (
    <div className="w-full max-w-5xl mx-auto px-4 sm:px-8 pb-safe-page">
      <header className="pt-[max(1.5rem,calc(env(safe-area-inset-top,0px)+0.5rem))] flex items-center justify-between gap-4 pb-4 border-b border-white/[0.12]">
        <div className="flex items-baseline gap-3">
          <h1 className="text-2xl font-semibold tracking-tight text-white">Favorites</h1>
          <span className="font-mono tabular-nums text-xs text-white/45">
            {favorites.length}
          </span>
        </div>

        {favorites.length > 0 && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onPlayTrack(favorites[0], favQueue)}
              className="min-h-[44px] px-4 rounded-full bg-white text-black text-xs sm:text-sm font-medium flex items-center gap-1.5 hover:bg-white/90 transition-colors whitespace-nowrap"
            >
              <Play size={14} className="fill-black" />
              <span>Play</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const shuffled = [...favQueue].sort(() => Math.random() - 0.5);
                const first = favorites.find((t) => t.id === shuffled[0]) ?? favorites[0];
                onPlayTrack(first, shuffled);
              }}
              className="min-h-[44px] px-4 rounded-full border border-white/25 text-white text-xs sm:text-sm font-medium flex items-center gap-1.5 hover:border-white/70 transition-colors whitespace-nowrap"
            >
              <Shuffle size={14} strokeWidth={1.6} />
              <span>Shuffle</span>
            </button>
          </div>
        )}
      </header>

      {favorites.length === 0 ? (
        <div className="py-24 flex flex-col items-center text-center">
          <div className="w-16 h-16 rounded-2xl border border-white/[0.14] flex items-center justify-center mb-5">
            <Heart size={22} strokeWidth={1.4} className="text-white/35" />
          </div>
          <h2 className="text-lg font-medium text-white">No favorites yet</h2>
          <p className="text-sm text-white/45 max-w-xs mt-2 leading-relaxed">
            Tap the heart on any song in your Library or Now Playing to keep it here.
          </p>
        </div>
      ) : (
        <div className="mt-1">
          {favorites.map((track) => (
            <TrackRow
              key={track.id}
              track={track}
              isActive={track.id === currentTrackId}
              isPlaying={isPlaying}
              onPlay={(t) => onPlayTrack(t, favQueue)}
              onToggleFavorite={onToggleFavorite}
              onOpenOptions={(t) => onOpenTrackOptions(t, favQueue)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
