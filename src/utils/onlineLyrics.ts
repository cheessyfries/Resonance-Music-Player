import type { LyricLine } from '../types/audio';
import { detectAndParseLyrics, isTtmlText } from './audioMetadata';
import { getOnlineCacheValue, setOnlineCacheValue } from './storage';

export const LRCLIB_GET_URL = 'https://lrclib.net/api/get';
export const LRCLIB_SEARCH_URL = 'https://lrclib.net/api/search';

const FETCH_TIMEOUT_MS = 9500;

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

function stripTrackTitleNoise(title: string): string {
  return title
    .replace(/\s*[\(\[\uFF08\u3010][^\)\]\uFF09\u3011]*[\)\]\uFF09\u3011]/g, ' ')
    .replace(
      /\s+-\s+(?:remaster(?:ed)?(?:\s+\d{4})?|single(?:\s+version)?|album\s+version|live(?:\s+at\s+.+)?|radio\s+edit|explicit|clean|instrumental|acoustic|deluxe).*$/i,
      ' ',
    )
    .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.+$/i, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractPrimaryArtist(artist: string): string {
  const cleaned = artist
    .replace(/\s*[\(\[]\s*(?:feat\.?|ft\.?|featuring|with)\b[^\)\]]*[\)\]]/gi, '')
    .trim();
  const split = cleaned.split(/\s*(?:,|;|\/|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bwith\b)\s*/i);
  return (split[0] || cleaned).trim();
}

function splitArtistCandidates(artist: string): string[] {
  const candidates = new Set<string>();
  const trimmed = artist.trim();
  if (!trimmed) return [];

  const fullExact = normalizeLyricQueryString(trimmed, false);
  if (fullExact) candidates.add(fullExact);

  const fullStripped = normalizeLyricQueryString(trimmed, true);
  if (fullStripped) candidates.add(fullStripped);

  const parts = trimmed
    .split(
      /\s*(?:,|;|\/|&|\band\b|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bwith\b|\bx\b|\u00D7|\+|\u00B7|\u2022)\s*/i,
    )
    .map((p) => normalizeLyricQueryString(p, true))
    .filter(Boolean);

  for (const part of parts) {
    candidates.add(part);
  }

  return Array.from(candidates);
}

function isUnknownMeta(value: string | undefined, kind: 'artist' | 'album'): boolean {
  if (!value) return true;
  const norm = normalizeLyricQueryString(value, true);
  if (!norm) return true;
  if (kind === 'artist') {
    return norm === 'unknown artist' || norm === 'unknown';
  }
  return norm === 'unknown album' || norm === 'single unknown album';
}

function buildTrackCacheKey(title: string, artist: string, durationSec?: number): string {
  const t = normalizeLyricQueryString(title, true) || normalizeLyricQueryString(title, false);
  const a = normalizeLyricQueryString(artist, true) || normalizeLyricQueryString(artist, false);
  const d =
    typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0
      ? Math.round(durationSec)
      : 0;
  return `lyrics_v4:${t}::${a}::${d}`;
}

function buildFileCacheKey(cacheId: string): string {
  return `lyrics_file_v4:${cacheId}`;
}

function countMaskedProfanity(text: string): number {
  const matches = text.match(/\*{3,}/g);
  return matches ? matches.length : 0;
}

async function fetchJsonResponse<T>(
  url: string,
  options: { timeoutMs?: number; forceRefresh?: boolean } = {},
): Promise<{ status: number; ok: boolean; data: T | null; rawText: string }> {
  const timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller
    ? globalThis.setTimeout(() => controller.abort(), timeoutMs)
    : undefined;

  try {
    const capHttp = (window as any).Capacitor?.Plugins?.CapacitorHttp;
    if (capHttp && (window as any).Capacitor?.isNativePlatform?.()) {
      const capRes = await capHttp.get({
        url,
        headers: {
          'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
          'Accept': 'application/json, text/plain, */*'
        },
        connectTimeout: timeoutMs,
        readTimeout: timeoutMs,
      });
      const rawText = typeof capRes.data === 'string' ? capRes.data : JSON.stringify(capRes.data ?? '');
      let data: T | null = null;
      if (capRes.data && typeof capRes.data === 'object') {
        data = capRes.data as T;
      } else {
        try {
          data = rawText ? (JSON.parse(rawText) as T) : null;
        } catch {
          data = null;
        }
      }
      return {
        status: capRes.status,
        ok: capRes.status >= 200 && capRes.status < 300,
        data,
        rawText,
      };
    }
    const response = await fetch(url, {
      cache: options.forceRefresh ? 'no-cache' : 'default',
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
      throw new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s (${url})`);
    }
    throw err;
  } finally {
    if (timer !== undefined) {
      globalThis.clearTimeout(timer);
    }
  }
}

function matchWordsBoundary(haystack: string, needle: string): boolean {
  if (!haystack || !needle) return false;
  if (haystack === needle) return true;
  if (needle.length < 3) return false;
  return ` ${haystack} `.includes(` ${needle} `);
}

function scoreTitleMatch(
  entryTitles: string[],
  rawTitleNorm: string,
  strippedTitleNorm: string,
): number {
  const titleQuery = strippedTitleNorm || rawTitleNorm;
  if (!titleQuery) return 0;

  let best = 0;
  for (const candidateTitle of entryTitles) {
    const entryRawNorm = normalizeLyricQueryString(candidateTitle, false);
    const entryStrippedNorm = normalizeLyricQueryString(candidateTitle, true);

    if (entryRawNorm && rawTitleNorm && entryRawNorm === rawTitleNorm) {
      best = Math.max(best, 120);
    } else if (entryStrippedNorm && titleQuery && entryStrippedNorm === titleQuery) {
      best = Math.max(best, 110);
    } else if (
      (entryRawNorm && entryRawNorm === titleQuery) ||
      (entryStrippedNorm && rawTitleNorm && entryStrippedNorm === rawTitleNorm)
    ) {
      best = Math.max(best, 100);
    } else if (
      titleQuery.length >= 4 &&
      entryStrippedNorm.length >= 4 &&
      (matchWordsBoundary(entryStrippedNorm, titleQuery) ||
        matchWordsBoundary(titleQuery, entryStrippedNorm))
    ) {
      best = Math.max(best, 60);
    }
  }
  return best;
}

function scoreArtistMatch(
  entryArtists: string[],
  trackArtistCandidates: string[],
  trackFullArtistNorm: string,
): number {
  if (trackArtistCandidates.length === 0 || entryArtists.length === 0) return 0;

  const entryArtistSet = new Set<string>();
  for (const a of entryArtists) {
    for (const cand of splitArtistCandidates(a)) {
      entryArtistSet.add(cand);
    }
  }

  const joinedSpace = normalizeLyricQueryString(entryArtists.join(' '), true);
  const joinedComma = normalizeLyricQueryString(entryArtists.join(', '), true);

  if (
    trackFullArtistNorm &&
    (entryArtistSet.has(trackFullArtistNorm) ||
      joinedSpace === trackFullArtistNorm ||
      joinedComma === trackFullArtistNorm)
  ) {
    return 120;
  }

  let overlapCount = 0;
  for (const cand of trackArtistCandidates) {
    if (entryArtistSet.has(cand)) {
      overlapCount += 2;
      continue;
    }
    for (const entryCand of entryArtistSet) {
      if (
        cand.length >= 3 &&
        entryCand.length >= 3 &&
        (matchWordsBoundary(entryCand, cand) || matchWordsBoundary(cand, entryCand))
      ) {
        overlapCount += 1;
        break;
      }
    }
  }

  if (overlapCount === 0) return 0;
  return Math.min(110, 75 + overlapCount * 15);
}

function scoreDurationCloseness(
  targetDurationSec: number,
  candidateDurationSec?: number,
): { bonus: number; diffSec?: number } {
  if (
    !targetDurationSec ||
    targetDurationSec <= 0 ||
    typeof candidateDurationSec !== 'number' ||
    !Number.isFinite(candidateDurationSec) ||
    candidateDurationSec <= 0
  ) {
    return { bonus: 0 };
  }
  const diffSec = Math.abs(Math.round(candidateDurationSec) - targetDurationSec);
  if (diffSec <= 2) return { bonus: 180, diffSec };
  if (diffSec <= 5) return { bonus: 120, diffSec };
  if (diffSec <= 12) return { bonus: 55, diffSec };
  if (diffSec <= 25) return { bonus: 10, diffSec };
  return { bonus: -110, diffSec };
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

/**
 * Converts LRCLIB word-synced `lyricsfile` YAML into W3C TTML XML so word timings
 * flow directly into our seconds-normalized TTML parser.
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

interface BoiduApiResponse {
  ok?: boolean;
  ttml?: string;
  error?: string;
}

interface PaxsenixApiResponse {
  ok?: boolean;
  ttml?: string;
  error?: string;
  match?: {
    id: string;
    title: string;
    artist: string;
    album?: string;
    durationSec?: number;
    trackExplicitness?: string;
  };
}

interface LrclibItem {
  id: number;
  name?: string;
  trackName?: string;
  artistName?: string;
  albumName?: string;
  duration?: number;
  instrumental?: boolean;
  hasWordSync?: boolean;
  plainLyrics?: string;
  syncedLyrics?: string;
  lyricsfile?: string;
}

function parseCustomQueryParts(customQuery?: string): { qTitle: string; qArtist: string } {
  const q = customQuery?.trim() || '';
  if (!q) return { qTitle: '', qArtist: '' };
  const dashSplit = q.split(/\s+-\s+/);
  if (dashSplit.length >= 2) {
    return {
      qTitle: dashSplit[0].trim(),
      qArtist: dashSplit.slice(1).join(' - ').trim(),
    };
  }
  return { qTitle: q, qArtist: '' };
}

async function queryBetterLyricsTtml(params: {
  title: string;
  artist: string;
  album?: string;
  durationSec: number;
  customQuery?: string;
  forceRefresh?: boolean;
}): Promise<OnlineTtmlCandidate | null> {
  const { title, artist, album, durationSec, customQuery, forceRefresh = false } = params;
  const cleanTitle = stripTrackTitleNoise(title);
  const unknownArtist = isUnknownMeta(artist, 'artist');
  const unknownAlbum = isUnknownMeta(album, 'album');
  const primaryArtist = unknownArtist ? '' : extractPrimaryArtist(artist);

  const attempts: Array<{ s: string; a: string; al: string; d: number }> = [];

  if (customQuery?.trim()) {
    const { qTitle, qArtist } = parseCustomQueryParts(customQuery);
    attempts.push({
      s: qTitle,
      a: qArtist || (!unknownArtist ? primaryArtist : ''),
      al: '',
      d: durationSec,
    });
    if (!qArtist && !unknownArtist) {
      attempts.push({ s: qTitle, a: '', al: '', d: durationSec });
    }
  } else {
    attempts.push({
      s: title,
      a: unknownArtist ? '' : artist,
      al: unknownAlbum ? '' : album || '',
      d: durationSec,
    });
    if (cleanTitle && (cleanTitle !== title || primaryArtist !== artist)) {
      attempts.push({
        s: cleanTitle,
        a: primaryArtist,
        al: '',
        d: durationSec,
      });
    }
  }

  for (const attempt of attempts) {
    if (!attempt.s) continue;
    const qs = new URLSearchParams();
    qs.set('s', attempt.s);
    if (attempt.a) qs.set('a', attempt.a);
    if (attempt.al) qs.set('al', attempt.al);
    if (attempt.d > 0) qs.set('d', String(attempt.d));

    const res = await fetchJsonResponse<BoiduApiResponse>(
      `https://betterlyrics.org{qs.toString()}`,
      { forceRefresh },
    );

    if (res.ok && typeof res.data?.ttml === 'string' && isTtmlText(res.data.ttml)) {
      const slug = normalizeLyricQueryString(`${attempt.s}-${attempt.a}`, true) || 'track';
      const maskedCount = countMaskedProfanity(res.data.ttml);
      return {
        id: `betterlyrics:${slug}:${attempt.d}`,
        source: 'betterlyrics',
        rawLyricFile: `boidu-${slug}-${attempt.d || 'na'}.ttml`,
        title: attempt.s,
        artists: attempt.a ? [attempt.a] : [],
        album: attempt.al || undefined,
        duration: attempt.d > 0 ? attempt.d : undefined,
        durationDiffSec: attempt.d > 0 ? 0 : undefined,
        matchType: attempt.d > 0 && attempt.a ? 'title+artist+duration' : attempt.a ? 'title+artist' : 'query',
        trackExplicitness: maskedCount === 0 ? 'explicit' : 'cleaned',
        hasWordSync: true,
        isSynced: true,
        score: maskedCount === 0 ? 600 : 470 - Math.min(80, maskedCount * 10),
        inlineTtml: res.data.ttml,
      };
    }

    if (res.status >= 500) {
      throw new Error(res.data?.error || `BetterLyrics proxy HTTP ${res.status}`);
    }
  }

  return null;
}

async function queryPaxsenixTtml(params: {
  title: string;
  artist: string;
  album?: string;
  durationSec: number;
  customQuery?: string;
  forceRefresh?: boolean;
}): Promise<OnlineTtmlCandidate | null> {
  const { title, artist, album, durationSec, customQuery, forceRefresh = false } = params;
  const cleanTitle = stripTrackTitleNoise(title) || title;
  const unknownArtist = isUnknownMeta(artist, 'artist');
  const unknownAlbum = isUnknownMeta(album, 'album');
  const primaryArtist = unknownArtist ? '' : extractPrimaryArtist(artist);

  const qs = new URLSearchParams();
  if (customQuery?.trim()) {
    qs.set('q', customQuery.trim());
    const { qTitle, qArtist } = parseCustomQueryParts(customQuery);
    if (qTitle) qs.set('title', qTitle);
    if (qArtist) qs.set('artist', qArtist);
  } else {
    qs.set('title', cleanTitle);
    if (primaryArtist) qs.set('artist', primaryArtist);
    if (!unknownAlbum && album) qs.set('album', album);
  }
  if (durationSec > 0) qs.set('duration', String(durationSec));

  const res = await fetchJsonResponse<PaxsenixApiResponse>(
    `https://paxsenix.biz.id{qs.toString()}`,
    { forceRefresh },
  );

  if (res.ok && typeof res.data?.ttml === 'string' && isTtmlText(res.data.ttml)) {
    const m = res.data.match || res.data;
    const diff =
      durationSec > 0 && m?.durationSec
        ? Math.abs(Math.round(m.durationSec) - durationSec)
        : undefined;
    const maskedCount = countMaskedProfanity(res.data.ttml);
    const isExplicit = m?.trackExplicitness === 'explicit' && maskedCount === 0;
    const explicitBonus = isExplicit ? 160 : maskedCount === 0 ? 80 : -Math.min(80, maskedCount * 10);
    return {
      id: `paxsenix:${m?.id || durationSec}`,
      source: 'paxsenix',
      platformId: m?.id,
      rawLyricFile: `paxsenix-${m?.id || durationSec || 'track'}.ttml`,
      title: m?.title || cleanTitle,
      artists: m?.artist ? [m.artist] : primaryArtist ? [primaryArtist] : [],
      album: m?.album || (!unknownAlbum ? album : undefined),
      duration: m?.durationSec,
      durationDiffSec: diff,
      matchType:
        diff !== undefined && diff <= 3 && (m?.artist || primaryArtist)
          ? 'title+artist+duration'
          : customQuery
            ? 'query'
            : 'title+artist',
      trackExplicitness: m?.trackExplicitness,
      hasWordSync: true,
      isSynced: true,
      score: 520 + explicitBonus - (diff ?? 0) * 5,
      inlineTtml: res.data.ttml,
    };
  }

  if (res.status >= 500) {
    throw new Error(res.data?.error || `Paxsenix proxy HTTP ${res.status}`);
  }

  return null;
}

function buildLrclibCandidate(
  item: LrclibItem,
  params: {
    trackTitle: string;
    trackArtist: string;
    durationSec: number;
    customQuery?: string;
    exactEndpointMatch?: boolean;
  },
): OnlineTtmlCandidate | null {
  if (!item || typeof item.id !== 'number') return null;

  const ttmlFromWordSync =
    item.hasWordSync && item.lyricsfile
      ? convertLrclibLyricsfileToTtml(item.lyricsfile)
      : null;
  const syncedLrc = item.syncedLyrics?.trim() || '';
  const plainText = item.plainLyrics?.trim() || '';

  if (!ttmlFromWordSync && !syncedLrc && !plainText) return null;

  const title = (item.trackName || item.name || '').trim();
  const artist = (item.artistName || '').trim();
  if (!title) return null;

  const unknownArtist = isUnknownMeta(params.trackArtist, 'artist');
  const queryNorm = params.customQuery
    ? normalizeLyricQueryString(params.customQuery, true)
    : normalizeLyricQueryString(stripTrackTitleNoise(params.trackTitle) || params.trackTitle, true);
  const trackArtistCandidates = unknownArtist ? [] : splitArtistCandidates(params.trackArtist);
  const trackFullArtistNorm = unknownArtist
    ? ''
    : normalizeLyricQueryString(params.trackArtist, true);

  const titleScore = scoreTitleMatch(
    [title],
    normalizeLyricQueryString(params.customQuery || params.trackTitle, false),
    queryNorm,
  );
  const artistScore =
    artist && trackArtistCandidates.length > 0
      ? scoreArtistMatch([artist], trackArtistCandidates, trackFullArtistNorm)
      : 0;
  const { bonus: durationBonus, diffSec } = scoreDurationCloseness(
    params.durationSec,
    item.duration,
  );

  const hasWordSync = Boolean(ttmlFromWordSync);
  const isSynced = Boolean(ttmlFromWordSync || syncedLrc);
  const syncBonus = hasWordSync ? 95 : isSynced ? 55 : 5;
  const exactBonus = params.exactEndpointMatch ? 80 : 0;

  const matchType: OnlineTtmlCandidate['matchType'] =
    diffSec !== undefined && diffSec <= 3 && (artistScore > 0 || params.exactEndpointMatch)
      ? 'title+artist+duration'
      : artistScore > 0 || params.exactEndpointMatch
        ? 'title+artist'
        : params.customQuery
          ? 'query'
          : 'title-only';

  return {
    id: `lrclib:${item.id}`,
    source: 'lrclib',
    platformId: String(item.id),
    rawLyricFile: `lrclib-${item.id}.${hasWordSync ? 'ttml' : isSynced ? 'lrc' : 'txt'}`,
    title,
    artists: artist ? [artist] : [],
    album: item.albumName?.trim() || undefined,
    duration: typeof item.duration === 'number' ? Math.round(item.duration) : undefined,
    durationDiffSec: diffSec,
    matchType,
    hasWordSync,
    isSynced,
    score: Math.max(30, titleScore) + artistScore + durationBonus + syncBonus + exactBonus,
    inlineTtml: ttmlFromWordSync ?? undefined,
    inlineLrcOrPlain: ttmlFromWordSync ? undefined : syncedLrc || plainText,
  };
}

async function queryLrclibPipeline(params: {
  title: string;
  artist: string;
  album?: string;
  durationSec: number;
  customQuery?: string;
  forceRefresh?: boolean;
}): Promise<OnlineTtmlCandidate[]> {
  const { title, artist, album, durationSec, customQuery, forceRefresh = false } = params;
  const cleanTitle = stripTrackTitleNoise(title) || title;
  const unknownArtist = isUnknownMeta(artist, 'artist');
  const unknownAlbum = isUnknownMeta(album, 'album');
  const primaryArtist = unknownArtist ? '' : extractPrimaryArtist(artist);
  const candidates: OnlineTtmlCandidate[] = [];
  const seenIds = new Set<number>();

  // 2A. Exact lookup via /api/get?track_name={title}&artist_name={artist}&duration={duration}
  if (!customQuery?.trim() && cleanTitle && primaryArtist && durationSec >= 1 && durationSec <= 3600) {
    const getAttempts: Array<{ track: string; artist: string }> = [{ track: title, artist }];
    if (cleanTitle !== title || primaryArtist !== artist) {
      getAttempts.push({ track: cleanTitle, artist: primaryArtist });
    }

    for (const attempt of getAttempts) {
      const qs = new URLSearchParams({
        track_name: attempt.track,
        artist_name: attempt.artist,
        duration: String(durationSec),
      });
      if (!unknownAlbum && album && attempt.track === title) {
        qs.set('album_name', album);
      }

      const getRes = await fetchJsonResponse<LrclibItem>(
        `${LRCLIB_GET_URL}?${qs.toString()}`,
        { timeoutMs: 8000, forceRefresh },
      );

      if (getRes.ok && getRes.data && typeof getRes.data.id === 'number') {
        const cand = buildLrclibCandidate(getRes.data, {
          trackTitle: title,
          trackArtist: artist,
          durationSec,
          exactEndpointMatch: true,
        });
        if (cand) {
          seenIds.add(getRes.data.id);
          candidates.push(cand);
          break;
        }
      }

      // If album_name caused strict 404, retry without album_name
      if (!getRes.ok && getRes.status === 404 && qs.has('album_name')) {
        qs.delete('album_name');
        const retryRes = await fetchJsonResponse<LrclibItem>(
          `${LRCLIB_GET_URL}?${qs.toString()}`,
          { timeoutMs: 8000, forceRefresh },
        );
        if (retryRes.ok && retryRes.data && typeof retryRes.data.id === 'number') {
          const cand = buildLrclibCandidate(retryRes.data, {
            trackTitle: title,
            trackArtist: artist,
            durationSec,
            exactEndpointMatch: true,
          });
          if (cand) {
            seenIds.add(retryRes.data.id);
            candidates.push(cand);
            break;
          }
        }
      }
    }
  }

  // 2B. Fallback (or alternatives) via /api/search?q={title} {artist} ranked by closest duration
  const exactAlreadySynced = candidates.some((c) => c.hasWordSync || c.isSynced);
  if (!exactAlreadySynced || customQuery?.trim()) {
    const q = customQuery?.trim() || [cleanTitle, primaryArtist].filter(Boolean).join(' ');
    if (q) {
      const searchRes = await fetchJsonResponse<LrclibItem[]>(
        `${LRCLIB_SEARCH_URL}?q=${encodeURIComponent(q)}`,
        { timeoutMs: 8000, forceRefresh },
      );

      if (searchRes.ok && Array.isArray(searchRes.data)) {
        for (const item of searchRes.data) {
          if (!item || typeof item.id !== 'number' || seenIds.has(item.id)) continue;
          const cand = buildLrclibCandidate(item, {
            trackTitle: title,
            trackArtist: artist,
            durationSec,
            customQuery,
          });
          if (cand) {
            seenIds.add(item.id);
            candidates.push(cand);
          }
        }
      } else if (!searchRes.ok) {
        throw new Error(`LRCLIB search HTTP ${searchRes.status}`);
      }
    }
  }

  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const diffA = a.durationDiffSec ?? 9999;
    const diffB = b.durationDiffSec ?? 9999;
    return diffA - diffB;
  });

  return candidates.slice(0, 8);
}

/**
 * Multi-source online lyrics pipeline matching by title, artist, and exact duration:
 * 1. Apple Music TTML via BetterLyrics (boidu.dev) & Paxsenix (paxsenix.org)
 * 2. LRCLIB fallback (/api/get exact duration -> /api/search ranked by closest duration,
 *    parsing lyricsfile when hasWordSync is true, or syncedLyrics LRC timestamps otherwise)
 */
export async function searchOnlineTtmlMatches(params: {
  title: string;
  artist: string;
  album?: string;
  duration?: number;
  customQuery?: string;
  forceRefresh?: boolean;
  includeAlternatives?: boolean;
  onStatus?: (message: string) => void;
}): Promise<OnlineTtmlSearchResult> {
  const {
    title,
    artist,
    album,
    duration = 0,
    customQuery,
    forceRefresh = false,
    includeAlternatives = false,
    onStatus,
  } = params;

  const durationSec =
    typeof duration === 'number' && Number.isFinite(duration) && duration > 0
      ? Math.round(duration)
      : 0;

  const errors: string[] = [];
  const matches: OnlineTtmlCandidate[] = [];
  const emitStatus = (msg: string) => onStatus?.(msg);

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const msg = 'Offline: unable to search online lyrics providers.';
    emitStatus(msg);
    return {
      status: 'offline',
      matches: [],
      statusMessage: msg,
      errors: [msg],
    };
  }

  // 1A. Explicit Apple Music TTML via iTunes Search (trackExplicitness === 'explicit') + Paxsenix
  emitStatus('Searching Apple Music Explicit TTML (iTunes + Paxsenix)...');
  let paxMatch: OnlineTtmlCandidate | null = null;
  try {
    paxMatch = await queryPaxsenixTtml({
      title,
      artist,
      album,
      durationSec,
      customQuery,
      forceRefresh,
    });
    if (paxMatch) {
      matches.push(paxMatch);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    errors.push(`Paxsenix: ${msg}`);
    console.warn('[OnlineLyrics] Paxsenix failed:', err);
  }

  const paxIsExplicitUncensored = Boolean(
    paxMatch &&
      paxMatch.inlineTtml &&
      (paxMatch.trackExplicitness === 'explicit' || countMaskedProfanity(paxMatch.inlineTtml) === 0),
  );

  // 1B. Fallback to BetterLyrics (lyrics-api.boidu.dev) if Paxsenix missed, returned censored text, or alternatives requested
  if (!paxIsExplicitUncensored || includeAlternatives) {
    emitStatus(
      paxMatch
        ? 'Checking BetterLyrics Apple Music TTML...'
        : 'Searching Apple Music TTML (BetterLyrics fallback)...',
    );
    try {
      const boiduMatch = await queryBetterLyricsTtml({
        title,
        artist,
        album,
        durationSec,
        customQuery,
        forceRefresh,
      });
      if (boiduMatch) {
        matches.push(boiduMatch);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`BetterLyrics: ${msg}`);
      console.warn('[OnlineLyrics] BetterLyrics failed:', err);
    }
  }

  const foundAppleTtml = matches.length > 0;

  // 2. LRCLIB fallback if no Apple Music TTML found (or to gather manual alternatives)
  if (!foundAppleTtml || includeAlternatives) {
    emitStatus(
      foundAppleTtml
        ? 'Found Apple Music TTML · Checking LRCLIB alternatives...'
        : 'No Apple Music TTML found · Checking LRCLIB...',
    );
    try {
      const lrclibMatches = await queryLrclibPipeline({
        title,
        artist,
        album,
        durationSec,
        customQuery,
        forceRefresh,
      });
      matches.push(...lrclibMatches);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`LRCLIB: ${msg}`);
      console.warn('[OnlineLyrics] LRCLIB failed:', err);
    }
  }

  matches.sort((a, b) => {
    const aTtml = a.source !== 'lrclib' ? 1 : 0;
    const bTtml = b.source !== 'lrclib' ? 1 : 0;
    if (bTtml !== aTtml) return bTtml - aTtml;
    return b.score - a.score;
  });

  if (matches.length === 0 && errors.length > 0) {
    const errMsg = errors[0];
    emitStatus(errMsg);
    return {
      status: 'error',
      matches: [],
      statusMessage: errMsg,
      errors,
    };
  }

  const summary =
    matches.length > 0
      ? matches[0].source === 'paxsenix'
        ? `Matched Apple Music${matches[0].trackExplicitness === 'explicit' ? ' Explicit' : ''} TTML (Paxsenix)${matches.length > 1 ? ` + ${matches.length - 1} alternatives` : ''}`
        : matches[0].source === 'betterlyrics'
          ? `Matched Apple Music${matches[0].trackExplicitness === 'explicit' ? ' Explicit' : ''} TTML (BetterLyrics)${matches.length > 1 ? ` + ${matches.length - 1} alternatives` : ''}`
          : `Found ${matches.length} LRCLIB ${matches.length === 1 ? 'match' : 'matches'}`
      : 'No matching lyrics found for this track and duration.';

  emitStatus(summary);
  return {
    status: 'ok',
    matches,
    statusMessage: summary,
    errors,
  };
}

export async function fetchAndParseAmllTtml(params: {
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
    const rawLyricText = candidate.inlineTtml ?? candidate.inlineLrcOrPlain;
    let fromCache = false;

    let textToParse = rawLyricText;
    if (!textToParse) {
      const cached = await getOnlineCacheValue<CachedLyricsRecord>(fileCacheKey);
      if (cached?.lyricsText) {
        textToParse = cached.lyricsText;
        fromCache = true;
      }
    }

    if (!textToParse) {
      const detail = `No lyrics payload available for ${cacheId}.`;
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
      candidate.source === 'betterlyrics'
        ? 'Apple Music TTML (BetterLyrics)'
        : candidate.source === 'paxsenix'
          ? 'Apple Music TTML (Paxsenix)'
          : parsed.format === 'ttml'
            ? 'LRCLIB word-synced lyrics'
            : parsed.syncedLyrics?.length
              ? 'LRCLIB LRC synced lyrics'
              : 'LRCLIB lyrics';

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
    console.error('[OnlineLyrics] Parse/cache error:', err);
    return {
      status: 'error',
      rawLyricFile: cacheId,
      message: detail,
      errorDetail: detail,
    };
  }
}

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
