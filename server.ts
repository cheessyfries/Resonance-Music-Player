import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const REQUEST_TIMEOUT_MS = 9000;

interface ItunesTrackResult {
  trackId?: number;
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  trackTimeMillis?: number;
  trackExplicitness?: 'explicit' | 'cleaned' | 'notExplicit' | string;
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

interface PaxsenixLyricsPayload {
  ttmlContent?: string;
  content?: PaxsenixLineItem[] | string;
  lrc?: string;
  error?: boolean | string;
  message?: string;
}

function normalizeText(input: string, stripBrackets = true): string {
  let s = input
    .normalize('NFKC')
    .replace(/[\u2018\u2019\u02BC`]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

  if (stripBrackets) {
    s = s.replace(/\s*[\(\[\uFF08\u3010][^\)\]\uFF09\u3011]*[\)\]\uFF09\u3011]/g, ' ');
    s = s.replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.+$/i, ' ');
  }

  return s
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatTtmlClockMs(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const mins = Math.floor(clamped / 60000);
  const secs = Math.floor((clamped % 60000) / 1000);
  const frac = clamped % 1000;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(frac).padStart(3, '0')}`;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildTtmlFromPaxsenixContent(lines: PaxsenixLineItem[]): string | null {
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

async function fetchJsonWithTimeout(url: string, timeoutMs = REQUEST_TIMEOUT_MS): Promise<{
  status: number;
  ok: boolean;
  text: string;
}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      headers: {
        Accept: 'application/json, text/plain, */*',
        'User-Agent': 'ToneAudioPlayer/1.0',
      },
      signal: controller.signal,
    });
    const text = await response.text();
    return {
      status: response.status,
      ok: response.ok,
      text,
    };
  } finally {
    clearTimeout(timer);
  }
}

function scoreItunesCandidate(
  item: ItunesTrackResult,
  targetTitle: string,
  targetArtist: string,
  targetAlbum: string,
  targetDurationSec: number,
  customQuery: string,
): number {
  const itemTitle = item.trackName?.trim() || '';
  const itemArtist = item.artistName?.trim() || '';
  if (!itemTitle || !item.trackId) return -999;

  const itemTitleRaw = normalizeText(itemTitle, false);
  const itemTitleClean = normalizeText(itemTitle, true);
  const targetTitleRaw = normalizeText(targetTitle || customQuery, false);
  const targetTitleClean = normalizeText(targetTitle || customQuery, true);

  let titleScore = 0;
  if (targetTitleRaw && itemTitleRaw === targetTitleRaw) {
    titleScore = 130;
  } else if (targetTitleClean && itemTitleClean === targetTitleClean) {
    titleScore = 115;
  } else if (
    targetTitleClean.length >= 3 &&
    (itemTitleClean.includes(targetTitleClean) || targetTitleClean.includes(itemTitleClean))
  ) {
    titleScore = 65;
  } else if (customQuery) {
    const combined = `${itemTitleClean} ${normalizeText(itemArtist, true)}`.trim();
    const qTokens = normalizeText(customQuery, true).split(' ').filter((t) => t.length >= 2);
    if (qTokens.length > 0 && qTokens.every((tok) => combined.includes(tok))) {
      titleScore = 70;
    }
  }

  if (titleScore === 0) return -999;

  let artistScore = 0;
  const targetArtistNorm = normalizeText(targetArtist, true);
  const isUnknownArtist =
    !targetArtistNorm || targetArtistNorm === 'unknown artist' || targetArtistNorm === 'unknown';
  if (!isUnknownArtist) {
    const itemArtistNorm = normalizeText(itemArtist, true);
    if (itemArtistNorm === targetArtistNorm) {
      artistScore = 110;
    } else if (
      itemArtistNorm.includes(targetArtistNorm) ||
      targetArtistNorm.includes(itemArtistNorm)
    ) {
      artistScore = 80;
    } else {
      const targetTokens = targetArtistNorm.split(' ').filter((t) => t.length >= 2);
      const overlap = targetTokens.filter((t) => itemArtistNorm.includes(t)).length;
      artistScore = overlap > 0 ? 45 : -45;
    }
  }

  let durationScore = 0;
  if (targetDurationSec > 0 && typeof item.trackTimeMillis === 'number' && item.trackTimeMillis > 0) {
    const candSec = item.trackTimeMillis / 1000;
    const diff = Math.abs(candSec - targetDurationSec);
    if (diff <= 1.5) durationScore = 160;
    else if (diff <= 3.5) durationScore = 120;
    else if (diff <= 8) durationScore = 65;
    else if (diff <= 20) durationScore = 10;
    else durationScore = -120;
  }

  let albumScore = 0;
  const targetAlbumNorm = normalizeText(targetAlbum, true);
  if (
    targetAlbumNorm &&
    targetAlbumNorm !== 'unknown album' &&
    item.collectionName &&
    normalizeText(item.collectionName, true) === targetAlbumNorm
  ) {
    albumScore = 20;
  }

  // Penalize instrumental/karaoke/tribute tracks unless target title asked for them
  let versionPenalty = 0;
  const targetLower = (targetTitle || customQuery).toLowerCase();
  const itemLower = `${itemTitle} ${item.collectionName || ''}`.toLowerCase();
  for (const tag of ['instrumental', 'karaoke', 'tribute', 'originally performed']) {
    if (itemLower.includes(tag) && !targetLower.includes(tag)) {
      versionPenalty -= 400;
    }
  }

  // Strongly prioritize explicit (uncensored) edition when title/artist match
  let explicitScore = 0;
  if (item.trackExplicitness === 'explicit') {
    explicitScore = 350;
  } else if (item.trackExplicitness === 'cleaned') {
    explicitScore = 10;
  }

  return titleScore + artistScore + durationScore + albumScore + versionPenalty + explicitScore;
}

async function discoverExplicitAppleMusicTracks(
  searchTerm: string,
): Promise<ItunesTrackResult[]> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    let html = '';
    try {
      const res = await fetch(
        `https://music.apple.com/us/search?term=${encodeURIComponent(searchTerm)}`,
        {
          headers: {
            Accept: 'text/html,application/xhtml+xml',
            'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
          },
          signal: controller.signal,
        },
      );
      if (!res.ok) return [];
      html = await res.text();
    } finally {
      clearTimeout(timer);
    }

    const match = html.match(/id="serialized-server-data"[^>]*>([\s\S]*?)<\/script>/);
    if (!match?.[1]) return [];
    const data = JSON.parse(match[1]) as unknown;

    const explicitIds: string[] = [];
    const seen = new Set<string>();
    const walk = (node: unknown) => {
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
    const lookupRes = await fetchJsonWithTimeout(
      `https://itunes.apple.com/lookup?id=${explicitIds.slice(0, 8).join(',')}`,
      5000,
    );
    if (!lookupRes.ok) return [];
    const lookupJson = JSON.parse(lookupRes.text) as { results?: ItunesTrackResult[] };
    return Array.isArray(lookupJson.results) ? lookupJson.results : [];
  } catch {
    return [];
  }
}

const MAX_MODULE_FETCH_BYTES = 2 * 1024 * 1024;

function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip.toLowerCase().replace(/^::ffff:/, '');
  if (net.isIPv4(normalized)) {
    const parts = normalized.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }

  if (net.isIPv6(normalized)) {
    if (
      normalized === '::' ||
      normalized === '::1' ||
      normalized.startsWith('fc') ||
      normalized.startsWith('fd') ||
      normalized.startsWith('fe80') ||
      normalized.startsWith('ff')
    ) {
      return true;
    }
    return false;
  }

  return true;
}

async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid URL format.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only HTTP and HTTPS module URLs are allowed.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Module URLs cannot include embedded credentials.');
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error('Private or local module hosts are not allowed.');
  }

  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('Private or loopback IP addresses are not allowed.');
    }
    return parsed;
  }

  const resolved = await dns.lookup(host, { all: true });
  if (!resolved || resolved.length === 0) {
    throw new Error('Could not resolve module host.');
  }
  for (const entry of resolved) {
    if (isPrivateOrReservedIp(entry.address)) {
      throw new Error('Module host resolves to a restricted network address.');
    }
  }
  return parsed;
}

async function fetchPublicTextWithRedirectCheck(initialUrl: string): Promise<{
  status: number;
  text: string;
}> {
  let currentUrl = initialUrl;
  for (let hop = 0; hop < 4; hop++) {
    const validated = await assertSafePublicUrl(currentUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(validated.toString(), {
        headers: {
          Accept: 'application/json, text/javascript, application/javascript, text/plain, */*',
          'User-Agent': 'ToneAudioPlayer/1.0',
        },
        redirect: 'manual',
        signal: controller.signal,
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) {
          throw new Error(`Upstream HTTP ${response.status} redirect without Location header.`);
        }
        currentUrl = new URL(location, validated).toString();
        continue;
      }

      if (!response.ok) {
        return { status: response.status, text: `Upstream HTTP ${response.status}` };
      }

      const contentLength = Number(response.headers.get('content-length') || '0');
      if (Number.isFinite(contentLength) && contentLength > MAX_MODULE_FETCH_BYTES) {
        throw new Error('Remote module file exceeds 2 MB limit.');
      }

      const buf = await response.arrayBuffer();
      if (buf.byteLength > MAX_MODULE_FETCH_BYTES) {
        throw new Error('Remote module file exceeds 2 MB limit.');
      }

      return {
        status: response.status,
        text: new TextDecoder().decode(buf),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error('Too many redirects while fetching module URL.');
}

async function startServer() {
  const app = express();

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Safe remote module/index.json fetch fallback when upstream host lacks CORS headers
  app.get('/api/modules/fetch', async (req, res) => {
    const targetUrl = String(req.query.url ?? '').trim();
    if (!targetUrl) {
      res.status(400).json({ ok: false, error: 'Missing url parameter.' });
      return;
    }

    try {
      const result = await fetchPublicTextWithRedirectCheck(targetUrl);
      if (result.status < 200 || result.status >= 300) {
        res.status(result.status).json({ ok: false, error: result.text });
        return;
      }
      res.json({ ok: true, content: result.text });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const isValidationError =
        message.includes('Invalid URL') ||
        message.includes('Only HTTP') ||
        message.includes('not allowed') ||
        message.includes('credentials');
      res.status(isValidationError ? 400 : 502).json({ ok: false, error: message });
    }
  });

  // 1A. BetterLyrics Apple Music TTML proxy (avoids missing upstream CORS headers in browsers)
  app.get('/api/lyrics/boidu', async (req, res) => {
    const s = String(req.query.s ?? req.query.title ?? '').trim();
    const a = String(req.query.a ?? req.query.artist ?? '').trim();
    const al = String(req.query.al ?? req.query.album ?? '').trim();
    const dRaw = Number(req.query.d ?? req.query.duration ?? 0);
    const d = Number.isFinite(dRaw) && dRaw > 0 ? Math.round(dRaw) : 0;

    if (!s) {
      res.status(400).json({ ok: false, error: 'Missing track title parameter (s).' });
      return;
    }

    const params = new URLSearchParams();
    params.set('s', s);
    if (a) params.set('a', a);
    if (al) params.set('al', al);
    if (d > 0) params.set('d', String(d));

    const upstreamUrl = `https://lyrics-api.boidu.dev/getLyrics?${params.toString()}`;
    try {
      const upstream = await fetchJsonWithTimeout(upstreamUrl);
      if (!upstream.ok) {
        res.status(upstream.status).json({
          ok: false,
          source: 'betterlyrics',
          error: `BetterLyrics HTTP ${upstream.status}`,
        });
        return;
      }

      const data = JSON.parse(upstream.text) as { ttml?: unknown; error?: unknown };
      if (typeof data.ttml === 'string' && data.ttml.trim()) {
        res.json({
          ok: true,
          source: 'betterlyrics',
          ttml: data.ttml,
        });
        return;
      }

      res.status(404).json({
        ok: false,
        source: 'betterlyrics',
        error: typeof data.error === 'string' ? data.error : 'No TTML returned by BetterLyrics.',
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(502).json({ ok: false, source: 'betterlyrics', error: message });
    }
  });

  // 1B-pre. Explicit Apple Music track discovery proxy (used in browser preview when CapacitorHttp is absent)
  app.get('/api/lyrics/apple-explicit', async (req, res) => {
    const term = String(req.query.term ?? '').trim();
    if (!term) {
      res.status(400).json({ ok: false, error: 'Missing term parameter.' });
      return;
    }
    try {
      const results = await discoverExplicitAppleMusicTracks(term);
      res.json({ ok: true, results });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(502).json({ ok: false, error: message, results: [] });
    }
  });

  // 1B. Paxsenix Apple Music TTML lookup (resolves exact duration-matched Apple Music ID via iTunes Search)
  app.get('/api/lyrics/paxsenix', async (req, res) => {
    const title = String(req.query.title ?? req.query.s ?? '').trim();
    const artist = String(req.query.artist ?? req.query.a ?? '').trim();
    const album = String(req.query.album ?? req.query.al ?? '').trim();
    const customQuery = String(req.query.q ?? '').trim();
    const explicitId = String(req.query.id ?? '').trim();
    const durRaw = Number(req.query.duration ?? req.query.d ?? 0);
    const durationSec = Number.isFinite(durRaw) && durRaw > 0 ? Math.round(durRaw) : 0;

    if (!explicitId && !title && !customQuery) {
      res.status(400).json({ ok: false, error: 'Missing title, q, or id parameter.' });
      return;
    }

    try {
      let rankedTracks: Array<{
        id: string;
        title: string;
        artist: string;
        album?: string;
        durationSec?: number;
        trackExplicitness?: string;
        score: number;
      }> = [];

      if (explicitId) {
        rankedTracks = [
          {
            id: explicitId,
            title: title || 'Apple Music Track',
            artist: artist || 'Unknown Artist',
            album: album || undefined,
            durationSec: durationSec || undefined,
            score: 300,
          },
        ];
      } else {
        const searchTerm = customQuery || [title, artist].filter(Boolean).join(' ');
        const itunesUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(searchTerm)}&entity=song&country=us&limit=10`;
        const itunesRes = await fetchJsonWithTimeout(itunesUrl);
        if (!itunesRes.ok) {
          res.status(itunesRes.status).json({
            ok: false,
            source: 'paxsenix',
            error: `Apple Music catalog search HTTP ${itunesRes.status}`,
          });
          return;
        }

        const parsed = JSON.parse(itunesRes.text) as { results?: ItunesTrackResult[] };
        let items = Array.isArray(parsed.results) ? parsed.results : [];

        const hasExplicitInItunes = items.some((x) => x.trackExplicitness === 'explicit');
        if (!hasExplicitInItunes) {
          const discoveredExplicit = await discoverExplicitAppleMusicTracks(searchTerm);
          if (discoveredExplicit.length > 0) {
            const seenIds = new Set(items.map((x) => x.trackId).filter(Boolean));
            const merged = [...discoveredExplicit.filter((x) => x.trackId && !seenIds.has(x.trackId)), ...items];
            items = merged;
          }
        }

        rankedTracks = items
          .map((item) => ({
            id: item.trackId ? String(item.trackId) : '',
            title: item.trackName?.trim() || '',
            artist: item.artistName?.trim() || '',
            album: item.collectionName?.trim() || undefined,
            durationSec:
              typeof item.trackTimeMillis === 'number' && item.trackTimeMillis > 0
                ? Math.round(item.trackTimeMillis / 1000)
                : undefined,
            trackExplicitness: item.trackExplicitness,
            score: scoreItunesCandidate(item, title, artist, album, durationSec, customQuery),
          }))
          .filter((c) => Boolean(c.id) && c.score > 20)
          .sort((a, b) => b.score - a.score)
          .slice(0, 4);
      }

      if (rankedTracks.length === 0) {
        res.status(404).json({
          ok: false,
          source: 'paxsenix',
          error: 'No matching Apple Music catalog track found for this duration/title.',
        });
        return;
      }

      let lastErr = 'Paxsenix returned no TTML lyrics.';
      for (const candidate of rankedTracks.slice(0, 2)) {
        try {
          const basePaxUrl = `https://lyrics.paxsenix.org/apple-music/lyrics?id=${encodeURIComponent(candidate.id)}`;
          let ttml: string | null = null;

          for (const paxUrl of [`${basePaxUrl}&ttml=true&v=2`, `${basePaxUrl}&ttml=true`, basePaxUrl]) {
            const paxRes = await fetchJsonWithTimeout(paxUrl);
            if (!paxRes.ok) {
              lastErr = `Paxsenix HTTP ${paxRes.status}`;
              continue;
            }
            const rawTrimmed = paxRes.text.trim();
            if (
              !rawTrimmed.startsWith('{') &&
              !rawTrimmed.startsWith('[') &&
              (rawTrimmed.startsWith('<tt') || rawTrimmed.startsWith('<?xml') || /<(?:[\w-]+:)?tt\b/i.test(rawTrimmed) || /\bbegin\s*=/i.test(rawTrimmed))
            ) {
              ttml = rawTrimmed;
              break;
            }

            let payload: (PaxsenixLyricsPayload & { ttml?: string; lyrics?: string; data?: Record<string, unknown> }) | null = null;
            try {
              payload = JSON.parse(rawTrimmed) as PaxsenixLyricsPayload & {
                ttml?: string;
                lyrics?: string;
                data?: Record<string, unknown>;
              };
            } catch {
              payload = null;
            }
            if (!payload) continue;
            if (payload.error) {
              lastErr = typeof payload.message === 'string' ? payload.message : 'Paxsenix returned an error.';
              continue;
            }

            const dataObj =
              payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)
                ? payload.data
                : null;
            const candidates = [
              payload.ttml,
              dataObj?.ttml,
              payload.ttmlContent,
              dataObj?.ttmlContent,
              typeof payload.content === 'string' ? payload.content : undefined,
              typeof dataObj?.content === 'string' ? dataObj.content : undefined,
              payload.lyrics,
              dataObj?.lyrics,
            ];
            for (const c of candidates) {
              if (typeof c === 'string') {
                const cTrim = c.trim();
                if (cTrim.startsWith('<tt') || cTrim.startsWith('<?xml') || /\bbegin\s*=/i.test(cTrim)) {
                  ttml = cTrim;
                  break;
                }
              }
            }

            if (!ttml && Array.isArray(payload.content)) {
              ttml = buildTtmlFromPaxsenixContent(payload.content);
            }
            if (!ttml && Array.isArray(dataObj?.content)) {
              ttml = buildTtmlFromPaxsenixContent(dataObj.content as PaxsenixLineItem[]);
            }
            if (ttml) break;
          }

          if (ttml) {
            res.json({
              ok: true,
              source: 'paxsenix',
              ttml,
              match: candidate,
            });
            return;
          }
        } catch (err) {
          lastErr = err instanceof Error ? err.message : String(err);
        }
      }

      res.status(404).json({
        ok: false,
        source: 'paxsenix',
        error: lastErr,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(502).json({ ok: false, source: 'paxsenix', error: message });
    }
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get(/^(?!\/api(?:\/|$)).*/, (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Tone server running on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
