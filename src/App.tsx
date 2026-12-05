import { AnimatePresence } from 'motion/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FavoritesView } from './components/FavoritesView';
import { type AlbumOrigin, LibraryView } from './components/LibraryView';
import { LiquidGlassNav } from './components/LiquidGlassNav';
import { NowPlayingView } from './components/NowPlayingView';
import { SettingsView } from './components/SettingsView';
import { TrackOptionsSheet } from './components/TrackOptionsSheet';
import { useAudioEngine } from './hooks/useAudioEngine';
import type { EqBandGains, LyricLine, StoredTrackRecord, TabId, Track } from './types/audio';
import {
  detectAndParseLyrics,
  extractEmbeddedLyricsFromBuffer,
  isSupportedAudioFile,
  parseAudioFile,
} from './utils/audioMetadata';
import {
  clearAllStoredTracks,
  deleteTrackFromDevice,
  getAllStoredTracks,
  getTrackAudioBlob,
  loadPreferences,
  savePreferences,
  saveTrackToDevice,
  updateTrackRecord,
} from './utils/storage';

async function collectDroppedFiles(items: DataTransferItemList): Promise<File[]> {
  const collected: File[] = [];

  async function walkEntry(entry: FileSystemEntry): Promise<void> {
    if (entry.isFile) {
      await new Promise<void>((resolve) => {
        (entry as FileSystemFileEntry).file(
          (file) => {
            collected.push(file);
            resolve();
          },
          () => resolve(),
        );
      });
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      await new Promise<void>((resolve) => {
        const readBatch = () => {
          reader.readEntries(
            async (entries) => {
              if (entries.length === 0) {
                resolve();
                return;
              }
              for (const child of entries) {
                await walkEntry(child);
              }
              readBatch();
            },
            () => resolve(),
          );
        };
        readBatch();
      });
    }
  }

  const entries: FileSystemEntry[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const entry = item.webkitGetAsEntry?.();
    if (entry) {
      entries.push(entry);
    } else {
      const file = item.getAsFile();
      if (file) collected.push(file);
    }
  }

  for (const entry of entries) {
    await walkEntry(entry);
  }

  return collected;
}

function getBaseName(fileName: string): string {
  const idx = fileName.lastIndexOf('.');
  return (idx > 0 ? fileName.slice(0, idx) : fileName).toLowerCase();
}

export default function App() {
  const initialPrefsRef = useRef(loadPreferences());
  const [activeTab, setActiveTab] = useState<TabId>('library');
  const [tracks, setTracks] = useState<Track[]>([]);
  const [isLoaded, setIsLoaded] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [selectedAlbumKey, setSelectedAlbumKey] = useState<string | null>(null);
  const [playbackOriginAlbum, setPlaybackOriginAlbum] = useState<AlbumOrigin | null>(null);
  const [optionsTarget, setOptionsTarget] = useState<{
    track: Track;
    queueIds?: string[];
    originAlbum?: AlbumOrigin | null;
  } | null>(null);

  const [gaplessPlayback, setGaplessPlayback] = useState(
    initialPrefsRef.current.gaplessPlayback,
  );
  const [crossfadeSeconds, setCrossfadeSeconds] = useState(
    initialPrefsRef.current.crossfadeSeconds,
  );
  const [skipIntervalSeconds, setSkipIntervalSeconds] = useState(
    initialPrefsRef.current.skipIntervalSeconds,
  );
  const [lyricsOffsetMs, setLyricsOffsetMs] = useState(
    initialPrefsRef.current.lyricsOffsetMs,
  );
  const [wordSyncEnabled, setWordSyncEnabled] = useState(
    initialPrefsRef.current.wordSyncEnabled,
  );

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (folderInputRef.current) {
      folderInputRef.current.setAttribute('webkitdirectory', '');
      folderInputRef.current.setAttribute('directory', '');
    }
  }, []);

  // Load offline tracks from IndexedDB on startup & backfill embedded lyrics on older imports
  useEffect(() => {
    let active = true;
    const RESCAN_KEY = 'tone_lyrics_rescan_v2';

    const backfillStoredEmbeddedLyrics = async (stored: Track[]) => {
      let scannedSet = new Set<string>();
      try {
        const raw = localStorage.getItem(RESCAN_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as unknown;
          if (Array.isArray(parsed)) {
            scannedSet = new Set(parsed.filter((v): v is string => typeof v === 'string'));
          }
        }
      } catch {
        // Ignore storage read errors
      }

      const candidates = stored.filter(
        (t) => !t.lyricsRaw && !t.lyricsSource && !scannedSet.has(t.id),
      );
      if (candidates.length === 0) return;

      for (const track of candidates) {
        if (!active) return;
        scannedSet.add(track.id);
        try {
          const blob = await getTrackAudioBlob(track.id, track.format);
          if (!blob || !active) continue;
          const buffer = await blob.arrayBuffer();
          const extracted = await extractEmbeddedLyricsFromBuffer(
            buffer,
            track.fileName,
            track.format,
          );
          if (!active) return;
          if (extracted.lyricsRaw) {
            setTracks((prev) =>
              prev.map((t) =>
                t.id === track.id && !t.lyricsRaw
                  ? {
                      ...t,
                      lyricsRaw: extracted.lyricsRaw,
                      syncedLyrics: extracted.syncedLyrics,
                      lyricsSource: 'embedded',
                    }
                  : t,
              ),
            );
            await updateTrackRecord(track.id, {
              lyricsRaw: extracted.lyricsRaw,
              syncedLyrics: extracted.syncedLyrics,
              lyricsSource: 'embedded',
            }).catch(() => {});
          }
        } catch {
          // Ignore individual track read failure during background backfill
        }
      }

      try {
        localStorage.setItem(RESCAN_KEY, JSON.stringify(Array.from(scannedSet)));
      } catch {
        // Ignore storage write errors
      }
    };

    void (async () => {
      try {
        const stored = await getAllStoredTracks();
        if (active) {
          setTracks(stored);
          setIsLoaded(true);
          void backfillStoredEmbeddedLyrics(stored);
        }
      } catch {
        if (active) setIsLoaded(true);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const handlePreferencesChange = useCallback(
    (patch: {
      shuffle?: boolean;
      eqEnabled?: boolean;
      eqGains?: EqBandGains;
      lastTrackId?: string;
      gaplessPlayback?: boolean;
      crossfadeSeconds?: number;
      skipIntervalSeconds?: number;
      lyricsOffsetMs?: number;
      wordSyncEnabled?: boolean;
    }) => {
      const current = loadPreferences();
      savePreferences({ ...current, ...patch });
    },
    [],
  );

  const tracksRef = useRef<Track[]>(tracks);
  tracksRef.current = tracks;

  const handleTrackPlayed = useCallback((trackId: string) => {
    const now = Date.now();
    setTracks((prev) =>
      prev.map((t) =>
        t.id === trackId
          ? { ...t, lastPlayedAt: now, playCount: (t.playCount || 0) + 1 }
          : t,
      ),
    );
    const existing = tracksRef.current.find((t) => t.id === trackId);
    void updateTrackRecord(trackId, {
      lastPlayedAt: now,
      playCount: (existing?.playCount || 0) + 1,
    }).catch(() => {});
  }, []);

  const engine = useAudioEngine({
    tracks,
    initialTrackId: initialPrefsRef.current.lastTrackId,
    initialShuffle: initialPrefsRef.current.shuffle,
    initialEqEnabled: initialPrefsRef.current.eqEnabled,
    initialEqGains: initialPrefsRef.current.eqGains,
    gaplessPlayback,
    crossfadeSeconds,
    skipIntervalSeconds,
    onTrackPlayed: handleTrackPlayed,
    onPreferencesChange: handlePreferencesChange,
  });

  const handleImportFileList = useCallback(async (rawFiles: File[]) => {
    if (rawFiles.length === 0) return;

    const audioFiles = rawFiles.filter(isSupportedAudioFile);
    const lyricFiles = rawFiles.filter((f) => {
      const lower = f.name.toLowerCase();
      return lower.endsWith('.lrc') || lower.endsWith('.ttml');
    });

    if (audioFiles.length === 0) {
      setImportStatus('No supported audio files found.');
      window.setTimeout(() => setImportStatus(null), 3500);
      return;
    }

    const sidecarByBase = new Map<string, { text: string; ext: 'lrc' | 'ttml' }>();
    for (const lyricFile of lyricFiles) {
      try {
        const ext = lyricFile.name.toLowerCase().endsWith('.ttml') ? 'ttml' : 'lrc';
        sidecarByBase.set(getBaseName(lyricFile.name), {
          text: await lyricFile.text(),
          ext,
        });
      } catch {
        // Ignore unreadable sidecar
      }
    }

    setIsImporting(true);
    const newlyAdded: Track[] = [];

    for (let i = 0; i < audioFiles.length; i++) {
      const file = audioFiles[i];
      setImportStatus(`Copying to device (${i + 1} of ${audioFiles.length})…`);

      try {
        const meta = await parseAudioFile(file);
        const sidecar = sidecarByBase.get(getBaseName(file.name));
        const sidecarParsed = sidecar ? detectAndParseLyrics(sidecar.text) : undefined;

        const lyricsRaw = sidecarParsed?.lyricsRaw ?? meta.lyricsRaw;
        const syncedLyrics = sidecarParsed?.syncedLyrics ?? meta.syncedLyrics;
        const lyricsSource = sidecarParsed
          ? sidecar?.ext === 'ttml' || sidecarParsed.format === 'ttml'
            ? 'ttml'
            : 'lrc'
          : meta.lyricsRaw
            ? 'embedded'
            : undefined;

        const id =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

        const record: StoredTrackRecord = {
          id,
          fileName: file.name,
          title: meta.title,
          artist: meta.artist,
          albumArtist: meta.albumArtist,
          album: meta.album,
          trackNumber: meta.trackNumber,
          duration: meta.duration,
          format: meta.format,
          bitrateKbps: meta.bitrateKbps,
          sampleRate: meta.sampleRate,
          bitDepth: meta.bitDepth,
          fileSize: file.size,
          artworkBlob: meta.artworkBlob,
          artworkDataUrl: meta.artworkDataUrl,
          lyricsRaw,
          syncedLyrics,
          lyricsSource,
          isFavorite: false,
          addedAt: Date.now() + i,
          playCount: 0,
        };

        const hydrated = await saveTrackToDevice(record, meta.audioBlob);
        newlyAdded.push(hydrated);
      } catch {
        // Skip unreadable file and continue importing remaining files
      }
    }

    if (newlyAdded.length > 0) {
      setTracks((prev) => [...newlyAdded, ...prev]);
      setImportStatus(
        `Saved ${newlyAdded.length} ${newlyAdded.length === 1 ? 'song' : 'songs'} offline`,
      );
    } else {
      setImportStatus('Could not import selected audio files.');
    }

    setIsImporting(false);
    window.setTimeout(() => setImportStatus(null), 3500);
  }, []);

  const handleToggleFavorite = useCallback((trackId: string) => {
    const existing = tracksRef.current.find((t) => t.id === trackId);
    if (!existing) return;
    const nextFav = !existing.isFavorite;
    setTracks((prev) =>
      prev.map((t) => (t.id === trackId ? { ...t, isFavorite: nextFav } : t)),
    );
    void updateTrackRecord(trackId, { isFavorite: nextFav }).catch(() => {});
  }, []);

  const handleDeleteTrack = useCallback(
    async (trackId: string) => {
      const target = tracksRef.current.find((t) => t.id === trackId);
      const remaining = tracksRef.current.filter((t) => t.id !== trackId);
      if (target?.artworkUrl && target.artworkUrl.startsWith('blob:')) {
        try {
          URL.revokeObjectURL(target.artworkUrl);
        } catch {
          // Ignore revoke errors
        }
      }
      engine.removeTrackFromEngine(trackId, remaining);
      setTracks(remaining);
      setOptionsTarget((cur) => (cur?.track.id === trackId ? null : cur));
      try {
        await deleteTrackFromDevice(trackId);
      } catch {
        // Track removed from active UI/session
      }
    },
    [engine],
  );

  const handleClearLibrary = useCallback(async () => {
    for (const t of tracksRef.current) {
      if (t.artworkUrl && t.artworkUrl.startsWith('blob:')) {
        try {
          URL.revokeObjectURL(t.artworkUrl);
        } catch {
          // Ignore revoke errors
        }
      }
    }
    if (engine.isPlaying) {
      await engine.togglePlay();
    }
    setTracks([]);
    setSelectedAlbumKey(null);
    setPlaybackOriginAlbum(null);
    try {
      await clearAllStoredTracks();
    } catch {
      // Ignore storage clear failures
    }
  }, [engine]);

  const handleSaveLyrics = useCallback(
    (
      trackId: string,
      lyricsRaw: string,
      syncedLyrics: LyricLine[] | undefined,
      source: 'lrc' | 'ttml' | 'manual',
    ) => {
      setTracks((prev) =>
        prev.map((t) =>
          t.id === trackId
            ? {
                ...t,
                lyricsRaw: lyricsRaw || undefined,
                syncedLyrics,
                lyricsSource: lyricsRaw ? source : undefined,
              }
            : t,
        ),
      );
      void updateTrackRecord(trackId, {
        lyricsRaw: lyricsRaw || undefined,
        syncedLyrics,
        lyricsSource: lyricsRaw ? source : undefined,
      }).catch(() => {});
    },
    [],
  );

  const handlePlayFromList = useCallback(
    (track: Track, queueIds?: string[], originAlbum?: AlbumOrigin | null) => {
      setPlaybackOriginAlbum(originAlbum ?? null);
      if (track.id === engine.currentTrackId) {
        void engine.togglePlay();
        return;
      }
      void engine.playTrack(track.id, queueIds, true);
    },
    [engine],
  );

  return (
    <div
      className="min-h-screen bg-black text-white relative"
      onDragOver={(e) => {
        e.preventDefault();
        if (!isDragOver) setIsDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDragOver(false);
      }}
      onDrop={async (e) => {
        e.preventDefault();
        setIsDragOver(false);
        try {
          const files = e.dataTransfer.items
            ? await collectDroppedFiles(e.dataTransfer.items)
            : Array.from(e.dataTransfer.files);
          await handleImportFileList(files);
        } catch {
          // Ignore unreadable drag-drop payload
        }
      }}
    >
      {/* Hidden File & Folder Pickers */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".mp3,.m4a,.mp4,.aac,.alac,.flac,.wav,.wave,.aiff,.aif,.aifc,.ogg,.oga,.opus,.webm,audio/*"
        className="hidden"
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          void handleImportFileList(files);
          e.target.value = '';
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          void handleImportFileList(files);
          e.target.value = '';
        }}
      />

      {/* Drag Overlay */}
      {isDragOver && (
        <div className="fixed inset-0 z-50 bg-black/90 border border-white/30 rounded-3xl m-4 flex items-center justify-center pointer-events-none">
          <div className="text-center">
            <p className="text-lg font-medium text-white">Drop files or folders</p>
            <p className="text-xs font-mono text-white/50 mt-2">
              MP3 · M4A · FLAC · WAV · AIFF · OGG · OPUS · LRC · TTML
            </p>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="min-h-screen">
        {!isLoaded ? (
          <div className="min-h-screen flex items-center justify-center text-xs font-mono text-white/40">
            Loading device library…
          </div>
        ) : (
          <>
            {activeTab === 'library' && (
              <LibraryView
                tracks={tracks}
                currentTrackId={engine.currentTrackId}
                isPlaying={engine.isPlaying}
                isImporting={isImporting}
                importStatus={importStatus}
                selectedAlbumKey={selectedAlbumKey}
                onSelectAlbumKey={setSelectedAlbumKey}
                onPlayTrack={handlePlayFromList}
                onToggleFavorite={handleToggleFavorite}
                onOpenTrackOptions={(track, queueIds, originAlbum) =>
                  setOptionsTarget({ track, queueIds, originAlbum })
                }
                onImportFilesClick={() => fileInputRef.current?.click()}
                onImportFolderClick={() => folderInputRef.current?.click()}
              />
            )}

            {activeTab === 'favorites' && (
              <FavoritesView
                tracks={tracks}
                currentTrackId={engine.currentTrackId}
                isPlaying={engine.isPlaying}
                onPlayTrack={(track, queueIds) => handlePlayFromList(track, queueIds, null)}
                onToggleFavorite={handleToggleFavorite}
                onOpenTrackOptions={(track, queueIds) =>
                  setOptionsTarget({ track, queueIds, originAlbum: null })
                }
              />
            )}

            {activeTab === 'playing' && (
              <NowPlayingView
                track={engine.currentTrack}
                isPlaying={engine.isPlaying}
                currentTime={engine.currentTime}
                duration={engine.duration}
                shuffle={engine.shuffle}
                eqEnabled={engine.eqEnabled}
                eqGains={engine.eqGains}
                skipIntervalSeconds={skipIntervalSeconds}
                lyricsOffsetMs={lyricsOffsetMs}
                wordSyncEnabled={wordSyncEnabled}
                playbackError={engine.playbackError}
                airPlayAvailable={engine.airPlayAvailable}
                isAirPlayActive={engine.isAirPlayActive}
                getPlaybackSnapshot={engine.getPlaybackSnapshot}
                onTogglePlay={() => void engine.togglePlay()}
                onNext={engine.next}
                onPrev={engine.prev}
                onSeek={engine.seek}
                onSkipBy={engine.skipBy}
                onToggleShuffle={engine.toggleShuffle}
                onToggleFavorite={handleToggleFavorite}
                onUpdateEqGains={engine.updateEqGains}
                onToggleEqEnabled={engine.toggleEqEnabled}
                onOpenAirPlay={engine.openAirPlayPicker}
                onSaveLyrics={handleSaveLyrics}
                backLabel={playbackOriginAlbum?.name}
                onBack={() => {
                  setSelectedAlbumKey(playbackOriginAlbum ? playbackOriginAlbum.key : null);
                  setActiveTab('library');
                }}
              />
            )}

            {activeTab === 'settings' && (
              <SettingsView
                tracks={tracks}
                gaplessPlayback={gaplessPlayback}
                crossfadeSeconds={crossfadeSeconds}
                skipIntervalSeconds={skipIntervalSeconds}
                lyricsOffsetMs={lyricsOffsetMs}
                wordSyncEnabled={wordSyncEnabled}
                onToggleGapless={() => {
                  setGaplessPlayback((prev) => {
                    const nextVal = !prev;
                    handlePreferencesChange({ gaplessPlayback: nextVal });
                    return nextVal;
                  });
                }}
                onChangeCrossfade={(sec) => {
                  setCrossfadeSeconds(sec);
                  handlePreferencesChange({ crossfadeSeconds: sec });
                }}
                onChangeSkipInterval={(sec) => {
                  setSkipIntervalSeconds(sec);
                  handlePreferencesChange({ skipIntervalSeconds: sec });
                }}
                onChangeLyricsOffset={(ms) => {
                  setLyricsOffsetMs(ms);
                  handlePreferencesChange({ lyricsOffsetMs: ms });
                }}
                onToggleWordSync={() => {
                  setWordSyncEnabled((prev) => {
                    const nextVal = !prev;
                    handlePreferencesChange({ wordSyncEnabled: nextVal });
                    return nextVal;
                  });
                }}
                onClearLibrary={handleClearLibrary}
              />
            )}
          </>
        )}
      </main>

      {/* Tap-and-Hold Track Options Sheet */}
      <AnimatePresence>
        {optionsTarget && (
          <TrackOptionsSheet
            track={
              tracks.find((t) => t.id === optionsTarget.track.id) ?? optionsTarget.track
            }
            isActive={optionsTarget.track.id === engine.currentTrackId}
            isPlaying={engine.isPlaying}
            onPlay={(t) =>
              handlePlayFromList(t, optionsTarget.queueIds, optionsTarget.originAlbum)
            }
            onPlayNext={(trackId) => engine.queuePlayNext(trackId)}
            onToggleFavorite={handleToggleFavorite}
            onDelete={(trackId) => void handleDeleteTrack(trackId)}
            onClose={() => setOptionsTarget(null)}
          />
        )}
      </AnimatePresence>

      {/* Floating Liquid Glass Bottom Navigation Pill */}
      <LiquidGlassNav activeTab={activeTab} onSelectTab={setActiveTab} />
    </div>
  );
}
