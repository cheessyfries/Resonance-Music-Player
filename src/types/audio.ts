export type TabId = 'library' | 'favorites' | 'playing' | 'settings';

export interface LyricWordSpan {
  startTime: number; // seconds
  endTime?: number; // seconds
  timeMs: number;
  endMs?: number;
  text: string;
}

export interface LyricLine {
  startTime: number; // seconds
  endTime?: number; // seconds
  timeMs: number;
  endMs?: number;
  text: string;
  words?: LyricWordSpan[];
  stanzaBreakBefore?: boolean;
  isBackground?: boolean;
}

export interface Track {
  id: string;
  fileName: string;
  title: string;
  artist: string;
  albumArtist?: string;
  album: string;
  trackNumber?: number;
  duration: number; // seconds
  format: string; // e.g., 'FLAC', 'MP3', 'M4A', 'WAV', 'AIFF', 'OGG', 'OPUS', 'STREAM'
  bitrateKbps: number;
  sampleRate?: number;
  bitDepth?: number;
  fileSize: number;
  artworkUrl?: string; // ObjectURL hydrated from artworkBlob in IndexedDB or remote module URL
  lyricsRaw?: string;
  syncedLyrics?: LyricLine[];
  lyricsSource?: 'embedded' | 'lrc' | 'ttml' | 'manual';
  lyricsOffsetMs?: number;
  appleTrackId?: string;
  isFavorite: boolean;
  addedAt: number;
  lastPlayedAt?: number;
  playCount: number;
}

export interface StoredTrackRecord extends Omit<Track, 'artworkUrl'> {
  artworkBlob?: Blob;
  artworkDataUrl?: string;
}

export interface AlbumGroup {
  key: string;
  name: string;
  artist: string;
  artworkUrl?: string;
  tracks: Track[];
}

export type EqBandGains = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export interface EqPreset {
  id: string;
  name: string;
  gains: EqBandGains;
}

export const EQ_FREQUENCIES = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;
export const EQ_BAND_LABELS = ['32', '64', '125', '250', '500', '1k', '2k', '4k', '8k', '16k'] as const;

export const EQ_PRESETS: EqPreset[] = [
  { id: 'flat', name: 'Flat', gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { id: 'bass', name: 'Bass', gains: [6, 5, 4, 2, 0, 0, -1, -1, 0, 0] },
  { id: 'vocal', name: 'Vocal', gains: [-3, -2, -1, 0, 2, 4, 4, 3, 1, 0] },
  { id: 'acoustic', name: 'Acoustic', gains: [3, 2, 1, 1, 2, 1, 2, 3, 2, 1] },
  { id: 'electronic', name: 'Electronic', gains: [5, 4, 2, 0, -1, -1, 1, 2, 4, 4] },
  { id: 'late-night', name: 'Late Night', gains: [-4, -2, 0, 2, 3, 3, 2, 1, -2, -3] },
];
