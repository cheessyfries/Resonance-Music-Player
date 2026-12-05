import type { EqBandGains, StoredTrackRecord, Track } from '../types/audio';
import { detectAndParseLyrics, isTtmlText, resolveAudioMimeType } from './audioMetadata';

const DB_NAME = 'tone_offline_audio_db';
const DB_VERSION = 1;
const TRACKS_STORE = 'tracks';
const BLOBS_STORE = 'audioBlobs';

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

  // Refresh TTML parse cleanly so older stored records benefit from parser fixes
  let syncedLyrics = rest.syncedLyrics;
  let lyricsRaw = rest.lyricsRaw;
  if (lyricsRaw && isTtmlText(lyricsRaw)) {
    const reparsed = detectAndParseLyrics(lyricsRaw);
    if (reparsed.syncedLyrics && reparsed.syncedLyrics.length > 0) {
      syncedLyrics = reparsed.syncedLyrics;
      lyricsRaw = reparsed.lyricsRaw ?? lyricsRaw;
    }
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
