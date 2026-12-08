import type { LyricLine } from '../types/audio';
import { detectAndParseLyrics, isTtmlText } from './audioMetadata';
import { getOnlineCacheValue, setOnlineCacheValue } from './storage';

export const LRCLIB_GET_URL = 'https://lrclib.net/api/get';
export const LRCLIB_SEARCH_URL = 'https://lrclib.net/api/search';
export const BETTERLYRICS_GET_URL = 'https://api.betterlyrics.org/getLyrics';
export const PAXSENIX_GET_URL = 'https://lyrics.paxsenix.org/apple-music/lyrics';

const FETCH_TIMEOUT_MS = 8500;
const CACHE_PREFIX = 'lyrics_final_v3:';

export type OnlineLyricSource = 'betterlyrics' | 'paxsenix' | 'lrclib';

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
  isExplicit?: boolean;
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

/**
 * Counts occurrences of censored asterisks (`*`, `***`, `f*ck`, etc.) and censored blanks in lyric text.
 */
export function countMaskedProfanity(text: string): number {
  if (!text) return 0;
  const plainText = text.replace(/<[^>]+>/g, ' ');
  const asteriskMatches = plainText.match(/\*+/g);
  const blankMatches = plainText.match(/_{3,}|\[(?:censored|redacted|bleep)\]/gi);
  return (asteriskMatches ? asteriskMatches.length : 0) + (blankMatches ? blankMatches.length : 0);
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
  if (Array.isArray(json.results)) {
    return buildTtmlFromPaxsenixContent(json.results as PaxsenixLineItem[]);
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

function isInstrumentalOrKaraokeTitle(songTitle: string): boolean {
  return /\b(?:instrumental|karaoke)\b/i.test(songTitle);
}

/**
 * Discovers true Explicit Apple Music track IDs from music.apple.com (same method as server.ts)
 * because unauthenticated itunes.apple.com/search frequently returns only Clean track IDs (e.g. 1440864098).
 */
async function discoverExplicitAppleMusicTracks(searchTerm: string): Promise<ItunesTrack[]> {
  try {
    // On desktop web browsers without CapacitorHttp, music.apple.com lacks CORS headers so use local proxy
    if (isWebHttpHost() && !getCapacitorHttp()) {
      const proxyRes = await fetchJsonResponse<{ results?: ItunesTrack[] }>(
        `/api/lyrics/apple-explicit?term=${encodeURIComponent(searchTerm)}`,
      );
      if (proxyRes.ok && Array.isArray(proxyRes.data?.results)) {
        return proxyRes.data.results;
      }
      return [];
    }

    const res = await fetchJsonResponse(
      `https://music.apple.com/us/search?term=${encodeURIComponent(searchTerm)}`,
      {
        timeoutMs: 6000,
        headers: {
          Accept: 'text/html,application/xhtml+xml',
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
        },
      },
    );
    if (!res.ok || !res.rawText) return [];

    const match = res.rawText.match(/id="serialized-server-data"[^>]*>([\s\S]*?)<\/script>/);
    if (!match?.[1]) return [];
    const data = JSON.parse(match[1]) as unknown;

    const explicitIds: string[] = [];
    const seen = new Set<string>();
    const walk = (node: unknown): void => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (const item of node) walk(item);
        return;
      }
      const obj = node as Record<string, unknown>;
      const desc = obj.contentDescriptor as Record<string, unknown> | undefined;
      const ids = desc?.identifiers as Record<string, unknown> | undefined;
      const adamId = typeof ids?.storeAdamID === 'string' ? ids.storeAdamID : '';
      const kind = typeof desc?.kind === 'string' ? desc.kind : '';
      if (
        adamId &&
        /^\d+$/.test(adamId) &&
        (!kind || kind === 'song') &&
        obj.showExplicitBadge === true &&
        !seen.has(adamId)
      ) {
        seen.add(adamId);
        explicitIds.push(adamId);
      }
      for (const val of Object.values(obj)) {
        walk(val);
      }
    };
    walk(data);

    if (explicitIds.length === 0) return [];
    const lookupRes = await fetchJsonResponse<{ results?: ItunesTrack[] }>(
      `https://itunes.apple.com/lookup?id=${explicitIds.slice(0, 8).join(',')}`,
      { timeoutMs: 5500 },
    );
    if (!lookupRes.ok || !Array.isArray(lookupRes.data?.results)) return [];
    return lookupRes.data.results;
  } catch {
    return [];
  }
}

/**
 * Step 1: Resolve Apple Music metadata (iTunes Search API + Apple Music Explicit discovery).
 * Strict artist and title check: Never allow tracks from a different artist or with a non-matching title.
 */
async function resolveAppleMusicTracks(
  cleanTitle: string,
  cleanArtist: string,
  customQuery?: string,
  allowInstrumental = false,
  targetDurationSec = 0,
): Promise<ItunesTrack[]> {
  const searchTerm = customQuery?.trim()
    ? customQuery.trim()
    : [cleanTitle, cleanArtist].filter(Boolean).join(' ');

  if (!searchTerm) return [];

  const itunesUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(searchTerm)}&entity=song&country=us&limit=15`;

  const [itunesRes, explicitDiscovered] = await Promise.all([
    fetchJsonResponse<{ results?: ItunesTrack[] }>(itunesUrl).catch(() => null),
    discoverExplicitAppleMusicTracks(searchTerm).catch(() => [] as ItunesTrack[]),
  ]);

  const itunesItems =
    itunesRes && itunesRes.ok && Array.isArray(itunesRes.data?.results)
      ? itunesRes.data.results
      : [];

  const seenIds = new Set<number>();
  const combinedResults: ItunesTrack[] = [];
  for (const item of [...explicitDiscovered, ...itunesItems]) {
    if (!item || !item.trackId || !item.trackName || seenIds.has(item.trackId)) continue;
    seenIds.add(item.trackId);
    combinedResults.push(item);
  }

  // STRICT ARTIST & TITLE CHECK: Never bypass, even on manual query
  const filtered = combinedResults.filter((item) => {
    if (!item.trackName || !item.artistName) return false;
    if (!allowInstrumental && isInstrumentalOrKaraokeTitle(item.trackName)) return false;
    if (scoreArtistMatch(item.artistName, cleanArtist) < 80) return false;
    if (scoreTitleMatch(item.trackName, cleanTitle) < 80) return false;
    return true;
  });

  const cleanTitleLower = cleanTitle.toLowerCase();
  const isAlternateMix = (t: ItunesTrack): boolean => {
    const s = `${t.trackName} ${t.collectionName || ''}`.toLowerCase();
    for (const tag of ['mixed', 'dj mix', 'live', 'remix', 'slowed', 'reverb', 'sped up']) {
      if (s.includes(tag) && !cleanTitleLower.includes(tag)) return true;
    }
    return false;
  };

  // Sort strictly:
  // 1. trackExplicitness === 'explicit' ahead of 'notExplicit' ahead of 'cleaned'
  // 2. Original studio version ahead of (Mixed) / [Live] / (Remix)
  // 3. Exact clean title score and closest duration
  filtered.sort((a, b) => {
    const getExplicitTier = (t: ItunesTrack): number => {
      if (t.trackExplicitness === 'explicit' || t.explicit === true) return 2;
      if (t.trackExplicitness === 'cleaned') return 0;
      return 1;
    };
    const tierDiff = getExplicitTier(b) - getExplicitTier(a);
    if (tierDiff !== 0) return tierDiff;

    const altDiff = (isAlternateMix(a) ? 1 : 0) - (isAlternateMix(b) ? 1 : 0);
    if (altDiff !== 0) return altDiff;

    const scoreDiff =
      scoreTitleMatch(b.trackName, cleanTitle) - scoreTitleMatch(a.trackName, cleanTitle);
    if (scoreDiff !== 0) return scoreDiff;

    if (targetDurationSec > 0 && a.trackTimeMillis && b.trackTimeMillis) {
      return (
        Math.abs(a.trackTimeMillis / 1000 - targetDurationSec) -
        Math.abs(b.trackTimeMillis / 1000 - targetDurationSec)
      );
    }
    return 0;
  });

  return filtered;
}

/**
 * Query Paxsenix (lyrics.paxsenix.org/apple-music/lyrics) for top Apple Music tracks.
 */
async function queryPaxsenixTracks(
  tracks: ItunesTrack[],
  targetDurationSec: number,
  cleanTitle: string,
  cleanArtist: string,
  isManualQuery: boolean,
): Promise<OnlineTtmlCandidate[]> {
  const candidates: OnlineTtmlCandidate[] = [];
  const topTracks = tracks.slice(0, 5);

  const tasks = topTracks.map(async (t) => {
    if (scoreArtistMatch(t.artistName, cleanArtist) < 80) return;
    if (scoreTitleMatch(t.trackName, cleanTitle) < 80) return;

    const trackId = String(t.trackId);
    const durationSec =
      typeof t.trackTimeMillis === 'number' && t.trackTimeMillis > 0
        ? Math.round(t.trackTimeMillis / 1000)
        : targetDurationSec;
    const isAppleExplicit = t.trackExplicitness === 'explicit' || t.explicit === true;

    const endpoints = [
      `${PAXSENIX_GET_URL}?id=${encodeURIComponent(trackId)}&ttml=true&v=2`,
      `${PAXSENIX_GET_URL}?id=${encodeURIComponent(trackId)}&ttml=true`,
      `${PAXSENIX_GET_URL}?id=${encodeURIComponent(trackId)}`,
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
              const maskedCount = countMaskedProfanity(ttml);
              const isCleanEdition =
                t.trackExplicitness === 'cleaned' ||
                /\b(?:clean|radio\s+edit|edited|censored)\b/i.test(
                  `${t.trackName} ${t.collectionName || ''}`,
                );
              const isCensoredOrCleaned = maskedCount > 0 || isCleanEdition;
              const isUncensoredExplicit = isAppleExplicit && !isCensoredOrCleaned;
              const explicitAdjustment = isCensoredOrCleaned
                ? -1000
                : isUncensoredExplicit
                  ? 500
                  : 0;
              const score = (hasWordSync ? 600 : 450) + explicitAdjustment;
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
                  targetDurationSec > 0 && durationSec > 0
                    ? Math.abs(durationSec - targetDurationSec)
                    : undefined,
                matchType: isManualQuery ? 'query' : 'title+artist',
                isExplicit: isUncensoredExplicit,
                trackExplicitness: isCensoredOrCleaned
                  ? 'cleaned'
                  : isUncensoredExplicit
                    ? 'explicit'
                    : t.trackExplicitness,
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
  const topTracks = tracks.slice(0, 5);

  const tasks = topTracks.map(async (t) => {
    if (scoreArtistMatch(t.artistName, cleanArtist) < 80) return;
    if (scoreTitleMatch(t.trackName, cleanTitle) < 80) return;

    const durationSec =
      typeof t.trackTimeMillis === 'number' && t.trackTimeMillis > 0
        ? Math.round(t.trackTimeMillis / 1000)
        : targetDurationSec;
    const isAppleExplicit = t.trackExplicitness === 'explicit' || t.explicit === true;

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
              const maskedCount = countMaskedProfanity(ttml);
              const isCleanEdition =
                t.trackExplicitness === 'cleaned' ||
                /\b(?:clean|radio\s+edit|edited|censored)\b/i.test(
                  `${t.trackName} ${t.collectionName || ''}`,
                );
              const isCensoredOrCleaned = maskedCount > 0 || isCleanEdition;
              const isUncensoredExplicit = isAppleExplicit && !isCensoredOrCleaned;
              const explicitAdjustment = isCensoredOrCleaned
                ? -1000
                : isUncensoredExplicit
                  ? 500
                  : 0;
              const score = (hasWordSync ? 600 : 450) + explicitAdjustment;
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
                isExplicit: isUncensoredExplicit,
                trackExplicitness: isUncensoredExplicit
                  ? 'explicit'
                  : isCensoredOrCleaned
                    ? 'cleaned'
                    : t.trackExplicitness,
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
 * Query LRCLIB as a backup synced/plain LRC lyrics provider (Tier 4).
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

    const payloadText = ttmlFromWordSync || syncedLrc || plainText || '';
    const maskedCount = countMaskedProfanity(payloadText);
    const isCleanTagged = /\b(?:clean|radio\s+edit|edited|censored)\b/i.test(
      `${title} ${item.albumName || ''}`,
    );
    const isCensoredOrCleaned = maskedCount > 0 || isCleanTagged;

    const isSynced = Boolean(syncedLrc || ttmlFromWordSync);
    const baseScore = isSynced ? 250 : 100;
    const score = baseScore + (isCensoredOrCleaned ? -1000 : 0);

    candidates.push({
      id: `lrclib:${item.id}`,
      source: 'lrclib',
      platformId: String(item.id),
      rawLyricFile: `lrclib-${item.id}.${isSynced ? 'lrc' : 'txt'}`,
      title,
      artists: artist ? [artist] : [],
      album: item.albumName?.trim(),
      duration: typeof item.duration === 'number' ? Math.round(item.duration) : undefined,
      durationDiffSec:
        durationSec > 0 && typeof item.duration === 'number'
          ? Math.abs(Math.round(item.duration) - durationSec)
          : undefined,
      matchType: customQuery?.trim() ? 'query' : 'title+artist',
      isExplicit: false,
      trackExplicitness: isCensoredOrCleaned ? 'cleaned' : undefined,
      hasWordSync: false,
      isSynced,
      score,
      inlineTtml: syncedLrc ? undefined : (ttmlFromWordSync ?? undefined),
      inlineLrcOrPlain: syncedLrc || (ttmlFromWordSync ? undefined : plainText),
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
 * Strict source priority tiers:
 * Apple Music TTMLs (Paxsenix & BetterLyrics) are ALWAYS ranked strictly above LRCLIB.
 * Within Apple Music TTMLs:
 * Tier 1: Explicit Word-Synced TTML
 * Tier 2: Uncensored Word-Synced TTML
 * Tier 3: Uncensored Line-Synced TTML (Explicit first)
 * Tier 4: Cleaned Apple Music TTML
 * Within LRCLIB (always after all Paxsenix / BetterLyrics results):
 * Tier 5: Uncensored Synced LRC -> Plain -> Cleaned
 */
function getCandidateRankTier(candidate: OnlineTtmlCandidate): number {
  const isCleaned = candidate.trackExplicitness === 'cleaned';
  const isExplicit =
    candidate.isExplicit === true || candidate.trackExplicitness === 'explicit';
  const isAppleTtmlSource =
    candidate.source === 'paxsenix' || candidate.source === 'betterlyrics';

  if (isAppleTtmlSource) {
    if (isCleaned) {
      return candidate.hasWordSync ? 2500 : candidate.isSynced ? 2200 : 2000;
    }
    // Strictly rank isExplicit === true above isExplicit === false for all Apple Music TTMLs
    if (isExplicit && candidate.hasWordSync) return 7000;
    if (isExplicit && candidate.isSynced) return 6000;
    if (isExplicit) return 5500;
    if (candidate.hasWordSync) return 5000;
    if (candidate.isSynced) return 4000;
    return 3000;
  }

  // LRCLIB is ALWAYS strictly below Paxsenix & BetterLyrics
  if (candidate.source === 'lrclib') {
    if (isCleaned) return candidate.isSynced ? 200 : 100;
    return candidate.isSynced ? 1000 : 500;
  }

  return 0;
}

function compareCandidates(a: OnlineTtmlCandidate, b: OnlineTtmlCandidate): number {
  // Always sort match.isExplicit === true strictly before match.isExplicit === false
  const aExplicit = a.isExplicit === true || a.trackExplicitness === 'explicit' ? 1 : 0;
  const bExplicit = b.isExplicit === true || b.trackExplicitness === 'explicit' ? 1 : 0;
  if (bExplicit !== aExplicit) return bExplicit - aExplicit;

  const tierA = getCandidateRankTier(a);
  const tierB = getCandidateRankTier(b);
  if (tierB !== tierA) return tierB - tierA;

  if (b.score !== a.score) return b.score - a.score;

  // Prefer Paxsenix then BetterLyrics on equal tier/score
  const sourceOrder = (s: OnlineLyricSource): number =>
    s === 'paxsenix' ? 2 : s === 'betterlyrics' ? 1 : 0;
  const srcDiff = sourceOrder(b.source) - sourceOrder(a.source);
  if (srcDiff !== 0) return srcDiff;

  const diffA = a.durationDiffSec ?? 999;
  const diffB = b.durationDiffSec ?? 999;
  return diffA - diffB;
}

/**
 * Main online lyrics search pipeline:
 * 1. Resolve exact Apple Music metadata (iTunes Search API, explicit=Yes, explicit filtered first)
 * 2. Query Paxsenix, BetterLyrics, and LRCLIB in parallel
 * 3. Filter strictly with scoreTitleMatch >= 80 & scoreArtistMatch >= 80
 * 4. Return Paxsenix & BetterLyrics strictly before LRCLIB (Explicit Word TTML first)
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
  const allowInstrumental =
    /\binstrumental\b/i.test(title) || /\binstrumental\b/i.test(customQuery || '');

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

  onStatus?.('Searching Paxsenix, BetterLyrics & LRCLIB...');

  // Step 1: Resolve Apple Music track IDs via iTunes Search + music.apple.com Explicit discovery
  const itunesTracks = await (async (): Promise<ItunesTrack[]> => {
    const list = await resolveAppleMusicTracks(
      cleanTitle,
      cleanArtist,
      customQuery,
      allowInstrumental,
      durationSec,
    );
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

  // Step 2: Run Paxsenix, BetterLyrics, and LRCLIB in parallel
  const [paxCandidates, blCandidates, lrclibCandidates] = await Promise.all([
    queryPaxsenixTracks(itunesTracks, durationSec, cleanTitle, cleanArtist, isManualQuery),
    queryBetterLyricsTracks(itunesTracks, durationSec, cleanTitle, cleanArtist, isManualQuery),
    queryLrclibBackup(cleanTitle, cleanArtist, durationSec, customQuery),
  ]);

  // STRICT TITLE & ARTIST GATE: Discard any result whose title or artist doesn't match
  const passesStrictGate = (m: OnlineTtmlCandidate): boolean => {
    if (!allowInstrumental && isInstrumentalOrKaraokeTitle(m.title)) return false;
    const titleScore = scoreTitleMatch(m.title, cleanTitle);
    if (titleScore < 80) return false;
    const artistScore =
      m.artists.length > 0
        ? Math.max(...m.artists.map((a) => scoreArtistMatch(a, cleanArtist)))
        : 80;
    if (artistScore < 80) return false;
    return true;
  };

  const paxsenixMatches = paxCandidates.filter(passesStrictGate);
  const betterLyricsMatches = blCandidates.filter(passesStrictGate);
  const lrclibMatches = lrclibCandidates.filter(passesStrictGate);

  // Put Paxsenix & BetterLyrics strictly before LRCLIB, sorted with explicit + word-synced first
  const appleMatches = [...paxsenixMatches, ...betterLyricsMatches].sort(compareCandidates);
  const sortedLrclibMatches = [...lrclibMatches].sort(compareCandidates);
  const allMatches: OnlineTtmlCandidate[] = [...appleMatches, ...sortedLrclibMatches];

  const paxCount = allMatches.filter((m) => m.source === 'paxsenix').length;
  const blCount = allMatches.filter((m) => m.source === 'betterlyrics').length;
  const lrclibCount = allMatches.filter((m) => m.source === 'lrclib').length;

  const topCandidate = allMatches[0];
  const topSource = topCandidate?.source;
  const topFormat =
    topCandidate?.source === 'lrclib'
      ? topCandidate.isSynced
        ? 'Line / LRC'
        : 'Plain'
      : topCandidate?.hasWordSync
        ? 'Word TTML'
        : topCandidate?.isSynced
          ? 'Line TTML'
          : 'Plain';

  const summary =
    allMatches.length > 0
      ? `Paxsenix: ${paxCount} • BetterLyrics: ${blCount} • LRCLIB: ${lrclibCount}${topSource ? ` (Top: ${topSource} - ${topFormat})` : ''}`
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
