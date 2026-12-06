import { ArrowLeft, FolderPlus, Play, Plus, Search, Shuffle, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { AlbumGroup, Track } from '../types/audio';
import { Artwork } from './Artwork';
import { CdRack } from './CdRack';
import { TrackRow } from './TrackRow';

export interface AlbumOrigin {
  key: string;
  name: string;
}

interface LibraryViewProps {
  tracks: Track[];
  currentTrackId?: string;
  isPlaying: boolean;
  isImporting: boolean;
  importStatus: string | null;
  selectedAlbumKey: string | null;
  onSelectAlbumKey: (key: string | null) => void;
  onPlayTrack: (track: Track, queueIds?: string[], originAlbum?: AlbumOrigin | null) => void;
  onToggleFavorite: (trackId: string) => void;
  onOpenTrackOptions: (
    track: Track,
    queueIds?: string[],
    originAlbum?: AlbumOrigin | null,
  ) => void;
  onImportFilesClick: () => void;
  onImportFolderClick: () => void;
}

function stripFeaturedArtists(artist: string): string {
  let cleaned = artist.trim();
  // Remove parenthetical or bracketed feature credits: (feat. X), [ft. X], (featuring X), (with X)
  cleaned = cleaned.replace(/\s*[\(\[]\s*(?:feat\.?|ft\.?|featuring|with)\b[^\)\]]*[\)\]]/gi, '');
  // Remove trailing feature clauses: " feat. X", " ft. X", " featuring X", " with X"
  cleaned = cleaned.replace(/\s+(?:feat\.?|ft\.?|featuring|with)\b.*$/i, '');
  cleaned = cleaned.replace(/[\s,;\/&+\-\u00B7\u2022]+$/g, '').trim();
  return cleaned || artist.trim();
}

function extractArtistTokens(artist: string): string[] {
  const base = stripFeaturedArtists(artist);
  const parts = base
    .split(/\s*(?:,|;|\/|&|\band\b|\bx\b|\u00D7|\+|\u00B7|\u2022)\s*/i)
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  const tokens = new Set<string>([base.toLowerCase()]);
  for (const part of parts) {
    if (part.length > 0) tokens.add(part);
  }
  return Array.from(tokens);
}

function normalizeAlbumKey(albumName: string): string {
  return albumName.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function LibraryView({
  tracks,
  currentTrackId,
  isPlaying,
  isImporting,
  importStatus,
  selectedAlbumKey,
  onSelectAlbumKey,
  onPlayTrack,
  onToggleFavorite,
  onOpenTrackOptions,
  onImportFilesClick,
  onImportFolderClick,
}: LibraryViewProps) {
  const [query, setQuery] = useState('');
  const [activeRackKey, setActiveRackKey] = useState<string | null>(null);

  const normalizedQuery = query.trim().toLowerCase();

  const albums = useMemo<AlbumGroup[]>(() => {
    interface AlbumBucket {
      key: string;
      name: string;
      explicitAlbumArtist?: string;
      artistCandidates: string[];
      artistTokens: Set<string>;
      artworkUrl?: string;
      tracks: Track[];
    }

    const bucketsByAlbumName = new Map<string, AlbumBucket[]>();

    for (const track of tracks) {
      const albumName = (track.album || 'Single / Unknown Album').trim() || 'Single / Unknown Album';
      const albumNorm = normalizeAlbumKey(albumName);
      const isUnknownAlbum = albumNorm === 'single / unknown album';

      const explicitAlbumArtist = track.albumArtist?.trim() || undefined;
      const baseArtist = stripFeaturedArtists(
        explicitAlbumArtist || track.artist || 'Unknown Artist',
      );
      const trackTokens = new Set<string>(
        extractArtistTokens(explicitAlbumArtist || track.artist || 'Unknown Artist'),
      );
      if (explicitAlbumArtist) {
        for (const tok of extractArtistTokens(explicitAlbumArtist)) {
          trackTokens.add(tok);
        }
      }

      const candidates = bucketsByAlbumName.get(albumNorm) ?? [];
      let matchedBucket: AlbumBucket | undefined;

      if (isUnknownAlbum) {
        const baseLower = baseArtist.toLowerCase();
        matchedBucket = candidates.find(
          (b) =>
            (b.explicitAlbumArtist || stripFeaturedArtists(b.artistCandidates[0] || '')).toLowerCase() ===
            baseLower,
        );
      } else {
        for (const bucket of candidates) {
          if (
            explicitAlbumArtist &&
            bucket.explicitAlbumArtist &&
            explicitAlbumArtist.toLowerCase() === bucket.explicitAlbumArtist.toLowerCase()
          ) {
            matchedBucket = bucket;
            break;
          }

          let hasTokenOverlap = false;
          for (const tok of trackTokens) {
            if (bucket.artistTokens.has(tok)) {
              hasTokenOverlap = true;
              break;
            }
          }
          if (hasTokenOverlap) {
            matchedBucket = bucket;
            break;
          }
        }
      }

      if (matchedBucket) {
        matchedBucket.tracks.push(track);
        if (!matchedBucket.explicitAlbumArtist && explicitAlbumArtist) {
          matchedBucket.explicitAlbumArtist = explicitAlbumArtist;
        }
        matchedBucket.artistCandidates.push(baseArtist);
        for (const tok of trackTokens) {
          matchedBucket.artistTokens.add(tok);
        }
        if (!matchedBucket.artworkUrl && track.artworkUrl) {
          matchedBucket.artworkUrl = track.artworkUrl;
        }
      } else {
        const key = `${albumNorm}::${baseArtist.toLowerCase()}::${candidates.length}`;
        candidates.push({
          key,
          name: albumName,
          explicitAlbumArtist,
          artistCandidates: [baseArtist],
          artistTokens: trackTokens,
          artworkUrl: track.artworkUrl,
          tracks: [track],
        });
        bucketsByAlbumName.set(albumNorm, candidates);
      }
    }

    const list: AlbumGroup[] = [];
    for (const buckets of bucketsByAlbumName.values()) {
      for (const bucket of buckets) {
        let displayArtist = bucket.explicitAlbumArtist;
        if (!displayArtist) {
          // Prefer the most common or shortest primary artist (e.g. "Artist" over "Artist, Guest")
          const counts = new Map<string, { raw: string; count: number }>();
          for (const cand of bucket.artistCandidates) {
            const lower = cand.toLowerCase();
            const cur = counts.get(lower);
            if (cur) cur.count += 1;
            else counts.set(lower, { raw: cand, count: 1 });
          }
          const sorted = Array.from(counts.values()).sort((a, b) => {
            if (a.raw.length !== b.raw.length) return a.raw.length - b.raw.length;
            return b.count - a.count;
          });
          displayArtist = sorted[0]?.raw || 'Unknown Artist';
        }

        const sortedTracks = [...bucket.tracks].sort((a, b) => {
          if (a.trackNumber && b.trackNumber) return a.trackNumber - b.trackNumber;
          if (a.trackNumber) return -1;
          if (b.trackNumber) return 1;
          return a.title.localeCompare(b.title);
        });

        list.push({
          key: bucket.key,
          name: bucket.name,
          artist: displayArtist,
          artworkUrl: bucket.artworkUrl,
          tracks: sortedTracks,
        });
      }
    }

    list.sort((a, b) => a.name.localeCompare(b.name));
    return list;
  }, [tracks]);

  const filteredAlbums = useMemo(() => {
    if (!normalizedQuery) return albums;
    return albums.filter(
      (a) =>
        a.name.toLowerCase().includes(normalizedQuery) ||
        a.artist.toLowerCase().includes(normalizedQuery),
    );
  }, [albums, normalizedQuery]);

  const filteredTracks = useMemo(() => {
    if (!normalizedQuery) return tracks;
    return tracks.filter(
      (t) =>
        t.title.toLowerCase().includes(normalizedQuery) ||
        t.artist.toLowerCase().includes(normalizedQuery) ||
        t.album.toLowerCase().includes(normalizedQuery) ||
        t.format.toLowerCase().includes(normalizedQuery),
    );
  }, [tracks, normalizedQuery]);

  const recentlyPlayed = useMemo(() => {
    return filteredTracks
      .filter((t) => typeof t.lastPlayedAt === 'number' && t.lastPlayedAt > 0)
      .sort((a, b) => (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0))
      .slice(0, 8);
  }, [filteredTracks]);

  const allTracksSorted = useMemo(() => {
    return [...filteredTracks].sort((a, b) => b.addedAt - a.addedAt);
  }, [filteredTracks]);

  const selectedAlbum = selectedAlbumKey
    ? albums.find((a) => a.key === selectedAlbumKey) ?? null
    : null;

  if (selectedAlbum) {
    const albumQueue = selectedAlbum.tracks.map((t) => t.id);
    const originAlbum: AlbumOrigin = { key: selectedAlbum.key, name: selectedAlbum.name };
    return (
      <div className="w-full max-w-5xl mx-auto px-4 sm:px-8 pb-safe-page">
        <div className="pt-[max(1.5rem,calc(env(safe-area-inset-top,0px)+0.5rem))] flex items-center justify-between border-b border-white/[0.12] pb-3 mb-6">
          <button
            type="button"
            onClick={() => onSelectAlbumKey(null)}
            className="min-h-[44px] pr-4 rounded-full flex items-center gap-2 text-sm text-white/75 hover:text-white transition-colors whitespace-nowrap"
          >
            <ArrowLeft size={18} strokeWidth={1.6} />
            <span>Library</span>
          </button>
          <span className="font-mono tabular-nums text-xs text-white/45">
            {selectedAlbum.tracks.length} {selectedAlbum.tracks.length === 1 ? 'track' : 'tracks'}
          </span>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-end gap-6 pb-6 border-b border-white/[0.12]">
          <Artwork
            src={selectedAlbum.artworkUrl}
            alt={selectedAlbum.name}
            sizeClass="w-36 h-36 sm:w-44 sm:h-44"
            roundedClass="rounded-2xl"
            iconSize={36}
          />
          <div className="flex-1 min-w-0">
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-white">
              {selectedAlbum.name}
            </h1>
            <p className="text-sm text-white/55 mt-1">{selectedAlbum.artist}</p>

            <div className="flex items-center gap-3 mt-5">
              <button
                type="button"
                onClick={() => onPlayTrack(selectedAlbum.tracks[0], albumQueue, originAlbum)}
                className="min-h-[44px] px-5 rounded-full bg-white text-black text-sm font-medium flex items-center gap-2 hover:bg-white/90 transition-colors whitespace-nowrap"
              >
                <Play size={15} className="fill-black" />
                <span>Play</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const shuffled = [...albumQueue].sort(() => Math.random() - 0.5);
                  const first =
                    selectedAlbum.tracks.find((t) => t.id === shuffled[0]) ??
                    selectedAlbum.tracks[0];
                  onPlayTrack(first, shuffled, originAlbum);
                }}
                className="min-h-[44px] px-5 rounded-full border border-white/25 text-white text-sm font-medium flex items-center gap-2 hover:border-white/60 transition-colors whitespace-nowrap"
              >
                <Shuffle size={15} strokeWidth={1.6} />
                <span>Shuffle</span>
              </button>
            </div>
          </div>
        </div>

        <div className="mt-2">
          {selectedAlbum.tracks.map((track) => (
            <TrackRow
              key={track.id}
              track={track}
              isActive={track.id === currentTrackId}
              isPlaying={isPlaying}
              onPlay={(t) => onPlayTrack(t, albumQueue, originAlbum)}
              onToggleFavorite={onToggleFavorite}
              onOpenOptions={(t) => onOpenTrackOptions(t, albumQueue, originAlbum)}
              showAlbum={false}
            />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="w-full max-w-5xl mx-auto px-4 sm:px-8 pb-safe-page">
      {/* Minimal Header */}
      <header className="pt-[max(1.5rem,calc(env(safe-area-inset-top,0px)+0.5rem))] flex items-center justify-between gap-4 pb-4 border-b border-white/[0.12]">
        <h1 className="text-2xl font-semibold tracking-tight text-white whitespace-nowrap shrink-0">
          Library
        </h1>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onImportFilesClick}
            disabled={isImporting}
            className="min-h-[44px] px-4 rounded-full border border-white/25 text-xs sm:text-sm font-medium text-white hover:border-white/70 transition-colors flex items-center gap-1.5 whitespace-nowrap disabled:opacity-40"
          >
            <Plus size={15} strokeWidth={1.75} />
            <span>Files</span>
          </button>
          <button
            type="button"
            onClick={onImportFolderClick}
            disabled={isImporting}
            className="min-h-[44px] px-4 rounded-full border border-white/25 text-xs sm:text-sm font-medium text-white hover:border-white/70 transition-colors flex items-center gap-1.5 whitespace-nowrap disabled:opacity-40"
          >
            <FolderPlus size={15} strokeWidth={1.6} />
            <span>Folder</span>
          </button>
        </div>
      </header>

      {/* Search Bar */}
      {tracks.length > 0 && (
        <div className="mt-4 relative flex items-center rounded-full border border-white/[0.14] px-4">
          <Search size={16} strokeWidth={1.5} className="text-white/40 shrink-0 mr-3" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search songs, artists, albums, formats"
            aria-label="Search library"
            className="w-full min-h-[44px] bg-transparent text-sm text-white placeholder:text-white/35 focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Clear search"
              className="min-w-[44px] min-h-[44px] -mr-2 rounded-full flex items-center justify-center text-white/50 hover:text-white"
            >
              <X size={16} />
            </button>
          )}
        </div>
      )}

      {importStatus && (
        <div className="py-3 border-b border-white/[0.12] text-xs font-mono text-white/70">
          {importStatus}
        </div>
      )}

      {/* Empty Device State */}
      {tracks.length === 0 ? (
        <div className="py-20 sm:py-28 flex flex-col items-center text-center">
          <Artwork
            alt="Empty library"
            sizeClass="w-20 h-20 mb-6"
            roundedClass="rounded-3xl"
            iconSize={30}
          />
          <h2 className="text-xl font-medium text-white">No music on device</h2>
          <p className="text-sm text-white/50 max-w-sm mt-2 leading-relaxed">
            Import MP3, M4A, FLAC, WAV, AIFF, OGG, or OPUS files or entire folders. Audio,
            artwork, and embedded lyrics stay offline on your device.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3 mt-8">
            <button
              type="button"
              onClick={onImportFilesClick}
              disabled={isImporting}
              className="min-h-[44px] px-6 rounded-full bg-white text-black text-sm font-medium flex items-center gap-2 hover:bg-white/90 transition-colors whitespace-nowrap"
            >
              <Plus size={16} />
              <span>Import Files</span>
            </button>
            <button
              type="button"
              onClick={onImportFolderClick}
              disabled={isImporting}
              className="min-h-[44px] px-6 rounded-full border border-white/25 text-white text-sm font-medium flex items-center gap-2 hover:border-white/70 transition-colors whitespace-nowrap"
            >
              <FolderPlus size={16} />
              <span>Import Folder</span>
            </button>
          </div>
          <p className="text-xs text-white/35 mt-6 font-mono">
            Or drop audio files or folders anywhere
          </p>
        </div>
      ) : tracks.length > 0 ? (
        <>
          {/* 3D Swipeable CD Rack of Albums on Top */}
          {filteredAlbums.length > 0 && (
            <section aria-labelledby="albums-heading" className="pt-6 pb-5 border-b border-white/[0.12]">
              <div className="flex items-baseline justify-between mb-1">
                <h2 id="albums-heading" className="text-sm font-medium text-white/80">
                  Albums
                </h2>
                <span className="font-mono tabular-nums text-xs text-white/40">
                  {filteredAlbums.length}
                </span>
              </div>

              <CdRack
                albums={filteredAlbums}
                initialAlbumKey={activeRackKey}
                onFocusAlbumKey={setActiveRackKey}
                onSelectAlbum={(key) => {
                  setActiveRackKey(key);
                  onSelectAlbumKey(key);
                }}
              />
            </section>
          )}

          {/* Recently Played Below */}
          {recentlyPlayed.length > 0 && (
            <section aria-labelledby="recent-heading" className="pt-6 pb-4">
              <div className="flex items-baseline justify-between pb-2 border-b border-white/[0.12]">
                <h2 id="recent-heading" className="text-sm font-medium text-white/80">
                  Recently Played
                </h2>
                <span className="font-mono tabular-nums text-xs text-white/40">
                  {recentlyPlayed.length}
                </span>
              </div>
              <div>
                {recentlyPlayed.map((track) => (
                  <TrackRow
                    key={`recent-${track.id}`}
                    track={track}
                    isActive={track.id === currentTrackId}
                    isPlaying={isPlaying}
                    onPlay={(t) =>
                      onPlayTrack(
                        t,
                        recentlyPlayed.map((r) => r.id),
                      )
                    }
                    onToggleFavorite={onToggleFavorite}
                    onOpenOptions={(t) =>
                      onOpenTrackOptions(
                        t,
                        recentlyPlayed.map((r) => r.id),
                      )
                    }
                  />
                ))}
              </div>
            </section>
          )}

          {/* All Imported Songs */}
          <section aria-labelledby="all-tracks-heading" className="pt-6">
            <div className="flex items-baseline justify-between pb-2 border-b border-white/[0.12]">
              <h2 id="all-tracks-heading" className="text-sm font-medium text-white/80">
                All Songs
              </h2>
              <span className="font-mono tabular-nums text-xs text-white/40">
                {allTracksSorted.length}
              </span>
            </div>

            {allTracksSorted.length === 0 ? (
              <div className="py-12 text-center text-sm text-white/45">
                No matching tracks found.
              </div>
            ) : (
              <div>
                {allTracksSorted.map((track) => (
                  <TrackRow
                    key={track.id}
                    track={track}
                    isActive={track.id === currentTrackId}
                    isPlaying={isPlaying}
                    onPlay={(t) =>
                      onPlayTrack(
                        t,
                        allTracksSorted.map((s) => s.id),
                      )
                    }
                    onToggleFavorite={onToggleFavorite}
                    onOpenOptions={(t) =>
                      onOpenTrackOptions(
                        t,
                        allTracksSorted.map((s) => s.id),
                      )
                    }
                  />
                ))}
              </div>
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}
