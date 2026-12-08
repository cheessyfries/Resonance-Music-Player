import type { EqBandGains, LyricLine, StoredTrackRecord, Track } from '../types/audio';
import { detectAndParseLyrics, isTtmlText, resolveAudioMimeType } from './audioMetadata';

const DB_NAME = 'tone_offline_audio_db';
const DB_VERSION = 3;
const TRACKS_STORE = 'tracks';
const BLOBS_STORE = 'audioBlobs';
const ONLINE_CACHE_STORE = 'onlineCache';
const LYRICS_CACHE_STORE = 'lyricsCache';

function toStorageError(err: unknown, fallbackMessage: string): Error {
  if (err instanceof Error) return err;
  if (typeof err === 'string' && err) return new Error(err);
  return new Error(fallbackMessage);
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this browser context.'));
      return;
    }

    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (err) {
      reject(toStorageError(err, 'Failed to open offline storage.'));
      return;
    }

    request.onupgradeneeded = () => {
      try {
        const db = request.result;
        if (!db.objectStoreNames.contains(TRACKS_STORE)) {
          db.createObjectStore(TRACKS_STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(BLOBS_STORE)) {
          db.createObjectStore(BLOBS_STORE);
        }
        if (!db.objectStoreNames.contains(ONLINE_CACHE_STORE)) {
          db.createObjectStore(ONLINE_CACHE_STORE);
        }
        if (!db.objectStoreNames.contains(LYRICS_CACHE_STORE)) {
          db.createObjectStore(LYRICS_CACHE_STORE);
        }
      } catch (err) {
        reject(toStorageError(err, 'Failed to initialize offline stores.'));
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(toStorageError(request.error, 'Failed to open IndexedDB database.'));
    request.onblocked = () =>
      reject(new Error('Offline storage upgrade was blocked by another tab.'));
  });
}

export function hydrateTrack(record: StoredTrackRecord): Track {
  const { artworkBlob, artworkDataUrl, ...rest } = record;
  let artworkUrl: string | undefined = artworkDataUrl;
  if (!artworkUrl && artworkBlob instanceof Blob && artworkBlob.size > 0) {
    try {
      artworkUrl = URL.createObjectURL(artworkBlob);
    } catch {
      artworkUrl = undefined;
    }
  }

  // Refresh TTML/LRC parse cleanly so older stored records benefit from parser fixes
  let syncedLyrics = rest.syncedLyrics;
  let lyricsRaw = rest.lyricsRaw;
  if (lyricsRaw && (isTtmlText(lyricsRaw) || !syncedLyrics || syncedLyrics.length === 0)) {
    const reparsed = detectAndParseLyrics(lyricsRaw, rest.duration);
    if (reparsed.syncedLyrics && reparsed.syncedLyrics.length > 0) {
      syncedLyrics = reparsed.syncedLyrics;
      lyricsRaw = reparsed.lyricsRaw ?? lyricsRaw;
    }
  } else if (syncedLyrics && syncedLyrics.length > 0) {
    syncedLyrics = syncedLyrics.map((line, idx, arr) => {
      const startTime =
        typeof line.startTime === 'number' && Number.isFinite(line.startTime)
          ? line.startTime
          : line.timeMs / 1000;
      const nextLine = arr[idx + 1];
      const nextStartTime = nextLine
        ? typeof nextLine.startTime === 'number' && Number.isFinite(nextLine.startTime)
          ? nextLine.startTime
          : nextLine.timeMs / 1000
        : undefined;
      const endTime =
        typeof line.endTime === 'number' && Number.isFinite(line.endTime)
          ? line.endTime
          : line.endMs !== undefined
            ? line.endMs / 1000
            : nextStartTime !== undefined && nextStartTime > startTime
              ? nextStartTime
              : undefined;
      return {
        ...line,
        startTime,
        endTime,
        words: line.words?.map((w) => ({
          ...w,
          startTime:
            typeof w.startTime === 'number' && Number.isFinite(w.startTime)
              ? w.startTime
              : w.timeMs / 1000,
          endTime:
            typeof w.endTime === 'number' && Number.isFinite(w.endTime)
              ? w.endTime
              : w.endMs !== undefined
                ? w.endMs / 1000
                : undefined,
        })),
      };
    });
  }

  return {
    ...rest,
    lyricsRaw,
    syncedLyrics,
    artworkUrl,
  };
}

export async function getAllStoredTracks(): Promise<Track[]> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(TRACKS_STORE, 'readonly');
      const store = tx.objectStore(TRACKS_STORE);
      const req = store.getAll();
      req.onsuccess = () => {
        const records = (req.result || []) as StoredTrackRecord[];
        resolve(records.map(hydrateTrack));
      };
      req.onerror = () =>
        reject(toStorageError(req.error, 'Failed to read stored tracks.'));
      tx.onabort = () =>
        reject(toStorageError(tx.error, 'Reading stored tracks was aborted.'));
    } catch (err) {
      reject(toStorageError(err, 'Failed to read stored tracks.'));
    }
  });
}

export async function saveTrackToDevice(
  record: StoredTrackRecord,
  audioBlob: Blob,
): Promise<Track> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction([TRACKS_STORE, BLOBS_STORE], 'readwrite');
      tx.objectStore(TRACKS_STORE).put(record);
      tx.objectStore(BLOBS_STORE).put(audioBlob, record.id);
      tx.oncomplete = () => resolve(hydrateTrack(record));
      tx.onerror = () =>
        reject(toStorageError(tx.error, 'Failed to save track to device.'));
      tx.onabort = () =>
        reject(toStorageError(tx.error, 'Saving track to device was aborted.'));
    } catch (err) {
      reject(toStorageError(err, 'Failed to save track to device.'));
    }
  });
}

export async function updateTrackRecord(
  id: string,
  patch: Partial<StoredTrackRecord>,
): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(TRACKS_STORE, 'readwrite');
      const store = tx.objectStore(TRACKS_STORE);
      const getReq = store.get(id);
      getReq.onsuccess = () => {
        const existing = getReq.result as StoredTrackRecord | undefined;
        if (!existing) {
          return;
        }
        store.put({ ...existing, ...patch });
      };
      getReq.onerror = () =>
        reject(toStorageError(getReq.error, 'Failed to locate track record.'));
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(toStorageError(tx.error, 'Failed to update track record.'));
      tx.onabort = () =>
        reject(toStorageError(tx.error, 'Updating track record was aborted.'));
    } catch (err) {
      reject(toStorageError(err, 'Failed to update track record.'));
    }
  });
}

export async function deleteTrackFromDevice(id: string): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction([TRACKS_STORE, BLOBS_STORE], 'readwrite');
      tx.objectStore(TRACKS_STORE).delete(id);
      tx.objectStore(BLOBS_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(toStorageError(tx.error, 'Failed to delete track from device.'));
      tx.onabort = () =>
        reject(toStorageError(tx.error, 'Deleting track from device was aborted.'));
    } catch (err) {
      reject(toStorageError(err, 'Failed to delete track from device.'));
    }
  });
}

export async function getTrackAudioBlob(
  id: string,
  formatHint?: string,
): Promise<Blob | undefined> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(BLOBS_STORE, 'readonly');
      const req = tx.objectStore(BLOBS_STORE).get(id);
      req.onsuccess = () => {
        const res = req.result;
        const canonicalMime = formatHint ? resolveAudioMimeType(formatHint) : undefined;
        if (res instanceof Blob) {
          if (canonicalMime && res.type !== canonicalMime) {
            resolve(res.slice(0, res.size, canonicalMime));
          } else {
            resolve(res);
          }
        } else if (res instanceof ArrayBuffer) {
          resolve(new Blob([res], canonicalMime ? { type: canonicalMime } : undefined));
        } else {
          resolve(undefined);
        }
      };
      req.onerror = () =>
        reject(toStorageError(req.error, 'Failed to read audio blob from device.'));
      tx.onabort = () =>
        reject(toStorageError(tx.error, 'Reading audio blob was aborted.'));
    } catch (err) {
      reject(toStorageError(err, 'Failed to read audio blob from device.'));
    }
  });
}

export async function clearAllStoredTracks(): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction([TRACKS_STORE, BLOBS_STORE], 'readwrite');
      tx.objectStore(TRACKS_STORE).clear();
      tx.objectStore(BLOBS_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(toStorageError(tx.error, 'Failed to clear offline library.'));
      tx.onabort = () =>
        reject(toStorageError(tx.error, 'Clearing offline library was aborted.'));
    } catch (err) {
      reject(toStorageError(err, 'Failed to clear offline library.'));
    }
  });
}

export async function getOnlineCacheValue<T>(key: string): Promise<T | undefined> {
  try {
    const db = await openDatabase();
    return await new Promise((resolve) => {
      try {
        if (!db.objectStoreNames.contains(ONLINE_CACHE_STORE)) {
          resolve(undefined);
          return;
        }
        const tx = db.transaction(ONLINE_CACHE_STORE, 'readonly');
        const req = tx.objectStore(ONLINE_CACHE_STORE).get(key);
        req.onsuccess = () => resolve(req.result as T | undefined);
        req.onerror = () => resolve(undefined);
        tx.onabort = () => resolve(undefined);
      } catch {
        resolve(undefined);
      }
    });
  } catch {
    return undefined;
  }
}

export async function setOnlineCacheValue<T>(key: string, value: T): Promise<void> {
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve) => {
      try {
        if (!db.objectStoreNames.contains(ONLINE_CACHE_STORE)) {
          resolve();
          return;
        }
        const tx = db.transaction(ONLINE_CACHE_STORE, 'readwrite');
        tx.objectStore(ONLINE_CACHE_STORE).put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  } catch {
    // Ignore cache persistence failures when storage is unavailable
  }
}

export interface PersistentLyricsRecord {
  key: string;
  title: string;
  artist: string;
  duration: number;
  lyricsRaw: string;
  lyricsSource: 'ttml' | 'lrc' | 'manual' | 'embedded';
  lyricsOffsetMs?: number;
  syncedLyrics?: LyricLine[];
  rawLyricFile?: string;
  updatedAt: number;
}

export function buildNormalizedLyricsKey(
  title: string,
  artist: string,
  duration?: number,
): string {
  const t = (title || '').toLowerCase().trim();
  const a = (artist || '').toLowerCase().trim();
  const d = Math.round(
    typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : 0,
  );
  return `lyrics_final_v3:${t}_${a}_${d}`;
}

export async function wipeLegacyLyricsCache(): Promise<void> {
  const WIPE_KEY = 'lyrics_final_wiped_v3';
  try {
    if (typeof localStorage !== 'undefined' && localStorage.getItem(WIPE_KEY) === 'true') {
      return;
    }

    const db = await openDatabase();
    await new Promise<void>((resolve) => {
      try {
        const stores = [ONLINE_CACHE_STORE];
        if (db.objectStoreNames.contains(LYRICS_CACHE_STORE)) {
          stores.push(LYRICS_CACHE_STORE);
        }
        const tx = db.transaction(stores, 'readwrite');
        if (db.objectStoreNames.contains(LYRICS_CACHE_STORE)) {
          tx.objectStore(LYRICS_CACHE_STORE).clear();
        }
        tx.objectStore(ONLINE_CACHE_STORE).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });

    // Also clear previously saved online lyrics on tracks in TRACKS_STORE so wrong matches are gone
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction([TRACKS_STORE], 'readwrite');
        const store = tx.objectStore(TRACKS_STORE);
        const req = store.getAll();
        req.onsuccess = () => {
          const tracks = req.result as StoredTrackRecord[];
          if (Array.isArray(tracks)) {
            for (const t of tracks) {
              if (t.lyricsSource === 'ttml' || t.lyricsSource === 'lrc' || (t.lyricsRaw && !t.lyricsSource)) {
                t.lyricsRaw = undefined;
                t.syncedLyrics = undefined;
                t.lyricsSource = undefined;
                store.put(t);
              }
            }
          }
          resolve();
        };
        req.onerror = () => resolve();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });

    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(WIPE_KEY, 'true');
    }
  } catch (err) {
    console.warn('[Storage] wipeLegacyLyricsCache error:', err);
  }
}

async function readFromObjectStore<T>(storeName: string, key: string): Promise<T | undefined> {
  try {
    const db = await openDatabase();
    if (!db.objectStoreNames.contains(storeName)) return undefined;
    return await new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).get(key);
        req.onsuccess = () => resolve(req.result as T | undefined);
        req.onerror = () => resolve(undefined);
        tx.onabort = () => resolve(undefined);
      } catch {
        resolve(undefined);
      }
    });
  } catch {
    return undefined;
  }
}

function finalizePersistentLyricsRecord(
  record: PersistentLyricsRecord,
  fallbackDuration?: number,
): PersistentLyricsRecord {
  const dur = record.duration > 0 ? record.duration : fallbackDuration;
  let syncedLyrics = record.syncedLyrics;
  let lyricsRaw = record.lyricsRaw;
  let lyricsSource = record.lyricsSource;

  if (lyricsRaw && (isTtmlText(lyricsRaw) || !syncedLyrics || syncedLyrics.length === 0)) {
    const parsed = detectAndParseLyrics(lyricsRaw, dur);
    if (parsed.syncedLyrics && parsed.syncedLyrics.length > 0) {
      syncedLyrics = parsed.syncedLyrics;
      lyricsRaw = parsed.lyricsRaw ?? lyricsRaw;
      if (parsed.format === 'ttml' || parsed.format === 'lrc') {
        lyricsSource = parsed.format;
      }
    }
  } else if (syncedLyrics && syncedLyrics.length > 0) {
    syncedLyrics = syncedLyrics.map((line, idx, arr) => {
      const startTime =
        typeof line.startTime === 'number' && Number.isFinite(line.startTime)
          ? line.startTime > 36000 && (!dur || dur <= 36000)
            ? line.startTime / 1000
            : line.startTime
          : line.timeMs / 1000;
      const nextLine = arr[idx + 1];
      const nextStartTime = nextLine
        ? typeof nextLine.startTime === 'number' && Number.isFinite(nextLine.startTime)
          ? nextLine.startTime > 36000 && (!dur || dur <= 36000)
            ? nextLine.startTime / 1000
            : nextLine.startTime
          : nextLine.timeMs / 1000
        : undefined;
      const rawEnd =
        typeof line.endTime === 'number' && Number.isFinite(line.endTime)
          ? line.endTime > 36000 && (!dur || dur <= 36000)
            ? line.endTime / 1000
            : line.endTime
          : line.endMs !== undefined
            ? line.endMs / 1000
            : undefined;
      const endTime =
        rawEnd !== undefined && rawEnd > startTime
          ? rawEnd
          : nextStartTime !== undefined && nextStartTime > startTime
            ? nextStartTime
            : undefined;
      return {
        ...line,
        startTime,
        endTime,
      };
    });
  }

  return {
    ...record,
    lyricsRaw,
    lyricsSource,
    syncedLyrics,
  };
}

export async function getPersistentLyrics(
  title: string,
  artist: string,
  duration?: number,
): Promise<PersistentLyricsRecord | undefined> {
  const d = Math.round(
    typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : 0,
  );
  const primaryKey = buildNormalizedLyricsKey(title, artist, d);

  // 1. Check primary key in dedicated LYRICS_CACHE_STORE
  let record = await readFromObjectStore<PersistentLyricsRecord>(LYRICS_CACHE_STORE, primaryKey);
  if (record?.lyricsRaw) return finalizePersistentLyricsRecord(record, d);

  // 2. Resilient check with +/- 1-2 second duration drift
  if (d > 0) {
    for (const altD of [d - 1, d + 1, d - 2, d + 2]) {
      if (altD > 0) {
        const altKey = buildNormalizedLyricsKey(title, artist, altD);
        record = await readFromObjectStore<PersistentLyricsRecord>(LYRICS_CACHE_STORE, altKey);
        if (record?.lyricsRaw) return finalizePersistentLyricsRecord(record, d);
      }
    }
  }

  // 3. Check fallback zero-duration key
  const zeroKey = buildNormalizedLyricsKey(title, artist, 0);
  record = await readFromObjectStore<PersistentLyricsRecord>(LYRICS_CACHE_STORE, zeroKey);
  if (record?.lyricsRaw) return finalizePersistentLyricsRecord(record, d);

  // 4. Fallback: check ONLINE_CACHE_STORE
  const onlineRecord = await readFromObjectStore<{
    lyricsText?: string;
    lyricsFormat?: string;
    rawLyricFile?: string;
    lyricsOffsetMs?: number;
  }>(ONLINE_CACHE_STORE, primaryKey);
  if (onlineRecord?.lyricsText) {
    const parsed = detectAndParseLyrics(onlineRecord.lyricsText, d);
    return {
      key: primaryKey,
      title: title.trim(),
      artist: artist.trim(),
      duration: d,
      lyricsRaw: parsed.lyricsRaw ?? onlineRecord.lyricsText,
      lyricsSource: (parsed.format === 'lrc' ? 'lrc' : onlineRecord.lyricsFormat === 'lrc' ? 'lrc' : 'ttml') as 'lrc' | 'ttml',
      syncedLyrics: parsed.syncedLyrics,
      rawLyricFile: onlineRecord.rawLyricFile,
      lyricsOffsetMs: onlineRecord.lyricsOffsetMs,
      updatedAt: Date.now(),
    };
  }

  return undefined;
}

export async function savePersistentLyrics(params: {
  title: string;
  artist: string;
  duration?: number;
  lyricsRaw: string;
  lyricsSource: 'ttml' | 'lrc' | 'manual' | 'embedded';
  lyricsOffsetMs?: number;
  syncedLyrics?: LyricLine[];
  rawLyricFile?: string;
}): Promise<void> {
  const trimmed = params.lyricsRaw.trim();
  const d = Math.round(
    typeof params.duration === 'number' && Number.isFinite(params.duration) && params.duration > 0
      ? params.duration
      : 0,
  );
  const key = buildNormalizedLyricsKey(params.title, params.artist, d);

  if (!trimmed) {
    await deletePersistentLyrics(params.title, params.artist, d);
    return;
  }

  let synced = params.syncedLyrics;
  if (!synced || synced.length === 0) {
    const parsed = detectAndParseLyrics(params.lyricsRaw, d);
    synced = parsed.syncedLyrics;
  }

  const record: PersistentLyricsRecord = {
    key,
    title: params.title.trim(),
    artist: params.artist.trim(),
    duration: d,
    lyricsRaw: params.lyricsRaw,
    lyricsSource: params.lyricsSource,
    lyricsOffsetMs: params.lyricsOffsetMs,
    syncedLyrics: synced,
    rawLyricFile: params.rawLyricFile,
    updatedAt: Date.now(),
  };

  try {
    const db = await openDatabase();
    await new Promise<void>((resolve) => {
      try {
        const stores = [ONLINE_CACHE_STORE];
        if (db.objectStoreNames.contains(LYRICS_CACHE_STORE)) {
          stores.push(LYRICS_CACHE_STORE);
        }
        const tx = db.transaction(stores, 'readwrite');
        if (db.objectStoreNames.contains(LYRICS_CACHE_STORE)) {
          tx.objectStore(LYRICS_CACHE_STORE).put(record, key);
        }
        tx.objectStore(ONLINE_CACHE_STORE).put(
          {
            rawLyricFile: params.rawLyricFile || key,
            lyricsText: params.lyricsRaw,
            lyricsFormat: params.lyricsSource === 'lrc' ? 'lrc' : 'ttml',
            duration: d,
            lyricsOffsetMs: params.lyricsOffsetMs,
            fetchedAt: Date.now(),
          },
          key,
        );
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  } catch {
    // Ignore storage failure
  }
}

export async function deletePersistentLyrics(
  title: string,
  artist: string,
  duration?: number,
): Promise<void> {
  const d = Math.round(
    typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : 0,
  );
  const key = buildNormalizedLyricsKey(title, artist, d);
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve) => {
      try {
        const stores = [ONLINE_CACHE_STORE];
        if (db.objectStoreNames.contains(LYRICS_CACHE_STORE)) {
          stores.push(LYRICS_CACHE_STORE);
        }
        const tx = db.transaction(stores, 'readwrite');
        if (db.objectStoreNames.contains(LYRICS_CACHE_STORE)) {
          tx.objectStore(LYRICS_CACHE_STORE).delete(key);
        }
        tx.objectStore(ONLINE_CACHE_STORE).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  } catch {
    // Ignore
  }
}

export async function updatePersistentLyricsOffset(
  title: string,
  artist: string,
  duration: number | undefined,
  lyricsOffsetMs: number,
): Promise<void> {
  const existing = await getPersistentLyrics(title, artist, duration);
  if (existing?.lyricsRaw) {
    await savePersistentLyrics({
      title: existing.title,
      artist: existing.artist,
      duration: existing.duration,
      lyricsRaw: existing.lyricsRaw,
      lyricsSource: existing.lyricsSource,
      lyricsOffsetMs,
      syncedLyrics: existing.syncedLyrics,
      rawLyricFile: existing.rawLyricFile,
    });
  }
}

export interface PlayerPreferences {
  eqEnabled: boolean;
  eqGains: EqBandGains;
  eqPresetId: string;
  shuffle: boolean;
  lastTrackId?: string;
  gaplessPlayback: boolean;
  crossfadeSeconds: number;
  skipIntervalSeconds: number;
  lyricsOffsetMs: number;
  wordSyncEnabled: boolean;
}

const PREFS_KEY = 'tone_player_prefs_v1';
const DEFAULT_EQ_GAINS: EqBandGains = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

function clampEqGain(val: unknown): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return 0;
  return Math.max(-12, Math.min(12, Math.round(val * 2) / 2));
}

function normalizeEqGains(raw: unknown): EqBandGains {
  if (!Array.isArray(raw)) return [...DEFAULT_EQ_GAINS] as EqBandGains;
  if (raw.length === 10) {
    return raw.map(clampEqGain) as EqBandGains;
  }
  if (raw.length === 5) {
    const g = raw.map(clampEqGain);
    return [
      g[0],
      g[0],
      Math.round(((g[0] + g[1]) / 2) * 2) / 2,
      g[1],
      Math.round(((g[1] + g[2]) / 2) * 2) / 2,
      g[2],
      Math.round(((g[2] + g[3]) / 2) * 2) / 2,
      g[3],
      Math.round(((g[3] + g[4]) / 2) * 2) / 2,
      g[4],
    ];
  }
  return [...DEFAULT_EQ_GAINS] as EqBandGains;
}

export function loadPreferences(): PlayerPreferences {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PlayerPreferences>;
      return {
        eqEnabled: parsed.eqEnabled ?? true,
        eqGains: normalizeEqGains(parsed.eqGains),
        eqPresetId: parsed.eqPresetId ?? 'flat',
        shuffle: parsed.shuffle ?? false,
        lastTrackId: parsed.lastTrackId,
        gaplessPlayback: parsed.gaplessPlayback ?? true,
        crossfadeSeconds:
          typeof parsed.crossfadeSeconds === 'number' ? parsed.crossfadeSeconds : 0,
        skipIntervalSeconds:
          typeof parsed.skipIntervalSeconds === 'number' ? parsed.skipIntervalSeconds : 10,
        lyricsOffsetMs:
          typeof parsed.lyricsOffsetMs === 'number' ? parsed.lyricsOffsetMs : 0,
        wordSyncEnabled: parsed.wordSyncEnabled ?? true,
      };
    }
  } catch {
    // Ignore storage read errors
  }
  return {
    eqEnabled: true,
    eqGains: [...DEFAULT_EQ_GAINS] as EqBandGains,
    eqPresetId: 'flat',
    shuffle: false,
    gaplessPlayback: true,
    crossfadeSeconds: 0,
    skipIntervalSeconds: 10,
    lyricsOffsetMs: 0,
    wordSyncEnabled: true,
  };
}

export function savePreferences(prefs: PlayerPreferences): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors
  }
}
