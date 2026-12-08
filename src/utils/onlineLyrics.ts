import type { LyricLine } from '../types/audio';
import { detectAndParseLyrics, isTtmlText } from './audioMetadata';
import { getOnlineCacheValue, setOnlineCacheValue } from './storage';

export const LRCLIB_GET_URL = 'https://lrclib.net/api/get';
export const LRCLIB_SEARCH_URL = 'https://lrclib.net/api/search';
export const BETTERLYRICS_GET_URL = 'https://api.betterlyrics.org/getLyrics';
export const PAXSENIX_GET_URL = 'https://lyrics.paxsenix.org/apple-music/lyrics';
export const UNISON_SEARCH_URL = 'https://unison.betterlyrics.org/lyrics/search';
export const UNISON_GET_URL = 'https://unison.betterlyrics.org/lyrics';

const FETCH_TIMEOUT_MS = 8500;
const CACHE_PREFIX = 'lyrics_all_v1:';

export type OnlineLyricSource = 'betterlyrics' | 'unison' | 'paxsenix' | 'lrclib';

export interface OnlineTtmlCandidate {
  id: string;
  source: OnlineLyricSource;
  platformId?: string;
  rawLyricFile: string;
  title: string;
  artists: string[];
  album?: string;
  duration?: number;
  durationDiffSec?: number;
  matchType: 'title+artist+duration' | 'title+artist' | 'title-only' | 'query';
  trackExplicitness?: 'explicit' | 'cleaned' | 'notExplicit' | string;
  hasWordSync?: boolean;
  isSynced?: boolean;
  score: number;
  inlineTtml?: string;
  inlineLrcOrPlain?: string;
}

interface CachedLyricsRecord {
  rawLyricFile: string;
  lyricsText: string;
  source: OnlineLyricSource;
  hasWordSync: boolean;
  cachedAt: number;
}

export interface OnlineTtmlSearchResult {
  status: 'ok' | 'offline' | 'error';
  matches: OnlineTtmlCandidate[];
  statusMessage: string;
  errors: string[];
}

export interface OnlineTtmlFetchResult {
  status: 'found' | 'offline' | 'error';
  lyricsRaw?: string;
  syncedLyrics?: LyricLine[];
  lyricsFormat?: 'ttml' | 'lrc' | 'plain';
  rawLyricFile: string;
  fromCache?: boolean;
  message: string;
  errorDetail?: string;
}

interface CapacitorHttpPlugin {
  get?: (options: {
    url: string;
    headers?: Record<string, string>;
  }) => Promise<{ status: number; data: unknown }>;
  request?: (options: {
    method: string;
    url: string;
    headers?: Record<string, string>;
  }) => Promise<{ status: number; data: unknown }>;
}

function getCapacitorHttp(): CapacitorHttpPlugin | undefined {
  if (typeof window === 'undefined') return undefined;
  const win = window as unknown as {
    Capacitor?: {
      Plugins?: {
        CapacitorHttp?: CapacitorHttpPlugin;
      };
    };
  };
  return win.Capacitor?.Plugins?.CapacitorHttp;
}

function isWebHttpHost(): boolean {
  if (typeof window === 'undefined') return false;
  const p = window.location?.protocol;
  return p === 'http:' || p === 'https:';
}

/**
 * Universal network request wrapper supporting CapacitorHttp natively on iOS/Android.
 */
export async function fetchJsonResponse<T = unknown>(
  url: string,
  options: { timeoutMs?: number; forceRefresh?: boolean; headers?: Record<string, string> } = {},
): Promise<{ status: number; ok: boolean; data: T | null; rawText: string }> {
  const timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS;
  const headers = {
    Accept: 'application/json, text/xml, application/ttml+xml, text/plain, */*',
    ...(options.headers ?? {}),
  };

  const capHttp = getCapacitorHttp();
  if (capHttp && /^https?:\/\//i.test(url)) {
    const capCall = capHttp.get
      ? capHttp.get({ url, headers })
      : capHttp.request?.({ method: 'GET', url, headers });

    if (capCall) {
      let timerId: ReturnType<typeof globalThis.setTimeout> | undefined;
      try {
        const res = await Promise.race([
          capCall,
          new Promise<never>((_, reject) => {
            timerId = globalThis.setTimeout(
              () => reject(new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`)),
              timeoutMs,
            );
          }),
        ]);
        const status = typeof res.status === 'number' ? res.status : 0;
        let rawText = '';
        let data: T | null = null;
        if (typeof res.data === 'string') {
          rawText = res.data;
          try {
            data = res.data ? (JSON.parse(res.data) as T) : null;
          } catch {
            data = null;
          }
        } else if (res.data !== null && res.data !== undefined) {
          data = res.data as T;
          try {
            rawText = JSON.stringify(res.data);
          } catch {
            rawText = String(res.data);
          }
        }
        return {
          status,
          ok: status >= 200 && status < 300,
          data,
          rawText,
        };
      } finally {
        if (timerId !== undefined) globalThis.clearTimeout(timerId);
      }
    }
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller
    ? globalThis.setTimeout(() => controller.abort(), timeoutMs)
    : undefined;

  try {
    const response = await fetch(url, {
      cache: options.forceRefresh ? 'no-cache' : 'default',
      headers,
      signal: controller?.signal,
    });
    const rawText = await response.text();
    let data: T | null = null;
    try {
      data = rawText ? (JSON.parse(rawText) as T) : null;
    } catch {
      data = null;
    }
    return {
      status: response.status,
      ok: response.ok,
      data,
      rawText,
    };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`);
    }
    throw err;
  } finally {
    if (timer !== undefined) {
      globalThis.clearTimeout(timer);
    }
  }
}

// Backward-compatibility alias
export const fetchRawResponse = fetchJsonResponse;

export function cleanTrackTitle(title: string): string {
  if (!title) return '';
  return title
    .replace(/\s*[\(\[\uFF08\u3010][^\)\]\uFF09\u3011]*(?:feat\.?|ft\.?|featuring|with|remaster|explicit|clean|deluxe|version|edit|live|mono|stereo)[^\)\]\uFF09\u3011]*[\)\]\uFF09\u3011]/gi, ' ')
    .replace(/\s+-\s+(?:remaster(?:ed)?(?:\s+\d{4})?|single(?:\s+version)?|album\s+version|live(?:\s+at\s+.+)?|radio\s+edit|explicit|clean|instrumental|deluxe).*$/i, ' ')
    .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.+$/i, ' ')
    .replace(/\b(?:explicit|clean|deluxe|remaster(?:ed)?)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanArtistName(artist: string): string {
  if (!artist) return '';
  const cleaned = artist
    .replace(/\s*[\(\[]\s*(?:feat\.?|ft\.?|featuring|with)\b[^\)\]]*[\)\]]/gi, '')
    .trim();
  const split = cleaned.split(/\s*(?:,|;|\/|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bwith\b|\band\b|&)\s*/i);
  return (split[0] || cleaned).trim();
}

export function normalizeLyricQueryString(input: string, stripBrackets = true): string {
  let s = input
    .normalize('NFKC')
    .replace(/[\u2018\u2019\u02BC`]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

  if (stripBrackets) {
    s = s.replace(/\s*[\(\[\uFF08\u3010][^\)\]\uFF09\u3011]*[\)\]\uFF09\u3011]/g, ' ');
    s = s.replace(
      /\s+-\s+(?:remaster(?:ed)?(?:\s+\d{4})?|single(?:\s+version)?|album\s+version|live(?:\s+at\s+.+)?|radio\s+edit|explicit|clean|instrumental|acoustic).*$/i,
      ' ',
    );
    s = s.replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.+$/i, ' ');
  }

  return s
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .replace(/'/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Evaluates match quality between candidate song title and target track title.
 * Returns score 0-100 (>= 80 is accepted).
 */
export function scoreTitleMatch(candidateTitle: string, targetTitle: string): number {
  if (!candidateTitle || !targetTitle) return 0;

  const cRaw = normalizeLyricQueryString(candidateTitle, false);
  const tRaw = normalizeLyricQueryString(targetTitle, false);
  if (cRaw && tRaw && cRaw === tRaw) return 100;

  const cClean = normalizeLyricQueryString(cleanTrackTitle(candidateTitle), true);
  const tClean = normalizeLyricQueryString(cleanTrackTitle(targetTitle), true);
  if (!cClean || !tClean) return 0;

  if (cClean === tClean) return 100;

  const cBare = cClean.replace(/\s+/g, '');
  const tBare = tClean.replace(/\s+/g, '');
  if (cBare && tBare && cBare === tBare) return 100;

  if (tClean.length >= 3 && (cClean.startsWith(tClean) || cClean.endsWith(tClean))) {
    return 90;
  }

  const tTokens = tClean.split(/\s+/).filter((w) => w.length >= 2);
  const cTokens = cClean.split(/\s+/).filter((w) => w.length >= 2);
  if (tTokens.length > 0 && cTokens.length > 0) {
    const matchedTokens = tTokens.filter((token) => cTokens.includes(token));
    if (matchedTokens.length === tTokens.length) {
      if (tTokens.length >= 2 || (tTokens.length === 1 && tTokens[0].length >= 4 && cTokens.length <= 2)) {
        return 85;
      }
    }
  }

  return 0;
}

/**
 * Evaluates match quality between candidate artist and target track artist.
 * Returns score 0-100 (>= 80 is accepted).
 */
export function scoreArtistMatch(candidateArtist: string, targetArtist: string): number {
  if (!candidateArtist || !targetArtist) return 0;

  const cRaw = normalizeLyricQueryString(candidateArtist, false);
  const tRaw = normalizeLyricQueryString(targetArtist, false);
  if (cRaw && tRaw && cRaw === tRaw) return 100;

  const cClean = normalizeLyricQueryString(cleanArtistName(candidateArtist), true);
  const tClean = normalizeLyricQueryString(cleanArtistName(targetArtist), true);
  if (!cClean || !tClean) return 0;
  if (tClean === 'unknown artist' || tClean === 'unknown') return 80;

  if (cClean === tClean) return 100;
  if (cClean.includes(tClean) || tClean.includes(cClean)) return 90;

  const splitRegex = /\s*(?:,|;|\/|\band\b|&|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bwith\b|\bx\b)\s*/i;
  const tParts = targetArtist.split(splitRegex).map((p) => normalizeLyricQueryString(p, true)).filter(Boolean);
  const cParts = candidateArtist.split(splitRegex).map((p) => normalizeLyricQueryString(p, true)).filter(Boolean);

  for (const tp of tParts) {
    if (!tp || tp.length < 2) continue;
    for (const cp of cParts) {
      if (!cp || cp.length < 2) continue;
      if (tp === cp || cp.includes(tp) || tp.includes(cp)) {
        return 85;
      }
    }
  }

  return 0;
}

/**
 * Strict artist verification helper (score >= 80).
 */
export function isMatchingArtist(targetArtist: string, candidateArtist: string): boolean {
  return scoreArtistMatch(candidateArtist, targetArtist) >= 80;
}

function buildTrackCacheKey(title: string, artist: string, durationSec?: number): string {
  const t = normalizeLyricQueryString(title, true) || normalizeLyricQueryString(title, false);
  const a = normalizeLyricQueryString(artist, true) || normalizeLyricQueryString(artist, false);
  const d =
    typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0
      ? Math.round(durationSec)
      : 0;
  return `${CACHE_PREFIX}${t}::${a}::${d}`;
}

function buildFileCacheKey(cacheId: string): string {
  return `${CACHE_PREFIX}file:${cacheId}`;
}

function formatTtmlClockMs(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const mins = Math.floor(clamped / 60000);
  const secs = Math.floor((clamped % 60000) / 1000);
  const frac = clamped % 1000;
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}.${frac
    .toString()
    .padStart(3, '0')}`;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unquoteYamlString(raw: string): string {
  const s = raw.trim();
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    return s
      .slice(1, -1)
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\')
      .replace(/\\n/g, ' ');
  }
  return s;
}

/**
 * Converts LRCLIB word-synced `lyricsfile` YAML into W3C TTML XML.
 */
export function convertLrclibLyricsfileToTtml(yamlText: string): string | null {
  if (!yamlText || !yamlText.includes('lines:')) return null;
  const rawLines = yamlText.replace(/\r\n?/g, '\n').split('\n');
  const linesIdx = rawLines.findIndex((l) => l.trim() === 'lines:');
  if (linesIdx < 0) return null;

  interface YamlWord {
    text: string;
    startMs: number;
    endMs?: number;
  }
  interface YamlLine {
    text: string;
    startMs: number;
    endMs?: number;
    words: YamlWord[];
  }

  const parsedLines: YamlLine[] = [];
  let currentLine: YamlLine | null = null;
  let currentWord: YamlWord | null = null;
  let inWords = false;

  for (let i = linesIdx + 1; i < rawLines.length; i++) {
    const line = rawLines[i];
    if (!line.trim()) continue;

    const lineStartMatch = line.match(/^-\s+text:\s*(.*)$/);
    if (lineStartMatch) {
      if (currentWord && currentLine) {
        currentLine.words.push(currentWord);
        currentWord = null;
      }
      if (currentLine) {
        parsedLines.push(currentLine);
      }
      currentLine = {
        text: unquoteYamlString(lineStartMatch[1]),
        startMs: 0,
        words: [],
      };
      inWords = false;
      continue;
    }

    if (!currentLine) continue;

    if (line.trim() === 'words:') {
      inWords = true;
      continue;
    }

    if (inWords) {
      const wordTextMatch = line.match(/^\s{2,}-\s+text:\s*(.*)$/);
      if (wordTextMatch) {
        if (currentWord) currentLine.words.push(currentWord);
        currentWord = {
          text: unquoteYamlString(wordTextMatch[1]),
          startMs: currentLine.startMs,
        };
        continue;
      }
      const wordStartMatch = line.match(/^\s{4,}start_ms:\s*(\d+)/);
      if (wordStartMatch && currentWord) {
        currentWord.startMs = parseInt(wordStartMatch[1], 10);
        continue;
      }
      const wordEndMatch = line.match(/^\s{4,}end_ms:\s*(\d+)/);
      if (wordEndMatch && currentWord) {
        currentWord.endMs = parseInt(wordEndMatch[1], 10);
        continue;
      }
    }

    const lineStartMs = line.match(/^\s{2}start_ms:\s*(\d+)/);
    if (lineStartMs) {
      currentLine.startMs = parseInt(lineStartMs[1], 10);
      continue;
    }
    const lineEndMs = line.match(/^\s{2}end_ms:\s*(\d+)/);
    if (lineEndMs) {
      currentLine.endMs = parseInt(lineEndMs[1], 10);
    }
  }

  if (currentWord && currentLine) {
    currentLine.words.push(currentWord);
  }
  if (currentLine) {
    parsedLines.push(currentLine);
  }

  if (parsedLines.length === 0) return null;

  const pNodes = parsedLines
    .map((line, lIdx) => {
      const nextLineStart = parsedLines[lIdx + 1]?.startMs;
      const lineEnd = line.endMs ?? nextLineStart ?? line.startMs + 3000;
      const beginAttr = formatTtmlClockMs(line.startMs);
      const endAttr = formatTtmlClockMs(Math.max(line.startMs, lineEnd));

      if (line.words.length > 0) {
        const spans = line.words
          .map((w, wIdx) => {
            const nextWStart = line.words[wIdx + 1]?.startMs;
            const wEnd = w.endMs ?? nextWStart ?? lineEnd;
            return `<span begin="${formatTtmlClockMs(w.startMs)}" end="${formatTtmlClockMs(Math.max(w.startMs, wEnd))}">${escapeXml(w.text)}</span>`;
          })
          .join('');
        return `<p begin="${beginAttr}" end="${endAttr}">${spans}</p>`;
      }
      return `<p begin="${beginAttr}" end="${endAttr}">${escapeXml(line.text)}</p>`;
    })
    .join('');

  return `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata"><body><div>${pNodes}</div></body></tt>`;
}

interface PaxsenixWordItem {
  text?: string;
  timestamp?: number;
  endtime?: number;
}

interface PaxsenixLineItem {
  timestamp?: number;
  endtime?: number;
  background?: boolean;
  text?: PaxsenixWordItem[] | string;
}

export function buildTtmlFromPaxsenixContent(lines: PaxsenixLineItem[]): string | null {
  if (!Array.isArray(lines) || lines.length === 0) return null;

  const pNodes: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const words = Array.isArray(line.text) ? line.text : [];
    const plainLineText = typeof line.text === 'string' ? line.text.trim() : '';

    const startMs =
      typeof line.timestamp === 'number' && Number.isFinite(line.timestamp)
        ? line.timestamp
        : words[0]?.timestamp;
    if (typeof startMs !== 'number' || !Number.isFinite(startMs)) continue;

    const nextLineStart = lines[i + 1]?.timestamp;
    const endMs =
      typeof line.endtime === 'number' && Number.isFinite(line.endtime)
        ? line.endtime
        : typeof nextLineStart === 'number' && nextLineStart > startMs
          ? nextLineStart
          : startMs + 3000;

    const roleAttr = line.background ? ' ttm:role="x-bg"' : '';

    if (words.length > 0) {
      const spans = words
        .map((w, wIdx) => {
          const wText = w.text ?? '';
          if (!wText) return '';
          const wStart =
            typeof w.timestamp === 'number' && Number.isFinite(w.timestamp) ? w.timestamp : startMs;
          const nextWStart = words[wIdx + 1]?.timestamp;
          const wEnd =
            typeof w.endtime === 'number' && Number.isFinite(w.endtime)
              ? w.endtime
              : typeof nextWStart === 'number' && nextWStart > wStart
                ? nextWStart
                : endMs;
          const spacer = wIdx < words.length - 1 && !/\s$/.test(wText) ? ' ' : '';
          return `<span begin="${formatTtmlClockMs(wStart)}" end="${formatTtmlClockMs(Math.max(wStart, wEnd))}">${escapeXml(wText + spacer)}</span>`;
        })
        .filter(Boolean)
        .join('');

      if (spans) {
        pNodes.push(
          `<p begin="${formatTtmlClockMs(startMs)}" end="${formatTtmlClockMs(Math.max(startMs, endMs))}"${roleAttr}>${spans}</p>`,
        );
      }
    } else if (plainLineText) {
      pNodes.push(
        `<p begin="${formatTtmlClockMs(startMs)}" end="${formatTtmlClockMs(Math.max(startMs, endMs))}"${roleAttr}>${escapeXml(plainLineText)}</p>`,
      );
    }
  }

  if (pNodes.length === 0) return null;
  return `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" itunes:timing="Word"><body><div>${pNodes.join('')}</div></body></tt>`;
}

function extractTtmlXml(rawText: string, data: unknown): string | null {
  const trimmed = (rawText || '').replace(/^\uFEFF/, '').trim();
  if (
    !trimmed.startsWith('{') &&
    !trimmed.startsWith('[') &&
    (trimmed.includes('<tt') || trimmed.includes('begin=')) &&
    isTtmlText(trimmed)
  ) {
    return trimmed;
  }

  let json: Record<string, unknown> | null =
    data && typeof data === 'object' && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : null;

  if (!json && trimmed && (trimmed.startsWith('{') || trimmed.startsWith('['))) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        return buildTtmlFromPaxsenixContent(parsed as PaxsenixLineItem[]);
      }
      if (parsed && typeof parsed === 'object') {
        json = parsed as Record<string, unknown>;
      }
    } catch {
      // not JSON
    }
  }

  if (!json) return null;

  const dataObj =
    json.data && typeof json.data === 'object' && !Array.isArray(json.data)
      ? (json.data as Record<string, unknown>)
      : null;

  const candidates = [
    json.ttml,
    dataObj?.ttml,
    json.ttmlContent,
    dataObj?.ttmlContent,
    typeof json.lyrics === 'string' ? json.lyrics : undefined,
    typeof dataObj?.lyrics === 'string' ? dataObj.lyrics : undefined,
    typeof json.content === 'string' ? json.content : undefined,
    typeof dataObj?.content === 'string' ? dataObj.content : undefined,
  ];

  for (const c of candidates) {
    if (typeof c === 'string') {
      const cTrim = c.trim();
      if ((cTrim.includes('<tt') || cTrim.includes('begin=')) && isTtmlText(cTrim)) {
        return cTrim;
      }
    }
  }

  if (Array.isArray(json.content)) {
    return buildTtmlFromPaxsenixContent(json.content as PaxsenixLineItem[]);
  }
  if (Array.isArray(dataObj?.content)) {
    return buildTtmlFromPaxsenixContent(dataObj.content as PaxsenixLineItem[]);
  }
  if (Array.isArray(json.data)) {
    return buildTtmlFromPaxsenixContent(json.data as PaxsenixLineItem[]);
  }

  return null;
}

interface ItunesTrack {
  trackId: number;
  trackName: string;
  artistName: string;
  collectionName?: string;
  trackTimeMillis?: number;
  trackExplicitness?: 'explicit' | 'cleaned' | 'notExplicit' | string;
  explicit?: boolean;
}

interface LrclibItem {
  id: number;
  name?: string;
  trackName?: string;
  artistName?: string;
  albumName?: string;
  duration?: number;
  hasWordSync?: boolean;
  plainLyrics?: string;
  syncedLyrics?: string;
  lyricsfile?: string;
}

interface UnisonSearchResultItem {
  id: number;
  song: string;
  artist: string;
  album?: string;
  duration?: number;
  format?: string;
  syncType?: 'richsync' | 'linesync' | 'plain' | string;
  score?: number;
}

/**
 * Step 1: Query Apple Music metadata via iTunes Search API.
 * Strict artist and title check: Never allow tracks from a different artist or with a non-matching title.
 */
async function resolveAppleMusicTracks(
  cleanTitle: string,
  cleanArtist: string,
  customQuery?: string,
): Promise<ItunesTrack[]> {
  const searchTerm = customQuery?.trim()
    ? customQuery.trim()
    : [cleanTitle, cleanArtist].filter(Boolean).join(' ');

  if (!searchTerm) return [];

  const url = `https://itunes.apple.com/search?term=${encodeURIComponent(searchTerm)}&entity=song&country=us&limit=10`;
  const res = await fetchJsonResponse<{ results?: ItunesTrack[] }>(url);
  if (!res.ok || !Array.isArray(res.data?.results)) {
    return [];
  }

  const rawResults = res.data.results.filter((t) => t.trackId && t.trackName);

  // STRICT ARTIST & TITLE CHECK: Never bypass, even on manual query
  const filtered = rawResults.filter((item) => {
    if (!item.trackName || !item.artistName) return false;
    if (scoreArtistMatch(item.artistName, cleanArtist) < 80) return false;
    if (scoreTitleMatch(item.trackName, cleanTitle) < 80) return false;
    return true;
  });

  // Sort explicit first
  filtered.sort((a, b) => {
    const aExp = a.trackExplicitness === 'explicit' || a.explicit === true ? 1 : 0;
    const bExp = b.trackExplicitness === 'explicit' || b.explicit === true ? 1 : 0;
    return bExp - aExp;
  });

  return filtered;
}

/**
 * Query Paxsenix (lyrics.paxsenix.org) Apple Music TTML with strict title/artist filter.
 */
async function queryPaxsenixTracks(
  tracks: ItunesTrack[],
  targetDurationSec: number,
  cleanTitle: string,
  cleanArtist: string,
  isManualQuery: boolean,
): Promise<OnlineTtmlCandidate[]> {
  const candidates: OnlineTtmlCandidate[] = [];
  const topTracks = tracks.slice(0, 3);

  const tasks = topTracks.map(async (t) => {
    if (scoreArtistMatch(t.artistName, cleanArtist) < 80) return;
    if (scoreTitleMatch(t.trackName, cleanTitle) < 80) return;

    const trackId = String(t.trackId);
    const durationSec =
      typeof t.trackTimeMillis === 'number' && t.trackTimeMillis > 0
        ? Math.round(t.trackTimeMillis / 1000)
        : targetDurationSec;
    const isExplicit = t.trackExplicitness === 'explicit' || t.explicit === true;

    const endpoints = [
      `${PAXSENIX_GET_URL}?id=${encodeURIComponent(trackId)}&ttml=true&v=2`,
      `${PAXSENIX_GET_URL}?id=${encodeURIComponent(trackId)}&ttml=true`,
    ];

    if (isWebHttpHost() && !getCapacitorHttp()) {
      endpoints.push(
        `/api/lyrics/paxsenix?id=${encodeURIComponent(trackId)}&title=${encodeURIComponent(t.trackName)}&artist=${encodeURIComponent(t.artistName)}&duration=${durationSec}`,
      );
    }

    for (const url of endpoints) {
      try {
        const res = await fetchJsonResponse(url);
        if (res && res.ok) {
          const ttml = extractTtmlXml(res.rawText, res.data);
          if (ttml) {
            const parsed = detectAndParseLyrics(ttml, durationSec);
            if (parsed.syncedLyrics && parsed.syncedLyrics.length > 0) {
              const hasWordSync = /<span\b[^>]*\bbegin\s*=/i.test(ttml);
              const score = (hasWordSync ? 600 : 450) + (isExplicit ? 100 : 0);
              candidates.push({
                id: `paxsenix:${trackId}`,
                source: 'paxsenix',
                platformId: trackId,
                rawLyricFile: `paxsenix-${trackId}${hasWordSync ? '' : '-line'}.ttml`,
                title: t.trackName,
                artists: t.artistName ? [t.artistName] : [],
                album: t.collectionName,
                duration: durationSec > 0 ? durationSec : undefined,
                durationDiffSec:
                  targetDurationSec > 0
                    ? Math.abs(durationSec - targetDurationSec)
                    : undefined,
                matchType: isManualQuery ? 'query' : 'title+artist',
                trackExplicitness: isExplicit ? 'explicit' : t.trackExplicitness,
                hasWordSync,
                isSynced: true,
                score,
                inlineTtml: ttml,
              });
              break;
            }
          }
        }
      } catch {
        // Try next fallback endpoint
      }
    }
  });

  await Promise.allSettled(tasks);
  return candidates;
}

/**
 * Query BetterLyrics (api.betterlyrics.org/getLyrics) with all 4 exact parameters.
 */
async function queryBetterLyricsTracks(
  tracks: ItunesTrack[],
  targetDurationSec: number,
  cleanTitle: string,
  cleanArtist: string,
  isManualQuery: boolean,
): Promise<OnlineTtmlCandidate[]> {
  const candidates: OnlineTtmlCandidate[] = [];
  const topTracks = tracks.slice(0, 3);

  const tasks = topTracks.map(async (t) => {
    if (scoreArtistMatch(t.artistName, cleanArtist) < 80) return;
    if (scoreTitleMatch(t.trackName, cleanTitle) < 80) return;

    const durationSec =
      typeof t.trackTimeMillis === 'number' && t.trackTimeMillis > 0
        ? Math.round(t.trackTimeMillis / 1000)
        : targetDurationSec;
    const isExplicit = t.trackExplicitness === 'explicit' || t.explicit === true;

    const qs = new URLSearchParams({
      s: t.trackName,
      a: t.artistName,
      al: t.collectionName || '',
      d: String(durationSec),
    });

    const endpoints = [
      `${BETTERLYRICS_GET_URL}?${qs.toString()}`,
      `https://lyrics-api.boidu.dev/getLyrics?${qs.toString()}`,
    ];

    if (isWebHttpHost() && !getCapacitorHttp()) {
      endpoints.push(`/api/lyrics/boidu?${qs.toString()}`);
    }

    for (const url of endpoints) {
      try {
        const res = await fetchJsonResponse(url);
        if (res && res.ok) {
          const ttml = extractTtmlXml(res.rawText, res.data);
          if (ttml) {
            const parsed = detectAndParseLyrics(ttml, durationSec);
            if (parsed.syncedLyrics && parsed.syncedLyrics.length > 0) {
              const hasWordSync = /<span\b[^>]*\bbegin\s*=/i.test(ttml);
              const score = (hasWordSync ? 600 : 450) + (isExplicit ? 100 : 0);
              candidates.push({
                id: `betterlyrics:${t.trackId}`,
                source: 'betterlyrics',
                platformId: String(t.trackId),
                rawLyricFile: `betterlyrics-${t.trackId}${hasWordSync ? '' : '-line'}.ttml`,
                title: t.trackName,
                artists: t.artistName ? [t.artistName] : [],
                album: t.collectionName,
                duration: durationSec > 0 ? durationSec : undefined,
                durationDiffSec:
                  targetDurationSec > 0
                    ? Math.abs(durationSec - targetDurationSec)
                    : undefined,
                matchType: isManualQuery ? 'query' : 'title+artist',
                trackExplicitness: isExplicit ? 'explicit' : t.trackExplicitness,
                hasWordSync,
                isSynced: true,
                score,
                inlineTtml: ttml,
              });
              break;
            }
          }
        }
      } catch {
        // Try next fallback endpoint
      }
    }
  });

  await Promise.allSettled(tasks);
  return candidates;
}

/**
 * Query BetterLyrics Unison (unison.betterlyrics.org/lyrics/search)
 * for community-synced TTMLs for older album cuts.
 */
async function queryUnisonTracks(
  cleanTitle: string,
  cleanArtist: string,
  targetDurationSec: number,
  customQuery?: string,
): Promise<OnlineTtmlCandidate[]> {
  const candidates: OnlineTtmlCandidate[] = [];

  const searchParams = new URLSearchParams();
  searchParams.set('song', cleanTitle);
  searchParams.set('artist', cleanArtist);
  searchParams.set('s', cleanTitle);
  searchParams.set('a', cleanArtist);
  searchParams.set('q', customQuery?.trim() || `${cleanTitle} ${cleanArtist}`);

  const searchUrl = `${UNISON_SEARCH_URL}?${searchParams.toString()}`;

  try {
    const res = await fetchJsonResponse<{ success?: boolean; data?: UnisonSearchResultItem[] }>(
      searchUrl,
    );

    if (res.ok && Array.isArray(res.data?.data)) {
      const items = res.data.data;
      const matchingItems = items.filter((item) => {
        if (!item || typeof item.id !== 'number' || !item.song || !item.artist) return false;
        if (scoreArtistMatch(item.artist, cleanArtist) < 80) return false;
        if (scoreTitleMatch(item.song, cleanTitle) < 80) return false;
        return true;
      });

      const topItems = matchingItems.slice(0, 2);
      await Promise.allSettled(
        topItems.map(async (item) => {
          const lyricUrl = `${UNISON_GET_URL}/${item.id}`;
          const lyricRes = await fetchJsonResponse<{
            success?: boolean;
            data?: { lyrics?: string; ttml?: string; format?: string; syncType?: string };
          }>(lyricUrl);

          if (lyricRes.ok) {
            const ttml = extractTtmlXml(lyricRes.rawText, lyricRes.data);
            if (ttml) {
              const parsed = detectAndParseLyrics(ttml, item.duration || targetDurationSec);
              if (parsed.syncedLyrics && parsed.syncedLyrics.length > 0) {
                const hasWordSync =
                  item.syncType === 'richsync' || /<span\b[^>]*\bbegin\s*=/i.test(ttml);
                const score = hasWordSync ? 550 : 420;
                candidates.push({
                  id: `unison:${item.id}`,
                  source: 'unison',
                  platformId: String(item.id),
                  rawLyricFile: `unison-${item.id}${hasWordSync ? '' : '-line'}.ttml`,
                  title: item.song,
                  artists: item.artist ? [item.artist] : [],
                  album: item.album,
                  duration: item.duration,
                  durationDiffSec:
                    targetDurationSec > 0 && item.duration
                      ? Math.abs(item.duration - targetDurationSec)
                      : undefined,
                  matchType: customQuery?.trim() ? 'query' : 'title+artist',
                  hasWordSync,
                  isSynced: true,
                  score,
                  inlineTtml: ttml,
                });
              }
            }
          }
        }),
      );
    }
  } catch {
    // Unison search failure ignored gracefully
  }

  return candidates;
}

/**
 * Query LRCLIB as a reliable backup synced/plain lyrics provider.
 */
async function queryLrclibBackup(
  cleanTitle: string,
  cleanArtist: string,
  durationSec: number,
  customQuery?: string,
): Promise<OnlineTtmlCandidate[]> {
  const candidates: OnlineTtmlCandidate[] = [];
  const seenIds = new Set<number>();

  const processItem = (item: LrclibItem): void => {
    if (!item || typeof item.id !== 'number' || seenIds.has(item.id)) return;
    const title = (item.trackName || item.name || '').trim();
    const artist = (item.artistName || '').trim();
    if (!title || !artist) return;

    if (scoreArtistMatch(artist, cleanArtist) < 80) return;
    if (scoreTitleMatch(title, cleanTitle) < 80) return;

    seenIds.add(item.id);

    const ttmlFromWordSync =
      item.hasWordSync && item.lyricsfile
        ? convertLrclibLyricsfileToTtml(item.lyricsfile)
        : null;
    const syncedLrc = item.syncedLyrics?.trim();
    const plainText = item.plainLyrics?.trim();

    if (!ttmlFromWordSync && !syncedLrc && !plainText) return;

    const hasWordSync = Boolean(ttmlFromWordSync);
    const isSynced = Boolean(ttmlFromWordSync || syncedLrc);
    const score = hasWordSync ? 350 : isSynced ? 300 : 100;

    candidates.push({
      id: `lrclib:${item.id}`,
      source: 'lrclib',
      platformId: String(item.id),
      rawLyricFile: `lrclib-${item.id}.${hasWordSync ? 'ttml' : isSynced ? 'lrc' : 'txt'}`,
      title,
      artists: artist ? [artist] : [],
      album: item.albumName?.trim(),
      duration: typeof item.duration === 'number' ? Math.round(item.duration) : undefined,
      durationDiffSec:
        durationSec > 0 && typeof item.duration === 'number'
          ? Math.abs(Math.round(item.duration) - durationSec)
          : undefined,
      matchType: customQuery?.trim() ? 'query' : 'title+artist',
      hasWordSync,
      isSynced,
      score,
      inlineTtml: ttmlFromWordSync ?? undefined,
      inlineLrcOrPlain: ttmlFromWordSync ? undefined : syncedLrc || plainText,
    });
  };

  if (customQuery?.trim()) {
    try {
      const searchRes = await fetchJsonResponse<LrclibItem[]>(
        `${LRCLIB_SEARCH_URL}?q=${encodeURIComponent(customQuery.trim())}`,
      );
      if (searchRes.ok && Array.isArray(searchRes.data)) {
        for (const item of searchRes.data) processItem(item);
      }
    } catch {
      // ignore
    }
    return candidates;
  }

  // 1. Direct GET lookup
  if (cleanTitle && cleanArtist) {
    try {
      const qs = new URLSearchParams({
        track_name: cleanTitle,
        artist_name: cleanArtist,
      });
      if (durationSec > 0) {
        qs.set('duration', String(durationSec));
      }
      const getRes = await fetchJsonResponse<LrclibItem>(`${LRCLIB_GET_URL}?${qs.toString()}`);
      if (getRes.ok && getRes.data && typeof getRes.data.id === 'number') {
        processItem(getRes.data);
      }
    } catch {
      // ignore
    }
  }

  // 2. Search lookup
  const q = [cleanTitle, cleanArtist].filter(Boolean).join(' ');
  if (q) {
    try {
      const searchRes = await fetchJsonResponse<LrclibItem[]>(
        `${LRCLIB_SEARCH_URL}?q=${encodeURIComponent(q)}`,
      );
      if (searchRes.ok && Array.isArray(searchRes.data)) {
        for (const item of searchRes.data) processItem(item);
      }
    } catch {
      // ignore
    }
  }

  return candidates;
}

/**
 * Calculates priority rank for sorting matches:
 * Explicit + Word-Synced TTML (#1) -> Word-Synced TTML (#2) -> Line-Synced TTML (#3) -> LRCLIB (#4) -> Plain
 */
function getCandidateRankTier(candidate: OnlineTtmlCandidate): number {
  const isExplicit = candidate.trackExplicitness === 'explicit';
  const isTtmlSource =
    candidate.source === 'betterlyrics' ||
    candidate.source === 'paxsenix' ||
    candidate.source === 'unison';

  if (isTtmlSource && candidate.hasWordSync && isExplicit) return 5000;
  if (isTtmlSource && candidate.hasWordSync) return 4000;
  if (isTtmlSource && candidate.isSynced) return 3000;
  if (candidate.source === 'lrclib' && candidate.hasWordSync) return 2000;
  if (candidate.source === 'lrclib' && candidate.isSynced) return 1000;
  return 0; // plain text
}

/**
 * Main online lyrics search pipeline:
 * 1. Resolve exact Apple Music metadata (iTunes Search API)
 * 2. Query Paxsenix, BetterLyrics, Unison, and LRCLIB in parallel
 * 3. Filter strictly with scoreTitleMatch >= 80 & scoreArtistMatch >= 80
 * 4. Rank Explicit Word-Synced TTMLs #1
 */
export async function searchOnlineTtmlMatches(params: {
  title: string;
  artist: string;
  album?: string;
  duration?: number;
  customQuery?: string;
  forceRefresh?: boolean;
  includeAlternatives?: boolean;
  appleTrackId?: string;
  onStatus?: (message: string) => void;
}): Promise<OnlineTtmlSearchResult> {
  const {
    title,
    artist,
    duration = 0,
    customQuery,
    appleTrackId,
    onStatus,
  } = params;

  const durationSec =
    typeof duration === 'number' && Number.isFinite(duration) && duration > 0
      ? Math.round(duration)
      : 0;

  const cleanTitle = cleanTrackTitle(title);
  const cleanArtist = cleanArtistName(artist);
  const isManualQuery = Boolean(customQuery?.trim());

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const msg = 'Offline: unable to search online lyrics.';
    onStatus?.(msg);
    return {
      status: 'offline',
      matches: [],
      statusMessage: msg,
      errors: [msg],
    };
  }

  onStatus?.('Searching Paxsenix, BetterLyrics, Unison & LRCLIB...');

  // Step 1: Resolve exact Apple Music metadata
  const itunesTracks = await (async (): Promise<ItunesTrack[]> => {
    const list = await resolveAppleMusicTracks(cleanTitle, cleanArtist, customQuery);
    if (appleTrackId && /^\d+$/.test(appleTrackId)) {
      const numId = parseInt(appleTrackId, 10);
      if (!list.some((t) => t.trackId === numId)) {
        list.unshift({
          trackId: numId,
          trackName: title || cleanTitle,
          artistName: artist || cleanArtist,
          explicit: true,
          trackExplicitness: 'explicit',
          trackTimeMillis: durationSec > 0 ? durationSec * 1000 : undefined,
        });
      }
    }
    return list;
  })();

  // Step 2: Run all 4 sources in parallel
  const [paxCandidates, blCandidates, unisonCandidates, lrclibCandidates] =
    await Promise.all([
      queryPaxsenixTracks(itunesTracks, durationSec, cleanTitle, cleanArtist, isManualQuery),
      queryBetterLyricsTracks(itunesTracks, durationSec, cleanTitle, cleanArtist, isManualQuery),
      queryUnisonTracks(cleanTitle, cleanArtist, durationSec, customQuery),
      queryLrclibBackup(cleanTitle, cleanArtist, durationSec, customQuery),
    ]);

  const rawMatches: OnlineTtmlCandidate[] = [
    ...paxCandidates,
    ...blCandidates,
    ...unisonCandidates,
    ...lrclibCandidates,
  ];

  // STRICT TITLE & ARTIST GATE: Discard any result whose title or artist doesn't match
  const allMatches = rawMatches.filter((m) => {
    const titleScore = scoreTitleMatch(m.title, cleanTitle);
    if (titleScore < 80) return false;
    const artistScore =
      m.artists.length > 0
        ? Math.max(...m.artists.map((a) => scoreArtistMatch(a, cleanArtist)))
        : 80;
    if (artistScore < 80) return false;
    return true;
  });

  // Rank matches in order:
  // Explicit + Word-Synced TTML (#1) -> Word-Synced TTML (#2) -> Line-Synced TTML (#3) -> LRCLIB (#4)
  allMatches.sort((a, b) => {
    const tierA = getCandidateRankTier(a);
    const tierB = getCandidateRankTier(b);
    if (tierB !== tierA) return tierB - tierA;

    if (b.score !== a.score) return b.score - a.score;
    const diffA = a.durationDiffSec ?? 999;
    const diffB = b.durationDiffSec ?? 999;
    return diffA - diffB;
  });

  const paxCount = allMatches.filter((m) => m.source === 'paxsenix').length;
  const blCount = allMatches.filter((m) => m.source === 'betterlyrics').length;
  const unisonCount = allMatches.filter((m) => m.source === 'unison').length;
  const lrclibCount = allMatches.filter((m) => m.source === 'lrclib').length;

  const topSource = allMatches[0]?.source;
  const topFormat = allMatches[0]?.hasWordSync
    ? 'Word TTML'
    : allMatches[0]?.isSynced
      ? 'Synced'
      : 'Plain';

  const summary =
    allMatches.length > 0
      ? `Paxsenix: ${paxCount} • BetterLyrics: ${blCount} • Unison: ${unisonCount} • LRCLIB: ${lrclibCount}${topSource ? ` (Top: ${topSource} - ${topFormat})` : ''}`
      : 'No lyrics found';

  onStatus?.(summary);

  return {
    status: allMatches.length > 0 ? 'ok' : 'error',
    matches: allMatches,
    statusMessage: summary,
    errors: allMatches.length > 0 ? [] : ['No lyrics returned from online providers'],
  };
}

/**
 * Loads and parses a selected candidate's lyrics, saving it permanently to IndexedDB.
 */
export async function fetchAndParseOnlineLyrics(params: {
  candidate: OnlineTtmlCandidate;
  trackTitle: string;
  trackArtist: string;
  trackDuration?: number;
  forceRefresh?: boolean;
}): Promise<OnlineTtmlFetchResult> {
  const { candidate, trackTitle, trackArtist, trackDuration } = params;
  const cacheId = candidate.rawLyricFile || candidate.id;
  const fileCacheKey = buildFileCacheKey(cacheId);
  const trackCacheKey = buildTrackCacheKey(trackTitle, trackArtist, trackDuration);

  try {
    let textToParse = candidate.inlineTtml ?? candidate.inlineLrcOrPlain;
    let fromCache = false;

    if (!textToParse) {
      const cached = await getOnlineCacheValue<CachedLyricsRecord>(fileCacheKey);
      if (cached?.lyricsText) {
        textToParse = cached.lyricsText;
        fromCache = true;
      }
    }

    if (!textToParse) {
      const detail = `No lyrics text available for ${cacheId}.`;
      return {
        status: 'error',
        rawLyricFile: cacheId,
        message: detail,
        errorDetail: detail,
      };
    }

    const parsed = detectAndParseLyrics(textToParse, trackDuration);
    if (!parsed.lyricsRaw) {
      const detail = `Parser returned no lyric lines for ${cacheId}.`;
      return {
        status: 'error',
        rawLyricFile: cacheId,
        message: detail,
        errorDetail: detail,
      };
    }

    const cacheRecord: CachedLyricsRecord = {
      rawLyricFile: cacheId,
      lyricsText: textToParse,
      source: candidate.source,
      hasWordSync: Boolean(candidate.hasWordSync),
      cachedAt: Date.now(),
    };

    await Promise.all([
      setOnlineCacheValue(fileCacheKey, cacheRecord),
      setOnlineCacheValue(trackCacheKey, cacheRecord),
    ]);

    const sourceLabel =
      candidate.source === 'paxsenix'
        ? 'Apple Music TTML (Paxsenix)'
        : candidate.source === 'betterlyrics'
          ? 'Apple Music TTML (BetterLyrics)'
          : candidate.source === 'unison'
            ? 'Community TTML (Unison)'
            : parsed.format === 'ttml'
              ? 'LRCLIB word-synced lyrics'
              : parsed.syncedLyrics?.length
                ? 'LRCLIB synced lyrics'
                : 'LRCLIB plain lyrics';

    return {
      status: 'found',
      lyricsRaw: parsed.lyricsRaw,
      syncedLyrics: parsed.syncedLyrics,
      lyricsFormat: parsed.format,
      rawLyricFile: cacheId,
      fromCache,
      message: parsed.syncedLyrics?.length
        ? `Loaded ${sourceLabel} (${parsed.syncedLyrics.length} lines)${fromCache ? ' from cache' : ''}.`
        : `Loaded ${sourceLabel}${fromCache ? ' from cache' : ''}.`,
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.error('[OnlineLyrics] Parse error:', err);
    return {
      status: 'error',
      rawLyricFile: cacheId,
      message: detail,
      errorDetail: detail,
    };
  }
}

// Backward-compatibility alias
export const fetchAndParseAmllTtml = fetchAndParseOnlineLyrics;

/**
 * Checks IndexedDB for previously selected/cached lyrics for this track.
 */
export async function loadCachedOfflineTrackTtml(params: {
  title: string;
  artist: string;
  trackDuration?: number;
}): Promise<OnlineTtmlFetchResult | null> {
  const trackCacheKey = buildTrackCacheKey(params.title, params.artist, params.trackDuration);
  const cached = await getOnlineCacheValue<CachedLyricsRecord>(trackCacheKey);
  if (!cached?.lyricsText) return null;

  const parsed = detectAndParseLyrics(cached.lyricsText, params.trackDuration);
  if (!parsed.lyricsRaw) return null;

  return {
    status: 'found',
    lyricsRaw: parsed.lyricsRaw,
    syncedLyrics: parsed.syncedLyrics,
    lyricsFormat: parsed.format,
    rawLyricFile: cached.rawLyricFile,
    fromCache: true,
    message: 'Loaded cached synced lyrics.',
  };
}
