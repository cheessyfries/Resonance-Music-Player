import { AnimatePresence, motion } from 'motion/react';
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
  isNativeFolderPickerAvailable,
  pickNativeFolderFiles,
} from './utils/nativeFolderPicker';
import {
  fetchAndParseOnlineLyrics,
  loadCachedOfflineTrackTtml,
  type OnlineTtmlCandidate,
  searchOnlineTtmlMatches,
} from './utils/onlineLyrics';
import { lockPortraitOrientation } from './utils/orientation';
import {
  clearAllStoredTracks,
  deletePersistentLyrics,
  deleteTrackFromDevice,
  getAllStoredTracks,
  getPersistentLyrics,
  getTrackAudioBlob,
  loadPreferences,
  savePersistentLyrics,
  savePreferences,
  saveTrackToDevice,
  updatePersistentLyricsOffset,
  updateTrackRecord,
  wipeLegacyLyricsCache,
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
  const autoLyricsAttemptedRef = useRef<Set<string>>(new Set());
  const [searchingLyricsTrackId, setSearchingLyricsTrackId] = useState<string | null>(null);
  const [loadingOnlineFile, setLoadingOnlineFile] = useState<string | null>(null);
  const [onlineMatchesByTrack, setOnlineMatchesByTrack] = useState<
    Record<string, OnlineTtmlCandidate[]>
  >({});
  const [activeOnlineFileByTrack, setActiveOnlineFileByTrack] = useState<Record<string, string>>(
    {},
  );
  const [onlineErrorLogsByTrack, setOnlineErrorLogsByTrack] = useState<Record<string, string[]>>(
    {},
  );
  const [onlineLyricsStatus, setOnlineLyricsStatus] = useState<{
    trackId: string;
    message: string;
  } | null>(null);

  useEffect(() => {
    void lockPortraitOrientation();
  }, []);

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

    // Purge legacy add-on or module keys from localStorage
    try {
      localStorage.removeItem('tone_addon_sources_v1');
      localStorage.removeItem('tone_modules_v1');
      localStorage.removeItem('tone_active_module_id');
      localStorage.removeItem('tone_modules_autofallback_v1');
      localStorage.removeItem('tone_module_repos_v1');
    } catch {
      // Ignore storage errors
    }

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
        await wipeLegacyLyricsCache();
        const stored = await getAllStoredTracks();
        if (!active) return;

        // Auto-load permanently saved lyrics from IndexedDB for any stored tracks missing lyrics
        const hydratedStored = await Promise.all(
          stored.map(async (track) => {
            if (track.lyricsRaw) return track;
            const cached = await getPersistentLyrics(track.title, track.artist, track.duration);
            if (cached?.lyricsRaw) {
              void updateTrackRecord(track.id, {
                lyricsRaw: cached.lyricsRaw,
                syncedLyrics: cached.syncedLyrics,
                lyricsSource: cached.lyricsSource,
                lyricsOffsetMs: cached.lyricsOffsetMs,
              }).catch(() => {});
              return {
                ...track,
                lyricsRaw: cached.lyricsRaw,
                syncedLyrics: cached.syncedLyrics,
                lyricsSource: cached.lyricsSource,
                lyricsOffsetMs: cached.lyricsOffsetMs,
              };
            }
            return track;
          }),
        );

        if (active) {
          setTracks(hydratedStored);
          setIsLoaded(true);
          void backfillStoredEmbeddedLyrics(hydratedStored);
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

  const allTracks = tracks;

  const tracksRef = useRef<Track[]>(tracks);
  tracksRef.current = tracks;

  const allTracksRef = useRef<Track[]>(tracks);
  allTracksRef.current = tracks;

  const handleTrackPlayed = useCallback((trackId: string) => {
    const now = Date.now();
    setTracks((prev) =>
      prev.map((t) =>
        t.id === trackId
          ? { ...t, lastPlayedAt: now, playCount: (t.playCount || 0) + 1 }
          : t,
      ),
    );
    void updateTrackRecord(trackId, {
      lastPlayedAt: now,
      playCount: (tracksRef.current.find((t) => t.id === trackId)?.playCount || 0) + 1,
    }).catch(() => {});
  }, []);

  const engine = useAudioEngine({
    tracks: allTracks,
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
        const sidecarParsed = sidecar
          ? detectAndParseLyrics(sidecar.text, meta.duration)
          : undefined;

        let lyricsRaw = sidecarParsed?.lyricsRaw ?? meta.lyricsRaw;
        let syncedLyrics = sidecarParsed?.syncedLyrics ?? meta.syncedLyrics;
        let lyricsSource: Track['lyricsSource'] = sidecarParsed
          ? sidecar?.ext === 'ttml' || sidecarParsed.format === 'ttml'
            ? 'ttml'
            : 'lrc'
          : meta.lyricsRaw
            ? 'embedded'
            : undefined;
        let lyricsOffsetMs: number | undefined;

        // Auto-load permanently saved lyrics from IndexedDB if not found in file
        if (!lyricsRaw) {
          const cached = await getPersistentLyrics(meta.title, meta.artist, meta.duration);
          if (cached?.lyricsRaw) {
            lyricsRaw = cached.lyricsRaw;
            syncedLyrics = cached.syncedLyrics;
            lyricsSource = cached.lyricsSource;
            lyricsOffsetMs = cached.lyricsOffsetMs;
          }
        }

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
          lyricsOffsetMs,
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

  const handleImportFolderClick = useCallback(async () => {
    if (isNativeFolderPickerAvailable()) {
      setIsImporting(true);
      try {
        const result = await pickNativeFolderFiles((status) => setImportStatus(status));
        if (result.cancelled) {
          setIsImporting(false);
          setImportStatus(null);
          return;
        }
        if (result.files.length === 0) {
          setIsImporting(false);
          setImportStatus('No supported audio files found.');
          window.setTimeout(() => setImportStatus(null), 3500);
          return;
        }
        await handleImportFileList(result.files);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to read selected folder.';
        setIsImporting(false);
        setImportStatus(msg);
        window.setTimeout(() => setImportStatus(null), 3500);
      }
      return;
    }

    folderInputRef.current?.click();
  }, [handleImportFileList]);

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
      const remainingLocal = tracksRef.current.filter((t) => t.id !== trackId);
      const remainingAll = allTracksRef.current.filter((t) => t.id !== trackId);
      if (target?.artworkUrl && target.artworkUrl.startsWith('blob:')) {
        try {
          URL.revokeObjectURL(target.artworkUrl);
        } catch {
          // Ignore revoke errors
        }
      }
      engine.removeTrackFromEngine(trackId, remainingAll);
      setTracks(remainingLocal);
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
      source: 'lrc' | 'ttml' | 'manual' | 'embedded',
      lyricsOffsetMs?: number,
      rawLyricFile?: string,
    ) => {
      const target = tracksRef.current.find((t) => t.id === trackId);
      const effectiveOffset = lyricsOffsetMs ?? target?.lyricsOffsetMs;
      const trimmed = lyricsRaw.trim();

      setTracks((prev) =>
        prev.map((t) =>
          t.id === trackId
            ? {
                ...t,
                lyricsRaw: trimmed || undefined,
                syncedLyrics: trimmed ? syncedLyrics : undefined,
                lyricsSource: trimmed ? source : undefined,
                lyricsOffsetMs: effectiveOffset,
              }
            : t,
        ),
      );

      void updateTrackRecord(trackId, {
        lyricsRaw: trimmed || undefined,
        syncedLyrics: trimmed ? syncedLyrics : undefined,
        lyricsSource: trimmed ? source : undefined,
        lyricsOffsetMs: effectiveOffset,
      }).catch(() => {});

      if (target) {
        if (trimmed) {
          void savePersistentLyrics({
            title: target.title,
            artist: target.artist,
            duration: target.duration,
            lyricsRaw: trimmed,
            lyricsSource: source,
            lyricsOffsetMs: effectiveOffset,
            syncedLyrics,
            rawLyricFile,
          }).catch(() => {});
        } else {
          void deletePersistentLyrics(target.title, target.artist, target.duration).catch(() => {});
        }
      }
    },
    [],
  );

  const handleChangeLyricsOffset = useCallback(
    (offsetMs: number) => {
      setLyricsOffsetMs(offsetMs);
      handlePreferencesChange({ lyricsOffsetMs: offsetMs });

      const current = engine.currentTrack;
      if (current) {
        setTracks((prev) =>
          prev.map((t) => (t.id === current.id ? { ...t, lyricsOffsetMs: offsetMs } : t)),
        );
        void updateTrackRecord(current.id, { lyricsOffsetMs: offsetMs }).catch(() => {});
        void updatePersistentLyricsOffset(
          current.title,
          current.artist,
          current.duration,
          offsetMs,
        ).catch(() => {});
      }
    },
    [engine.currentTrack, handlePreferencesChange],
  );

  const handlePlayFromList = useCallback(
    (track: Track, queueIds?: string[], originAlbum?: AlbumOrigin | null) => {
      setPlaybackOriginAlbum(originAlbum ?? null);
      setActiveTab('playing');
      if (track.id === engine.currentTrackId) {
        if (!engine.isPlaying) {
          void engine.togglePlay();
        }
        return;
      }
      void engine.playTrack(track.id, queueIds, true);
    },
    [engine],
  );

  const appendOnlineErrorLog = useCallback((trackId: string, entry: string) => {
    const time = new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    const formatted = `[${time}] ${entry}`;
    setOnlineErrorLogsByTrack((prev) => {
      const existing = prev[trackId] ?? [];
      return {
        ...prev,
        [trackId]: [formatted, ...existing].slice(0, 8),
      };
    });
  }, []);

  const handleSelectOnlineMatch = useCallback(
    async (
      track: Track,
      candidate: OnlineTtmlCandidate,
      options?: { isAuto?: boolean; forceRefresh?: boolean },
    ) => {
      const isAuto = options?.isAuto ?? false;
      setLoadingOnlineFile(candidate.rawLyricFile);
      if (!isAuto) {
        setOnlineLyricsStatus({
          trackId: track.id,
          message: `Loading “${candidate.title}”…`,
        });
      }

      const exactDuration = Math.round(
        engine.duration > 0 && engine.currentTrackId === track.id
          ? engine.duration
          : track.duration,
      );

      const fetchRes = await fetchAndParseOnlineLyrics({
        candidate,
        trackTitle: track.title,
        trackArtist: track.artist,
        trackDuration: exactDuration,
        forceRefresh: options?.forceRefresh ?? false,
      });

      setLoadingOnlineFile((cur) => (cur === candidate.rawLyricFile ? null : cur));

      if (fetchRes.status === 'found' && fetchRes.lyricsRaw) {
        const savedSource: 'lrc' | 'ttml' | 'manual' =
          fetchRes.lyricsFormat === 'lrc'
            ? 'lrc'
            : fetchRes.lyricsFormat === 'plain'
              ? 'manual'
              : 'ttml';
        handleSaveLyrics(
          track.id,
          fetchRes.lyricsRaw,
          fetchRes.syncedLyrics,
          savedSource,
          track.lyricsOffsetMs,
          candidate.rawLyricFile,
        );
        setActiveOnlineFileByTrack((prev) => ({
          ...prev,
          [track.id]: candidate.rawLyricFile,
        }));
        if (!isAuto) {
          setOnlineLyricsStatus({ trackId: track.id, message: fetchRes.message });
        }
        return true;
      }

      if (fetchRes.errorDetail) {
        appendOnlineErrorLog(track.id, fetchRes.errorDetail);
      }
      if (!isAuto) {
        setOnlineLyricsStatus({ trackId: track.id, message: fetchRes.message });
      }
      return false;
    },
    [appendOnlineErrorLog, engine.currentTrackId, engine.duration, handleSaveLyrics],
  );

  const handleSearchOnlineLyrics = useCallback(
    async (
      track: Track,
      options?: { isAuto?: boolean; forceRefresh?: boolean; customQuery?: string },
    ) => {
      const isAuto = options?.isAuto ?? false;
      const forceRefresh = options?.forceRefresh ?? false;
      const customQuery = options?.customQuery?.trim() || undefined;
      const exactDuration = Math.round(
        engine.duration > 0 && engine.currentTrackId === track.id
          ? engine.duration
          : track.duration,
      );

      setSearchingLyricsTrackId(track.id);
      if (!isAuto) {
        setOnlineLyricsStatus({ trackId: track.id, message: 'Searching lyrics pipeline...' });
      }

      // Check IndexedDB persistent lyrics first before querying the network
      if (!forceRefresh && !customQuery) {
        const persistent = await getPersistentLyrics(track.title, track.artist, exactDuration);
        if (persistent?.lyricsRaw) {
          handleSaveLyrics(
            track.id,
            persistent.lyricsRaw,
            persistent.syncedLyrics,
            persistent.lyricsSource,
            persistent.lyricsOffsetMs,
            persistent.rawLyricFile,
          );
          if (typeof persistent.lyricsOffsetMs === 'number') {
            setLyricsOffsetMs(persistent.lyricsOffsetMs);
          }
          if (persistent.rawLyricFile) {
            setActiveOnlineFileByTrack((prev) => ({
              ...prev,
              [track.id]: persistent.rawLyricFile!,
            }));
          }
          setSearchingLyricsTrackId((cur) => (cur === track.id ? null : cur));
          if (!isAuto) {
            setOnlineLyricsStatus({ trackId: track.id, message: 'Loaded permanently saved lyrics.' });
          }
          return;
        }

        const offlineCached = await loadCachedOfflineTrackTtml({
          title: track.title,
          artist: track.artist,
          trackDuration: exactDuration,
        });
        if (offlineCached?.status === 'found' && offlineCached.lyricsRaw) {
          const cachedSource: 'lrc' | 'ttml' | 'manual' =
            offlineCached.lyricsFormat === 'lrc'
              ? 'lrc'
              : offlineCached.lyricsFormat === 'plain'
                ? 'manual'
                : 'ttml';
          handleSaveLyrics(
            track.id,
            offlineCached.lyricsRaw,
            offlineCached.syncedLyrics,
            cachedSource,
            track.lyricsOffsetMs,
            offlineCached.rawLyricFile,
          );
          setActiveOnlineFileByTrack((prev) => ({
            ...prev,
            [track.id]: offlineCached.rawLyricFile,
          }));
          setSearchingLyricsTrackId((cur) => (cur === track.id ? null : cur));
          return;
        }
      }

      const searchRes = await searchOnlineTtmlMatches({
        title: track.title,
        artist: track.artist,
        album: track.album,
        duration: exactDuration,
        customQuery,
        forceRefresh,
        appleTrackId: track.appleTrackId,
        includeAlternatives: !isAuto,
        onStatus: (statusMessage) => {
          if (!isAuto) {
            setOnlineLyricsStatus({ trackId: track.id, message: statusMessage });
          }
        },
      });

      setSearchingLyricsTrackId((cur) => (cur === track.id ? null : cur));

      if (searchRes.errors.length > 0) {
        for (const errMsg of searchRes.errors) {
          appendOnlineErrorLog(track.id, errMsg);
        }
      }

      if (!isAuto) {
        setOnlineLyricsStatus({ trackId: track.id, message: searchRes.statusMessage });
      }

      if (searchRes.status !== 'ok') {
        return;
      }

      setOnlineMatchesByTrack((prev) => ({
        ...prev,
        [track.id]: searchRes.matches,
      }));

      if (searchRes.matches.length === 0) {
        return;
      }

      const latest = allTracksRef.current.find((t) => t.id === track.id);
      // Auto-load top match if track has no lyrics yet (preserve existing lyrics during manual search so user can pick from list)
      if (!latest?.lyricsRaw) {
        await handleSelectOnlineMatch(track, searchRes.matches[0], {
          isAuto,
          forceRefresh: false,
        });
      }
    },
    [
      appendOnlineErrorLog,
      engine.currentTrackId,
      engine.duration,
      handleSaveLyrics,
      handleSelectOnlineMatch,
    ],
  );

  useEffect(() => {
    const activeTrack = engine.currentTrack;
    if (!activeTrack) return;

    // Apply track's persistent sync offset
    if (typeof activeTrack.lyricsOffsetMs === 'number') {
      setLyricsOffsetMs(activeTrack.lyricsOffsetMs);
    } else {
      setLyricsOffsetMs(0);
    }

    // Auto-load lyrics from IndexedDB if active track doesn't have lyrics
    if (!activeTrack.lyricsRaw) {
      void (async () => {
        const cached = await getPersistentLyrics(
          activeTrack.title,
          activeTrack.artist,
          activeTrack.duration,
        );
        if (cached?.lyricsRaw) {
          handleSaveLyrics(
            activeTrack.id,
            cached.lyricsRaw,
            cached.syncedLyrics,
            cached.lyricsSource,
            cached.lyricsOffsetMs,
            cached.rawLyricFile,
          );
          if (typeof cached.lyricsOffsetMs === 'number') {
            setLyricsOffsetMs(cached.lyricsOffsetMs);
          }
          return;
        }

        // If not found in IndexedDB, run auto search if playing
        if (engine.isPlaying && !autoLyricsAttemptedRef.current.has(activeTrack.id)) {
          autoLyricsAttemptedRef.current.add(activeTrack.id);
          void handleSearchOnlineLyrics(activeTrack, { isAuto: true, forceRefresh: false });
        }
      })();
    }
  }, [engine.currentTrack?.id, engine.isPlaying, handleSaveLyrics, handleSearchOnlineLyrics]);

  return (
    <div
      className="min-h-screen bg-black text-white relative pl-[env(safe-area-inset-left,0px)] pr-[env(safe-area-inset-right,0px)]"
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

      {/* Top Dynamic Island / Status Bar Safe-Area Shield */}
      <div
        aria-hidden="true"
        className="fixed top-0 left-0 right-0 h-[env(safe-area-inset-top,0px)] bg-black z-30 pointer-events-none"
      />

      {/* Main Content */}
      <main className="min-h-[100dvh]">
        {!isLoaded ? (
          <div className="min-h-[100dvh] flex items-center justify-center text-xs font-mono text-white/40">
            Loading device library…
          </div>
        ) : (
          <AnimatePresence mode="wait">
            {activeTab === 'library' && (
              <motion.div
                key="library"
                initial={{ opacity: 0, y: 6, scale: 0.985 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 6, scale: 0.985 }}
                transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
              >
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
                  onImportFolderClick={() => void handleImportFolderClick()}
                />
              </motion.div>
            )}

            {activeTab === 'favorites' && (
              <motion.div
                key="favorites"
                initial={{ opacity: 0, y: 6, scale: 0.985 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 6, scale: 0.985 }}
                transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
              >
                <FavoritesView
                  tracks={allTracks}
                  currentTrackId={engine.currentTrackId}
                  isPlaying={engine.isPlaying}
                  onPlayTrack={(track, queueIds) => handlePlayFromList(track, queueIds, null)}
                  onToggleFavorite={handleToggleFavorite}
                  onOpenTrackOptions={(track, queueIds) =>
                    setOptionsTarget({ track, queueIds, originAlbum: null })
                  }
                />
              </motion.div>
            )}

            {activeTab === 'playing' && (
              <motion.div
                key="playing"
                initial={{ opacity: 0, y: 6, scale: 0.985 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 6, scale: 0.985 }}
                transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
              >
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
                  isSearchingOnlineLyrics={
                    Boolean(engine.currentTrack) &&
                    searchingLyricsTrackId === engine.currentTrack?.id
                  }
                  loadingOnlineFile={loadingOnlineFile}
                  onlineMatches={
                    engine.currentTrack ? onlineMatchesByTrack[engine.currentTrack.id] ?? [] : []
                  }
                  activeOnlineFile={
                    engine.currentTrack ? activeOnlineFileByTrack[engine.currentTrack.id] : undefined
                  }
                  onlineErrorLogs={
                    engine.currentTrack ? onlineErrorLogsByTrack[engine.currentTrack.id] ?? [] : []
                  }
                  onlineLyricsMessage={
                    engine.currentTrack && onlineLyricsStatus?.trackId === engine.currentTrack.id
                      ? onlineLyricsStatus.message
                      : null
                  }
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
                  onSearchOnlineLyrics={(customQuery) => {
                    if (engine.currentTrack) {
                      const existingMatches = onlineMatchesByTrack[engine.currentTrack.id];
                      void handleSearchOnlineLyrics(engine.currentTrack, {
                        isAuto: false,
                        customQuery,
                        forceRefresh:
                          Boolean(existingMatches) &&
                          !customQuery &&
                          (typeof navigator === 'undefined' || navigator.onLine !== false),
                      });
                    }
                  }}
                  onSelectOnlineMatch={(candidate) => {
                    if (engine.currentTrack) {
                      void handleSelectOnlineMatch(engine.currentTrack, candidate, {
                        isAuto: false,
                        forceRefresh: false,
                      });
                    }
                  }}
                  onClearOnlineErrorLogs={() => {
                    if (engine.currentTrack) {
                      const id = engine.currentTrack.id;
                      setOnlineErrorLogsByTrack((prev) => {
                        const next = { ...prev };
                        delete next[id];
                        return next;
                      });
                    }
                  }}
                  onDismissOnlineLyricsMessage={() => setOnlineLyricsStatus(null)}
                  onChangeLyricsOffset={handleChangeLyricsOffset}
                  backLabel={playbackOriginAlbum?.name}
                  onBack={() => {
                    setSelectedAlbumKey(playbackOriginAlbum ? playbackOriginAlbum.key : null);
                    setActiveTab('library');
                  }}
                />
              </motion.div>
            )}

            {activeTab === 'settings' && (
              <motion.div
                key="settings"
                initial={{ opacity: 0, y: 6, scale: 0.985 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 6, scale: 0.985 }}
                transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
              >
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
              </motion.div>
            )}
          </AnimatePresence>
        )}
      </main>

      {/* Tap-and-Hold Track Options Sheet */}
      <AnimatePresence>
        {optionsTarget && (
          <TrackOptionsSheet
            track={
              allTracks.find((t) => t.id === optionsTarget.track.id) ?? optionsTarget.track
            }
            isActive={optionsTarget.track.id === engine.currentTrackId}
            isPlaying={engine.isPlaying}
            onPlay={(t) =>
              handlePlayFromList(t, optionsTarget.queueIds, optionsTarget.originAlbum)
            }
            onPlayNext={(trackId) => engine.queuePlayNext(trackId)}
            onToggleFavorite={handleToggleFavorite}
            onDelete={(trackId) => void handleDeleteTrack(trackId)}
            onClearLyrics={(trackId) => handleSaveLyrics(trackId, '', undefined, 'manual')}
            onClose={() => setOptionsTarget(null)}
          />
        )}
      </AnimatePresence>

      {/* Floating Liquid Glass Bottom Navigation Pill */}
      <LiquidGlassNav activeTab={activeTab} onSelectTab={setActiveTab} />
    </div>
  );
}
