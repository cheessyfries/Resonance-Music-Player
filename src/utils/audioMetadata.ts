import type { LyricLine, LyricWordSpan } from '../types/audio';

export interface ParsedAudioMetadata {
  title: string;
  artist: string;
  albumArtist?: string;
  album: string;
  trackNumber?: number;
  duration: number;
  format: string;
  bitrateKbps: number;
  sampleRate?: number;
  bitDepth?: number;
  artworkBlob?: Blob;
  artworkDataUrl?: string;
  audioBlob: Blob;
  lyricsRaw?: string;
  syncedLyrics?: LyricLine[];
}

const SUPPORTED_EXTENSIONS = new Set([
  'mp3',
  'm4a',
  'mp4',
  'aac',
  'alac',
  'flac',
  'wav',
  'wave',
  'aiff',
  'aif',
  'aifc',
  'ogg',
  'oga',
  'opus',
  'webm',
]);

export function isSupportedAudioFile(file: File): boolean {
  const ext = getFileExtension(file.name);
  if (SUPPORTED_EXTENSIONS.has(ext)) return true;
  if (file.type && file.type.startsWith('audio/')) return true;
  return false;
}

export function getFileExtension(fileName: string): string {
  const idx = fileName.lastIndexOf('.');
  if (idx < 0) return '';
  return fileName.slice(idx + 1).toLowerCase();
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const totalSec = Math.floor(seconds);
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${hrs}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function parseLrc(lrcText: string): LyricLine[] {
  const lines = lrcText.replace(/\r\n?/g, '\n').split('\n');
  const parsed: LyricLine[] = [];
  const timeTagRegex = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
  let sawBlankLine = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      if (parsed.length > 0) sawBlankLine = true;
      continue;
    }

    const timestamps: number[] = [];
    let match: RegExpExecArray | null;
    timeTagRegex.lastIndex = 0;

    while ((match = timeTagRegex.exec(rawLine)) !== null) {
      const minutes = parseInt(match[1], 10);
      const seconds = parseInt(match[2], 10);
      const fracStr = match[3] || '0';
      const ms =
        fracStr.length === 1
          ? parseInt(fracStr, 10) * 100
          : fracStr.length === 2
            ? parseInt(fracStr, 10) * 10
            : parseInt(fracStr.slice(0, 3), 10);

      timestamps.push(minutes * 60000 + seconds * 1000 + ms);
    }

    if (timestamps.length > 0) {
      const text = rawLine.replace(timeTagRegex, '').trim();
      for (const timeMs of timestamps) {
        parsed.push({
          startTime: timeMs / 1000,
          timeMs,
          text,
          stanzaBreakBefore: sawBlankLine,
        });
        sawBlankLine = false;
      }
    }
  }

  parsed.sort((a, b) => a.startTime - b.startTime);
  for (let i = 0; i < parsed.length; i++) {
    const next = parsed[i + 1];
    if (next && next.startTime > parsed[i].startTime) {
      parsed[i].endTime = next.startTime;
      parsed[i].endMs = next.timeMs;
    }
  }
  return parsed;
}

export function parseTtmlTimestamp(
  raw: string | null | undefined,
  tickRate = 1,
  frameRate = 30,
  options?: { treatRawNumericAsMs?: boolean; audioDurationSec?: number },
): number | null {
  if (!raw) return null;
  const val = raw.trim().replace(/^\+/, '');
  if (!val) return null;

  const normalizeSeconds = (sec: number): number | null => {
    if (!Number.isFinite(sec)) return null;
    const dur = options?.audioDurationSec;
    if (sec > 36000 && (!dur || dur <= 36000)) {
      return Math.max(0, sec / 1000);
    }
    return Math.max(0, sec);
  };

  // Offset-time formats: 12.5s, 12500ms, 1.5m, 0.5h, 1200t, 45f
  const offsetMatch = val.match(/^(\d+(?:[.,]\d+)?)(ms|s|m|h|t|f)$/i);
  if (offsetMatch) {
    const num = parseFloat(offsetMatch[1].replace(',', '.'));
    const unit = offsetMatch[2].toLowerCase();
    if (!Number.isFinite(num)) return null;
    if (unit === 'ms') return Math.max(0, num / 1000);
    if (unit === 's') return normalizeSeconds(num);
    if (unit === 'm') return normalizeSeconds(num * 60);
    if (unit === 'h') return normalizeSeconds(num * 3600);
    if (unit === 't') return normalizeSeconds(num / (tickRate || 1));
    if (unit === 'f') return normalizeSeconds(num / (frameRate || 30));
  }

  // Raw numeric timestamps without unit suffix (SS.ms in seconds, or ms when integer > 1000 / > 36000)
  if (/^\d+(?:[.,]\d+)?$/.test(val)) {
    const hasDecimal = val.includes('.') || val.includes(',');
    const num = parseFloat(val.replace(',', '.'));
    if (!Number.isFinite(num)) return null;
    if (options?.treatRawNumericAsMs) {
      return Math.max(0, num / 1000);
    }
    const dur = options?.audioDurationSec;
    if (
      !hasDecimal &&
      num > 1000 &&
      (!dur || dur <= 0 || dur < 1000 || num > dur * 1.25)
    ) {
      return Math.max(0, num / 1000);
    }
    return normalizeSeconds(num);
  }

  // Clock-time formats: HH:MM:SS(.mmm | :ff) or MM:SS(.mmm)
  const parts = val.split(':');
  if (parts.length === 3) {
    const hrs = parseInt(parts[0], 10);
    const mins = parseInt(parts[1], 10);
    const secStr = parts[2].replace(',', '.').replace(/s$/i, '');
    const secs = parseFloat(secStr);
    if (Number.isFinite(hrs) && Number.isFinite(mins) && Number.isFinite(secs)) {
      return normalizeSeconds(hrs * 3600 + mins * 60 + secs);
    }
  } else if (parts.length === 2) {
    const mins = parseInt(parts[0], 10);
    const secStr = parts[1].replace(',', '.').replace(/s$/i, '');
    const secs = parseFloat(secStr);
    if (Number.isFinite(mins) && Number.isFinite(secs)) {
      return normalizeSeconds(mins * 60 + secs);
    }
  } else if (parts.length === 4) {
    const hrs = parseInt(parts[0], 10);
    const mins = parseInt(parts[1], 10);
    const secs = parseInt(parts[2], 10);
    const frames = parseInt(parts[3], 10);
    if (
      Number.isFinite(hrs) &&
      Number.isFinite(mins) &&
      Number.isFinite(secs) &&
      Number.isFinite(frames)
    ) {
      return normalizeSeconds(hrs * 3600 + mins * 60 + secs + frames / (frameRate || 30));
    }
  }

  return null;
}

export const parseTtmlTimestampToSeconds = parseTtmlTimestamp;

function isNonLyricRoleElement(el: Element): boolean {
  const role = (
    el.getAttribute('ttm:role') ||
    el.getAttributeNS('http://www.w3.org/ns/ttml#metadata', 'role') ||
    el.getAttribute('role') ||
    ''
  )
    .trim()
    .toLowerCase();
  return (
    role === 'x-translation' ||
    role === 'x-roman' ||
    role === 'translation' ||
    role === 'romanization'
  );
}

function collectElementText(el: Element): string {
  let out = '';
  for (let i = 0; i < el.childNodes.length; i++) {
    const node = el.childNodes[i];
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.textContent ?? '';
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const child = node as Element;
      if (isNonLyricRoleElement(child)) continue;
      const tag = (child.localName || child.tagName).toLowerCase();
      if (tag === 'br' || tag.endsWith(':br')) {
        out += ' ';
      } else {
        out += collectElementText(child);
      }
    }
  }
  return out;
}

function extractElementText(el: Element): string {
  return collectElementText(el).replace(/\s+/g, ' ').trim();
}

function extractTtmlWords(
  root: Element,
  tickRate: number,
  frameRate: number,
  inheritedBeginSec: number | null,
  inheritedEndSec: number | null,
  tsOptions?: { treatRawNumericAsMs?: boolean; audioDurationSec?: number },
): LyricWordSpan[] {
  const tokens: LyricWordSpan[] = [];

  function walk(node: Node, curBeginSec: number | null, curEndSec: number | null) {
    if (node.nodeType === Node.TEXT_NODE) {
      const raw = (node.textContent ?? '').replace(/[\r\n\t]+/g, ' ');
      if (!raw) return;
      if (/^\s+$/.test(raw)) {
        if (tokens.length > 0 && !tokens[tokens.length - 1].text.endsWith(' ')) {
          tokens[tokens.length - 1].text += ' ';
        }
        return;
      }
      const normalized = raw.replace(/\s{2,}/g, ' ');
      if (curBeginSec !== null) {
        tokens.push({
          startTime: curBeginSec,
          endTime: curEndSec ?? undefined,
          timeMs: Math.round(curBeginSec * 1000),
          endMs: curEndSec !== null ? Math.round(curEndSec * 1000) : undefined,
          text: normalized,
        });
      } else if (tokens.length > 0) {
        tokens[tokens.length - 1].text += normalized;
      } else {
        const startSec = inheritedBeginSec ?? -1;
        tokens.push({
          startTime: startSec,
          endTime: inheritedEndSec ?? undefined,
          timeMs: startSec >= 0 ? Math.round(startSec * 1000) : -1,
          endMs: inheritedEndSec !== null ? Math.round(inheritedEndSec * 1000) : undefined,
          text: normalized,
        });
      }
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    if (isNonLyricRoleElement(el)) return;
    const tag = (el.localName || el.tagName).toLowerCase();
    if (tag === 'br' || tag.endsWith(':br')) {
      if (tokens.length > 0 && !tokens[tokens.length - 1].text.endsWith(' ')) {
        tokens[tokens.length - 1].text += ' ';
      }
      return;
    }

    const elBeginSec =
      parseTtmlTimestamp(getTtmlAttribute(el, 'begin'), tickRate, frameRate, tsOptions) ??
      curBeginSec;
    const elDurSec = parseTtmlTimestamp(
      getTtmlAttribute(el, 'dur'),
      tickRate,
      frameRate,
      tsOptions,
    );
    const elEndSec =
      parseTtmlTimestamp(getTtmlAttribute(el, 'end'), tickRate, frameRate, tsOptions) ??
      (elBeginSec !== null && elDurSec !== null ? elBeginSec + elDurSec : curEndSec);

    for (let i = 0; i < el.childNodes.length; i++) {
      walk(el.childNodes[i], elBeginSec, elEndSec);
    }
  }

  for (let i = 0; i < root.childNodes.length; i++) {
    walk(root.childNodes[i], null, null);
  }

  // Backfill any leading untimed text node with the first timed word timestamp
  const firstTimed = tokens.find((t) => t.startTime >= 0);
  if (!firstTimed) return [];
  for (const t of tokens) {
    if (t.startTime < 0) {
      t.startTime = firstTimed.startTime;
      t.timeMs = firstTimed.timeMs;
    }
  }

  if (tokens.length > 0) {
    tokens[0].text = tokens[0].text.replace(/^\s+/, '');
    tokens[tokens.length - 1].text = tokens[tokens.length - 1].text.replace(/\s+$/, '');
    const lastToken = tokens[tokens.length - 1];
    if (
      lastToken.endTime === undefined &&
      inheritedEndSec !== null &&
      Number.isFinite(inheritedEndSec) &&
      inheritedEndSec > lastToken.startTime
    ) {
      lastToken.endTime = inheritedEndSec;
      lastToken.endMs = Math.round(inheritedEndSec * 1000);
    }
  }

  return tokens.filter((t) => t.text.length > 0);
}

export function isTtmlText(text: string): boolean {
  const trimmed = text.replace(/^\uFEFF/, '').trim();
  if (!trimmed || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return false;
  }
  return (
    /<(?:[\w-]+:)?tt\b[^>]*>/i.test(trimmed) ||
    /<(?:[\w-]+:)?p\b[^>]*\b(?:[\w-]+:)?begin\s*=/i.test(trimmed) ||
    /<(?:[\w-]+:)?span\b[^>]*\b(?:[\w-]+:)?begin\s*=/i.test(trimmed)
  );
}

function getTtmlAttribute(el: Element, localName: string): string | null {
  const direct = el.getAttribute(localName);
  if (direct !== null) return direct;
  const suffix = `:${localName.toLowerCase()}`;
  for (let i = 0; i < el.attributes.length; i++) {
    const attr = el.attributes[i];
    if (
      attr.localName?.toLowerCase() === localName.toLowerCase() ||
      attr.name.toLowerCase().endsWith(suffix)
    ) {
      return attr.value;
    }
  }
  return null;
}

function getElementsByLocalTag(root: Document | Element, localName: string): Element[] {
  const lower = localName.toLowerCase();
  const seen = new Set<Element>();
  const result: Element[] = [];

  if (typeof root.getElementsByTagNameNS === 'function') {
    const nsMatches = Array.from(root.getElementsByTagNameNS('*', localName));
    for (const el of nsMatches) {
      if (!seen.has(el)) {
        seen.add(el);
        result.push(el);
      }
    }
  }

  const allMatches = Array.from(root.getElementsByTagName('*'));
  for (const el of allMatches) {
    const tag = (el.localName || el.tagName).toLowerCase();
    if ((tag === lower || tag.endsWith(`:${lower}`)) && !seen.has(el)) {
      seen.add(el);
      result.push(el);
    }
  }

  return result;
}

function parseTtmlDocument(ttmlText: string): Document {
  const parser = new DOMParser();
  const sanitized = ttmlText
    .replace(/^\uFEFF/, '')
    .trim()
    .replace(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/gi, '&amp;');

  let doc = parser.parseFromString(sanitized, 'text/xml');
  if (doc.getElementsByTagName('parsererror').length === 0) {
    return doc;
  }

  // Inject known TTML / Apple Music / AMLL namespace bindings + any undeclared XML prefixes
  const knownNs: Record<string, string> = {
    tt: 'http://www.w3.org/ns/ttml',
    ttp: 'http://www.w3.org/ns/ttml#parameter',
    tts: 'http://www.w3.org/ns/ttml#styling',
    ttm: 'http://www.w3.org/ns/ttml#metadata',
    itunes: 'http://music.apple.com/lyric-ttml-internal',
    amll: 'http://www.example.com/ns/amll',
  };

  const discoveredPrefixes = new Set<string>(Object.keys(knownNs));
  const prefixMatches = sanitized.matchAll(/<\/?([\w-]+):[\w-]+|\s([\w-]+):[\w-]+\s*=/g);
  for (const m of prefixMatches) {
    const prefix = (m[1] || m[2] || '').trim();
    if (prefix && prefix.toLowerCase() !== 'xml' && prefix.toLowerCase() !== 'xmlns') {
      discoveredPrefixes.add(prefix);
    }
  }

  const withNs = sanitized.replace(/<((?:[\w-]+:)?tt)\b([^>]*)>/i, (full, tagName, attrs) => {
    const extra: string[] = [];
    for (const prefix of discoveredPrefixes) {
      const attr = `xmlns:${prefix}`;
      if (!new RegExp(`\\b${attr}\\s*=`, 'i').test(attrs)) {
        extra.push(`${attr}="${knownNs[prefix.toLowerCase()] ?? `urn:ttml:${prefix}`}"`);
      }
    }
    if (extra.length === 0) return full;
    return `<${tagName}${attrs} ${extra.join(' ')}>`;
  });

  doc = parser.parseFromString(withNs, 'text/xml');
  if (doc.getElementsByTagName('parsererror').length === 0) {
    return doc;
  }

  return parser.parseFromString(sanitized, 'text/html');
}

function decodeBasicXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&amp;/g, '&');
}

function parseAttrValue(attrs: string, name: string): string | null {
  const re = new RegExp(`(?:^|\\s)(?:[\\w-]+:)?${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = attrs.match(re);
  return m ? (m[1] ?? m[2] ?? null) : null;
}

function parseTtmlRegexFallback(
  ttmlText: string,
  tickRate: number,
  frameRate: number,
  tsOptions: { treatRawNumericAsMs?: boolean; audioDurationSec?: number },
): { syncedLyrics: LyricLine[]; plainLines: string[] } {
  const syncedLyrics: LyricLine[] = [];
  const plainLines: string[] = [];
  const pRegex = /<((?:[\w-]+:)?p)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
  let match: RegExpExecArray | null;

  while ((match = pRegex.exec(ttmlText)) !== null) {
    const attrs = match[2] || '';
    const inner = match[3] || '';
    const words: LyricWordSpan[] = [];

    const spanRegex = /<((?:[\w-]+:)?span)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
    let spanMatch: RegExpExecArray | null;
    while ((spanMatch = spanRegex.exec(inner)) !== null) {
      const spAttrs = spanMatch[2] || '';
      const spRole = (parseAttrValue(spAttrs, 'role') || '').toLowerCase();
      if (
        spRole === 'x-translation' ||
        spRole === 'x-roman' ||
        spRole === 'translation' ||
        spRole === 'romanization'
      ) {
        continue;
      }
      const spText = decodeBasicXmlEntities(spanMatch[3].replace(/<[^>]+>/g, ''))
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/\s{2,}/g, ' ');
      const spBegin = parseTtmlTimestamp(parseAttrValue(spAttrs, 'begin'), tickRate, frameRate, tsOptions);
      const spDur = parseTtmlTimestamp(parseAttrValue(spAttrs, 'dur'), tickRate, frameRate, tsOptions);
      const spEnd =
        parseTtmlTimestamp(parseAttrValue(spAttrs, 'end'), tickRate, frameRate, tsOptions) ??
        (spBegin !== null && spDur !== null ? spBegin + spDur : null);
      if (spBegin !== null && spText.trim()) {
        words.push({
          startTime: spBegin,
          endTime: spEnd ?? undefined,
          timeMs: Math.round(spBegin * 1000),
          endMs: spEnd !== null ? Math.round(spEnd * 1000) : undefined,
          text: words.length > 0 && !spText.startsWith(' ') && !words[words.length - 1].text.endsWith(' ')
            ? ` ${spText}`
            : spText,
        });
      }
    }

    const strippedInner = inner
      .replace(/<(?:[\w-]+:)?span\b[^>]*\b(?:[\w-]+:)?role\s*=\s*(?:"(?:x-translation|x-roman|translation|romanization)"|'(?:x-translation|x-roman|translation|romanization)')[^>]*>[\s\S]*?<\/(?:[\w-]+:)?span>/gi, '')
      .replace(/<(?:[\w-]+:)?br\b[^>]*\/?>/gi, ' ')
      .replace(/<[^>]+>/g, '');
    const text = decodeBasicXmlEntities(strippedInner).replace(/\s+/g, ' ').trim();
    if (!text) continue;

    plainLines.push(text);
    const pBegin = parseTtmlTimestamp(parseAttrValue(attrs, 'begin'), tickRate, frameRate, tsOptions);
    const pDur = parseTtmlTimestamp(parseAttrValue(attrs, 'dur'), tickRate, frameRate, tsOptions);
    const pEnd =
      parseTtmlTimestamp(parseAttrValue(attrs, 'end'), tickRate, frameRate, tsOptions) ??
      (pBegin !== null && pDur !== null ? pBegin + pDur : null);
    const lineStart = pBegin ?? (words.length > 0 ? words[0].startTime : null);
    const lineEnd = pEnd ?? (words.length > 0 ? words[words.length - 1].endTime : undefined);
    const roleAttr = (parseAttrValue(attrs, 'role') || '').toLowerCase();

    if (lineStart !== null && Number.isFinite(lineStart)) {
      syncedLyrics.push({
        startTime: lineStart,
        endTime: lineEnd ?? undefined,
        timeMs: Math.round(lineStart * 1000),
        endMs: lineEnd !== undefined ? Math.round(lineEnd * 1000) : undefined,
        text,
        words: words.length > 0 ? words : undefined,
        isBackground: roleAttr === 'x-bg' || roleAttr === 'bg',
      });
    }
  }

  return { syncedLyrics, plainLines };
}

export function parseTtml(
  ttmlText: string,
  audioDurationSec?: number,
): {
  syncedLyrics: LyricLine[];
  plainText: string;
} {
  if (typeof DOMParser === 'undefined') {
    const fallback = parseTtmlRegexFallback(ttmlText, 1, 30, { audioDurationSec });
    return {
      syncedLyrics: fallback.syncedLyrics,
      plainText: fallback.plainLines.join('\n'),
    };
  }

  let doc: Document;
  try {
    doc = parseTtmlDocument(ttmlText);
  } catch {
    const fallback = parseTtmlRegexFallback(ttmlText, 1, 30, { audioDurationSec });
    return {
      syncedLyrics: fallback.syncedLyrics,
      plainText: fallback.plainLines.join('\n'),
    };
  }

  const ttElements = getElementsByLocalTag(doc, 'tt');
  const ttEl = ttElements[0] ?? doc.documentElement;

  const tickRateAttr =
    ttEl?.getAttribute('ttp:tickRate') ||
    ttEl?.getAttributeNS('http://www.w3.org/ns/ttml#parameter', 'tickRate') ||
    ttEl?.getAttribute('tickRate');
  const tickRate = tickRateAttr ? parseFloat(tickRateAttr) || 1 : 1;

  const frameRateAttr =
    ttEl?.getAttribute('ttp:frameRate') ||
    ttEl?.getAttributeNS('http://www.w3.org/ns/ttml#parameter', 'frameRate') ||
    ttEl?.getAttribute('frameRate');
  const frameRate = frameRateAttr ? parseFloat(frameRateAttr) || 30 : 30;

  const paragraphs = getElementsByLocalTag(doc, 'p');
  const allSpans = getElementsByLocalTag(doc, 'span');

  // Detect whether unitless raw numeric timestamps inside this document represent milliseconds
  let maxRawNumeric = 0;
  let maxRawInteger = 0;
  let sawRawDecimal = false;
  for (const el of [...paragraphs, ...allSpans]) {
    for (const attrName of ['begin', 'end', 'dur']) {
      const rawAttr = getTtmlAttribute(el, attrName)?.trim();
      if (rawAttr && /^\d+(?:[.,]\d+)?$/.test(rawAttr)) {
        const hasDecimal = rawAttr.includes('.') || rawAttr.includes(',');
        if (hasDecimal) sawRawDecimal = true;
        const val = parseFloat(rawAttr.replace(',', '.'));
        if (Number.isFinite(val)) {
          if (val > maxRawNumeric) maxRawNumeric = val;
          if (!hasDecimal && val > maxRawInteger) maxRawInteger = val;
        }
      }
    }
  }
  const treatRawNumericAsMs =
    (maxRawNumeric > 36000 && (!audioDurationSec || audioDurationSec <= 36000)) ||
    (!sawRawDecimal &&
      maxRawInteger > 1000 &&
      (!audioDurationSec ||
        audioDurationSec <= 0 ||
        audioDurationSec < 1000 ||
        maxRawInteger > audioDurationSec * 1.25));
  const tsOptions = { treatRawNumericAsMs, audioDurationSec };

  const syncedLyrics: LyricLine[] = [];
  const plainLines: string[] = [];
  let prevDiv: Element | null = null;
  let seqCursorSec = 0;

  for (const p of paragraphs) {
    const text = extractElementText(p);
    if (!text) continue;

    plainLines.push(text);

    let pBeginSec = parseTtmlTimestamp(
      getTtmlAttribute(p, 'begin'),
      tickRate,
      frameRate,
      tsOptions,
    );
    const pDurSec = parseTtmlTimestamp(
      getTtmlAttribute(p, 'dur'),
      tickRate,
      frameRate,
      tsOptions,
    );

    // Find nearest <div> / <tt:div> ancestor to detect stanza breaks & sequential timing
    let divAncestor: Element | null = p.parentElement;
    while (divAncestor) {
      const tag = (divAncestor.localName || divAncestor.tagName).toLowerCase();
      if (tag === 'div' || tag.endsWith(':div')) break;
      divAncestor = divAncestor.parentElement;
    }

    const parentContainer = p.parentElement?.getAttribute('timeContainer')?.toLowerCase();
    const divContainer = divAncestor?.getAttribute('timeContainer')?.toLowerCase();
    if (pBeginSec === null && (parentContainer === 'seq' || divContainer === 'seq')) {
      pBeginSec = seqCursorSec;
    }

    const pEndSec =
      parseTtmlTimestamp(getTtmlAttribute(p, 'end'), tickRate, frameRate, tsOptions) ??
      (pBeginSec !== null && pDurSec !== null ? pBeginSec + pDurSec : null);

    if (pEndSec !== null) {
      seqCursorSec = Math.max(seqCursorSec, pEndSec);
    }

    const stanzaBreakBefore = prevDiv !== null && divAncestor !== null && divAncestor !== prevDiv;
    if (divAncestor) prevDiv = divAncestor;

    const roleAttr = (
      p.getAttribute('ttm:role') ||
      p.getAttributeNS('http://www.w3.org/ns/ttml#metadata', 'role') ||
      p.getAttribute('role') ||
      ''
    ).toLowerCase();
    const isBackground = roleAttr === 'x-bg' || roleAttr === 'bg';

    const spanNodes = getElementsByLocalTag(p, 'span');
    const hasTimedSpan = spanNodes.some((sp) => getTtmlAttribute(sp, 'begin') !== null);
    const words = hasTimedSpan
      ? extractTtmlWords(p, tickRate, frameRate, pBeginSec, pEndSec, tsOptions)
      : [];

    const lineStartSec = pBeginSec ?? (words.length > 0 ? words[0].startTime : null);
    const resolvedEndSec =
      pEndSec !== null && Number.isFinite(pEndSec)
        ? pEndSec
        : words.length > 0
          ? words[words.length - 1].endTime
          : undefined;

    if (lineStartSec !== null && Number.isFinite(lineStartSec)) {
      syncedLyrics.push({
        startTime: lineStartSec,
        endTime: resolvedEndSec,
        timeMs: Math.round(lineStartSec * 1000),
        endMs: resolvedEndSec !== undefined ? Math.round(resolvedEndSec * 1000) : undefined,
        text,
        words: words.length > 0 ? words : undefined,
        stanzaBreakBefore,
        isBackground,
      });
    }
  }

  // Fallback if TTML uses <span begin="..."> or <tt:span begin="..."> outside <p>
  if (syncedLyrics.length === 0 && paragraphs.length === 0) {
    for (const sp of allSpans) {
      const sBeginSec = parseTtmlTimestamp(
        getTtmlAttribute(sp, 'begin'),
        tickRate,
        frameRate,
        tsOptions,
      );
      const sDurSec = parseTtmlTimestamp(
        getTtmlAttribute(sp, 'dur'),
        tickRate,
        frameRate,
        tsOptions,
      );
      const sEndSec =
        parseTtmlTimestamp(getTtmlAttribute(sp, 'end'), tickRate, frameRate, tsOptions) ??
        (sBeginSec !== null && sDurSec !== null ? sBeginSec + sDurSec : null);
      const text = extractElementText(sp);
      if (text) plainLines.push(text);
      if (sBeginSec !== null && Number.isFinite(sBeginSec) && text) {
        syncedLyrics.push({
          startTime: sBeginSec,
          endTime: sEndSec !== null && Number.isFinite(sEndSec) ? sEndSec : undefined,
          timeMs: Math.round(sBeginSec * 1000),
          endMs: sEndSec !== null && Number.isFinite(sEndSec) ? Math.round(sEndSec * 1000) : undefined,
          text,
        });
      }
    }
  }

  // Regex fallback if DOM parsing returned 0 timed lines despite timed TTML tags
  if (syncedLyrics.length === 0) {
    const regexRes = parseTtmlRegexFallback(ttmlText, tickRate, frameRate, tsOptions);
    if (regexRes.syncedLyrics.length > 0) {
      syncedLyrics.push(...regexRes.syncedLyrics);
      if (plainLines.length === 0) {
        plainLines.push(...regexRes.plainLines);
      }
    }
  }

  syncedLyrics.sort((a, b) => a.startTime - b.startTime);

  for (let i = 0; i < syncedLyrics.length; i++) {
    const line = syncedLyrics[i];
    if (line.endTime === undefined || !Number.isFinite(line.endTime) || line.endTime <= line.startTime) {
      const next = syncedLyrics[i + 1];
      if (next && next.startTime > line.startTime) {
        line.endTime = next.startTime;
        line.endMs = next.timeMs;
      }
    }
  }

  return {
    syncedLyrics,
    plainText: plainLines.join('\n'),
  };
}

export function detectAndParseLyrics(
  rawText?: string,
  audioDurationSec?: number,
): {
  lyricsRaw?: string;
  syncedLyrics?: LyricLine[];
  format?: 'ttml' | 'lrc' | 'plain';
} {
  if (!rawText) return {};
  const trimmed = rawText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!trimmed) return {};

  if (isTtmlText(trimmed)) {
    const ttml = parseTtml(trimmed, audioDurationSec);
    if (ttml.syncedLyrics.length > 0) {
      return {
        lyricsRaw: trimmed,
        syncedLyrics: ttml.syncedLyrics,
        format: 'ttml',
      };
    }
    if (ttml.plainText) {
      return {
        lyricsRaw: ttml.plainText,
        format: 'plain',
      };
    }
  }

  const synced = parseLrc(trimmed);
  if (synced.length >= 2) {
    return {
      lyricsRaw: trimmed,
      syncedLyrics: synced,
      format: 'lrc',
    };
  }
  return {
    lyricsRaw: trimmed,
    format: 'plain',
  };
}

function fallbackTitleFromFileName(fileName: string): {
  title: string;
  artist: string;
  trackNumber?: number;
} {
  const dotIdx = fileName.lastIndexOf('.');
  const base = (dotIdx > 0 ? fileName.slice(0, dotIdx) : fileName).trim();

  // Check "Artist - Title"
  const dashSplit = base.split(' - ');
  if (dashSplit.length >= 2) {
    const first = dashSplit[0].trim();
    const rest = dashSplit.slice(1).join(' - ').trim();
    if (/^\d{1,3}$/.test(first)) {
      return {
        trackNumber: parseInt(first, 10),
        title: rest || base,
        artist: 'Unknown Artist',
      };
    }
    return {
      artist: first || 'Unknown Artist',
      title: rest || base,
    };
  }

  // Check "01 Title" or "01. Title"
  const numMatch = base.match(/^(\d{1,3})[.\s_-]+(.+)$/);
  if (numMatch) {
    return {
      trackNumber: parseInt(numMatch[1], 10),
      title: numMatch[2].trim(),
      artist: 'Unknown Artist',
    };
  }

  return {
    title: base || 'Untitled Track',
    artist: 'Unknown Artist',
  };
}

function readAscii(view: DataView, offset: number, length: number): string {
  const end = Math.min(view.byteLength, offset + length);
  let out = '';
  for (let i = offset; i < end; i++) {
    out += String.fromCharCode(view.getUint8(i));
  }
  return out;
}

function decodeText(bytes: Uint8Array, encodingByte?: number): string {
  if (bytes.byteLength === 0) return '';

  // Trim trailing null bytes
  let len = bytes.byteLength;
  if (encodingByte === 1 || encodingByte === 2) {
    while (len >= 2 && bytes[len - 1] === 0 && bytes[len - 2] === 0) {
      len -= 2;
    }
  } else {
    while (len > 0 && bytes[len - 1] === 0) {
      len -= 1;
    }
  }
  const slice = bytes.subarray(0, len);
  if (slice.byteLength === 0) return '';

  try {
    if (encodingByte === 1) {
      // UTF-16 with BOM
      if (slice.byteLength >= 2 && slice[0] === 0xff && slice[1] === 0xfe) {
        return new TextDecoder('utf-16le').decode(slice.subarray(2));
      }
      if (slice.byteLength >= 2 && slice[0] === 0xfe && slice[1] === 0xff) {
        return new TextDecoder('utf-16be').decode(slice.subarray(2));
      }
      return new TextDecoder('utf-16le').decode(slice);
    }
    if (encodingByte === 2) {
      return new TextDecoder('utf-16be').decode(slice);
    }
    if (encodingByte === 3) {
      return new TextDecoder('utf-8').decode(slice);
    }
    if (encodingByte === 0) {
      for (let i = 0; i < slice.byteLength; i++) {
        if (slice[i] >= 0x80) {
          try {
            return new TextDecoder('utf-8', { fatal: true }).decode(slice);
          } catch {
            break;
          }
        }
      }
      return new TextDecoder('iso-8859-1').decode(slice);
    }
    return new TextDecoder('utf-8').decode(slice);
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(slice);
  }
}

function findNullTerminator(bytes: Uint8Array, start: number, encodingByte: number): number {
  const isUtf16 = encodingByte === 1 || encodingByte === 2;
  if (isUtf16) {
    for (let i = start; i + 1 < bytes.length; i += 2) {
      if (bytes[i] === 0 && bytes[i + 1] === 0) return i;
    }
    return bytes.length;
  }
  for (let i = start; i < bytes.length; i++) {
    if (bytes[i] === 0) return i;
  }
  return bytes.length;
}

function removeUnsynchronization(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(bytes.length);
  let j = 0;
  for (let i = 0; i < bytes.length; i++) {
    out[j++] = bytes[i];
    if (bytes[i] === 0xff && i + 1 < bytes.length && bytes[i + 1] === 0x00) {
      i++; // skip the 0x00 byte
    }
  }
  return out.subarray(0, j);
}

function hasUtf16Bom(bytes: Uint8Array, pos: number): boolean {
  if (pos + 1 >= bytes.length) return false;
  return (
    (bytes[pos] === 0xff && bytes[pos + 1] === 0xfe) ||
    (bytes[pos] === 0xfe && bytes[pos + 1] === 0xff)
  );
}

function alignUtf16Payload(bytes: Uint8Array, encodingByte: number): Uint8Array {
  if (
    (encodingByte === 1 || encodingByte === 2) &&
    bytes.length >= 3 &&
    bytes[0] === 0 &&
    hasUtf16Bom(bytes, 1)
  ) {
    return bytes.subarray(1);
  }
  return bytes;
}

interface CompressedId3Frame {
  frameId: string;
  isV22: boolean;
  data: Uint8Array;
}

interface TagResult {
  title?: string;
  artist?: string;
  albumArtist?: string;
  album?: string;
  trackNumber?: number;
  artworkBlob?: Blob;
  lyricsRaw?: string;
  syncedLyrics?: LyricLine[];
  sampleRate?: number;
  bitDepth?: number;
  bitrateKbps?: number;
  duration?: number;
  tagEndOffset?: number;
  compressedFrames?: CompressedId3Frame[];
}

function isLikelyId3v24NextBoundary(view: DataView, pos: number, tagEnd: number): boolean {
  if (pos === tagEnd) return true;
  if (pos + 4 > tagEnd) return false;
  const id = readAscii(view, pos, 4);
  return id === '\0\0\0\0' || /^[A-Za-z0-9 _-]{4}$/.test(id);
}

function parseId3v2(buffer: ArrayBuffer, startOffset = 0): TagResult {
  const view = new DataView(buffer);
  const result: TagResult = {};
  if (startOffset + 10 > view.byteLength) return result;
  if (readAscii(view, startOffset, 3) !== 'ID3') return result;

  const majorVersion = view.getUint8(startOffset + 3);
  const flags = view.getUint8(startOffset + 5);
  const syncSafeSize =
    ((view.getUint8(startOffset + 6) & 0x7f) << 21) |
    ((view.getUint8(startOffset + 7) & 0x7f) << 14) |
    ((view.getUint8(startOffset + 8) & 0x7f) << 7) |
    (view.getUint8(startOffset + 9) & 0x7f);

  const tagEnd = Math.min(view.byteLength, startOffset + 10 + syncSafeSize);
  result.tagEndOffset = tagEnd;

  let offset = startOffset + 10;
  const globalUnsync = (flags & 0x80) !== 0;
  const hasExtendedHeader = (flags & 0x40) !== 0;

  if (hasExtendedHeader && offset + 4 <= tagEnd) {
    const extSize =
      majorVersion === 4
        ? ((view.getUint8(offset) & 0x7f) << 21) |
          ((view.getUint8(offset + 1) & 0x7f) << 14) |
          ((view.getUint8(offset + 2) & 0x7f) << 7) |
          (view.getUint8(offset + 3) & 0x7f)
        : view.getUint32(offset);
    offset += majorVersion === 4 ? extSize : extSize + 4;
  }

  const allBytes = new Uint8Array(buffer);

  while (offset < tagEnd) {
    if (majorVersion === 2) {
      if (offset + 6 > tagEnd) break;
      const frameId = readAscii(view, offset, 3);
      if (frameId === '\0\0\0' || !/^[A-Za-z0-9 _-]{3}$/.test(frameId)) break;
      const frameSize =
        (view.getUint8(offset + 3) << 16) |
        (view.getUint8(offset + 4) << 8) |
        view.getUint8(offset + 5);
      offset += 6;
      if (frameSize < 0 || offset + frameSize > tagEnd) break;
      if (frameSize === 0) continue;

      const rawFrame = allBytes.subarray(offset, offset + frameSize);
      const data = globalUnsync ? removeUnsynchronization(rawFrame) : rawFrame;
      offset += frameSize;

      handleId3Frame(frameId, data, result, true);
    } else {
      if (offset + 10 > tagEnd) break;
      const frameId = readAscii(view, offset, 4);
      if (frameId === '\0\0\0\0' || !/^[A-Za-z0-9 _-]{4}$/.test(frameId)) break;

      let frameSize =
        majorVersion === 4
          ? ((view.getUint8(offset + 4) & 0x7f) << 21) |
            ((view.getUint8(offset + 5) & 0x7f) << 14) |
            ((view.getUint8(offset + 6) & 0x7f) << 7) |
            (view.getUint8(offset + 7) & 0x7f)
          : view.getUint32(offset + 4);

      if (majorVersion === 4) {
        const rawSize = view.getUint32(offset + 4);
        if (
          rawSize !== frameSize &&
          rawSize > 0 &&
          offset + 10 + rawSize <= tagEnd &&
          (!isLikelyId3v24NextBoundary(view, offset + 10 + frameSize, tagEnd) ||
            offset + 10 + frameSize > tagEnd) &&
          isLikelyId3v24NextBoundary(view, offset + 10 + rawSize, tagEnd)
        ) {
          frameSize = rawSize;
        }
      }

      const frameFlags2 = view.getUint8(offset + 9);
      offset += 10;
      if (frameSize < 0 || offset + frameSize > tagEnd) break;
      if (frameSize === 0) continue;

      let data: Uint8Array = allBytes.subarray(offset, offset + frameSize);
      offset += frameSize;

      const frameUnsync = globalUnsync || (majorVersion === 4 && (frameFlags2 & 0x02) !== 0);
      const hasDataLenIndicator = majorVersion === 4 && (frameFlags2 & 0x01) !== 0;
      const hasGrouping =
        majorVersion === 4 ? (frameFlags2 & 0x40) !== 0 : (frameFlags2 & 0x20) !== 0;
      const isCompressed =
        majorVersion === 4 ? (frameFlags2 & 0x08) !== 0 : (frameFlags2 & 0x80) !== 0;
      const isEncrypted =
        majorVersion === 4 ? (frameFlags2 & 0x04) !== 0 : (frameFlags2 & 0x40) !== 0;

      if (isEncrypted) continue;

      if (frameUnsync) {
        data = removeUnsynchronization(data);
      }

      if (majorVersion === 3 && isCompressed) {
        // ID3v2.3 prepends a 4-byte uncompressed size before zlib stream
        if (data.length <= 4) continue;
        data = data.subarray(4);
      }
      if (hasGrouping && data.length > 1) {
        data = data.subarray(1);
      }
      if (hasDataLenIndicator && data.length >= 4) {
        data = data.subarray(4);
      }

      if (isCompressed) {
        if (frameId === 'USLT' || frameId === 'SYLT' || frameId === 'TXXX' || frameId === 'COMM') {
          result.compressedFrames = result.compressedFrames || [];
          result.compressedFrames.push({ frameId, isV22: false, data: data.slice() });
        }
        continue;
      }

      handleId3Frame(frameId, data, result, false);
    }
  }

  // Handle chained ID3v2 tags immediately following this tag
  if (tagEnd + 10 <= view.byteLength && readAscii(view, tagEnd, 3) === 'ID3') {
    const chained = parseId3v2(buffer, tagEnd);
    result.title = result.title || chained.title;
    result.artist = result.artist || chained.artist;
    result.albumArtist = result.albumArtist || chained.albumArtist;
    result.album = result.album || chained.album;
    result.trackNumber = result.trackNumber ?? chained.trackNumber;
    result.artworkBlob = result.artworkBlob || chained.artworkBlob;
    if (chained.syncedLyrics && !result.syncedLyrics) {
      result.syncedLyrics = chained.syncedLyrics;
      result.lyricsRaw = chained.lyricsRaw || result.lyricsRaw;
    } else if (chained.lyricsRaw && !result.lyricsRaw) {
      result.lyricsRaw = chained.lyricsRaw;
    }
    if (chained.compressedFrames?.length) {
      result.compressedFrames = [...(result.compressedFrames || []), ...chained.compressedFrames];
    }
    result.tagEndOffset = chained.tagEndOffset ?? result.tagEndOffset;
  }

  return result;
}

function applyParsedLyricsToResult(result: TagResult, rawLyricsText: string) {
  const cleaned = rawLyricsText.trim();
  if (!cleaned) return;
  const parsed = detectAndParseLyrics(cleaned);
  if (parsed.syncedLyrics && parsed.syncedLyrics.length > 0) {
    result.syncedLyrics = parsed.syncedLyrics;
    result.lyricsRaw = parsed.lyricsRaw;
  } else if (!result.lyricsRaw && parsed.lyricsRaw) {
    result.lyricsRaw = parsed.lyricsRaw;
  }
}

function handleId3Frame(frameId: string, data: Uint8Array, result: TagResult, isV22: boolean) {
  if (data.length === 0) return;

  if (frameId === 'TIT2' || frameId === 'TT2') {
    result.title = decodeText(data.subarray(1), data[0]).trim() || result.title;
  } else if (frameId === 'TPE1' || frameId === 'TP1') {
    result.artist = decodeText(data.subarray(1), data[0]).trim() || result.artist;
  } else if (frameId === 'TPE2' || frameId === 'TP2') {
    const albumArtist = decodeText(data.subarray(1), data[0]).trim();
    if (albumArtist) {
      result.albumArtist = albumArtist;
      if (!result.artist) {
        result.artist = albumArtist;
      }
    }
  } else if (frameId === 'TALB' || frameId === 'TAL') {
    result.album = decodeText(data.subarray(1), data[0]).trim() || result.album;
  } else if (frameId === 'TRCK' || frameId === 'TRK') {
    const str = decodeText(data.subarray(1), data[0]).trim();
    const num = parseInt(str.split('/')[0], 10);
    if (Number.isFinite(num) && num > 0) result.trackNumber = num;
  } else if ((frameId === 'APIC' || frameId === 'PIC') && !result.artworkBlob) {
    const encoding = data[0];
    let pos = 1;
    let mime = 'image/jpeg';

    if (isV22) {
      if (pos + 3 <= data.length) {
        const fmt = String.fromCharCode(data[pos], data[pos + 1], data[pos + 2]).toLowerCase();
        mime = fmt === 'png' ? 'image/png' : 'image/jpeg';
        pos += 3;
      }
    } else {
      const mimeEnd = findNullTerminator(data, pos, 0);
      const rawMime = new TextDecoder('ascii').decode(data.subarray(pos, mimeEnd)).trim();
      if (rawMime) {
        mime = rawMime.includes('/') ? rawMime : `image/${rawMime.toLowerCase()}`;
      }
      pos = mimeEnd + 1;
    }

    if (pos < data.length) {
      pos += 1; // picture type
      const descEnd = findNullTerminator(data, pos, encoding);
      pos = descEnd + (encoding === 1 || encoding === 2 ? 2 : 1);
      if (pos < data.length) {
        const imgBytes = data.subarray(pos);
        if (imgBytes.byteLength > 16) {
          const copy = new Uint8Array(imgBytes.byteLength);
          copy.set(imgBytes);
          const sniffedMime = sniffImageMime(copy, mime);
          result.artworkBlob = new Blob([copy], { type: sniffedMime });
        }
      }
    }
  } else if (frameId === 'USLT' || frameId === 'ULT') {
    if (data.length > 4) {
      const encoding = data[0];
      const hasValidEncoding = encoding <= 3;
      const textStart = hasValidEncoding ? 4 : 0; // encoding (1) + lang (3)
      let lyricsBytes: Uint8Array;

      if (!hasValidEncoding) {
        lyricsBytes = data;
      } else if ((encoding === 1 || encoding === 2) && hasUtf16Bom(data, textStart)) {
        lyricsBytes = data.subarray(textStart);
      } else if (
        (encoding === 1 || encoding === 2) &&
        textStart + 2 < data.length &&
        data[textStart] === 0 &&
        hasUtf16Bom(data, textStart + 1)
      ) {
        lyricsBytes = data.subarray(textStart + 1);
      } else {
        const descEnd = findNullTerminator(data, textStart, encoding);
        const afterNull = descEnd + (encoding === 1 || encoding === 2 ? 2 : 1);
        lyricsBytes =
          afterNull < data.length
            ? alignUtf16Payload(data.subarray(afterNull), encoding)
            : alignUtf16Payload(data.subarray(textStart), encoding);
      }

      const lyrics = decodeText(lyricsBytes, hasValidEncoding ? encoding : undefined).trim();
      if (lyrics) {
        applyParsedLyricsToResult(result, lyrics);
      }
    }
  } else if (frameId === 'TXXX' || frameId === 'TXX') {
    if (data.length > 2) {
      const encoding = data[0];
      const descEnd = findNullTerminator(data, 1, encoding);
      const desc = decodeText(data.subarray(1, descEnd), encoding).trim().toUpperCase();
      const valStart = descEnd + (encoding === 1 || encoding === 2 ? 2 : 1);
      if (
        valStart < data.length &&
        (desc.includes('LYRIC') ||
          desc === 'LRC' ||
          desc === 'TTML' ||
          desc === 'USLT' ||
          desc === 'SYLT')
      ) {
        const valBytes = alignUtf16Payload(data.subarray(valStart), encoding);
        const val = decodeText(valBytes, encoding).trim();
        if (val) {
          applyParsedLyricsToResult(result, val);
        }
      }
    }
  } else if (frameId === 'COMM' || frameId === 'COM') {
    if (data.length > 4 && !result.lyricsRaw && !result.syncedLyrics) {
      const encoding = data[0];
      const descEnd = findNullTerminator(data, 4, encoding);
      const desc = decodeText(data.subarray(4, descEnd), encoding).trim().toUpperCase();
      const valStart = descEnd + (encoding === 1 || encoding === 2 ? 2 : 1);
      if (valStart < data.length && desc.includes('LYRIC')) {
        const valBytes = alignUtf16Payload(data.subarray(valStart), encoding);
        const val = decodeText(valBytes, encoding).trim();
        if (val) {
          applyParsedLyricsToResult(result, val);
        }
      }
    }
  } else if (frameId === 'SYLT' || frameId === 'SLT') {
    if (data.length > 6) {
      const encoding = data[0];
      const timestampFormat = data[4]; // 2 = milliseconds, 1 = MPEG frames
      let pos = 6;
      if ((encoding === 1 || encoding === 2) && pos < data.length && data[pos] === 0 && hasUtf16Bom(data, pos + 1)) {
        pos += 1;
      } else if (!hasUtf16Bom(data, pos)) {
        const descEnd = findNullTerminator(data, pos, encoding);
        pos = descEnd + (encoding === 1 || encoding === 2 ? 2 : 1);
      }

      const rawEntries: Array<{ timeMs: number; rawText: string }> = [];
      const scaleToMs = (rawTs: number) =>
        timestampFormat === 1 ? Math.round((rawTs >>> 0) * 26.122) : Math.max(0, rawTs >>> 0);

      while (pos < data.length) {
        const textEnd = findNullTerminator(data, pos, encoding);
        const entryBytes = alignUtf16Payload(data.subarray(pos, textEnd), encoding);
        const rawText = decodeText(entryBytes, encoding);
        pos = textEnd + (encoding === 1 || encoding === 2 ? 2 : 1);
        if (pos + 4 > data.length) break;
        const ts =
          (data[pos] << 24) | (data[pos + 1] << 16) | (data[pos + 2] << 8) | data[pos + 3];
        pos += 4;
        if (timestampFormat === 2 || timestampFormat === 1 || timestampFormat === 0) {
          rawEntries.push({ timeMs: scaleToMs(ts), rawText });
        }
      }

      if (rawEntries.length > 0 && !result.syncedLyrics) {
        const hasLineBreakMarkers = rawEntries.some((e) => /[\r\n]/.test(e.rawText));
        let synced: LyricLine[] = [];

        if (hasLineBreakMarkers) {
          let currentWords: LyricWordSpan[] = [];
          const flushLine = () => {
            if (currentWords.length === 0) return;
            const text = currentWords
              .map((w) => w.text)
              .join('')
              .replace(/\s+/g, ' ')
              .trim();
            if (text) {
              synced.push({
                startTime: currentWords[0].startTime,
                timeMs: currentWords[0].timeMs,
                text,
                words: currentWords.length > 1 ? currentWords : undefined,
              });
            }
            currentWords = [];
          };

          for (const entry of rawEntries) {
            const normalized = entry.rawText.replace(/\r\n?/g, '\n');
            const parts = normalized.split('\n');
            parts.forEach((part, idx) => {
              if (idx > 0) flushLine();
              if (part.length > 0) {
                currentWords.push({
                  startTime: entry.timeMs / 1000,
                  timeMs: entry.timeMs,
                  text: part,
                });
              }
            });
          }
          flushLine();
        } else {
          synced = rawEntries
            .map((e) => ({
              startTime: e.timeMs / 1000,
              timeMs: e.timeMs,
              text: e.rawText.trim(),
            }))
            .filter((e) => e.text.length > 0 || rawEntries.length === 1);
        }

        if (synced.length > 0) {
          synced.sort((a, b) => a.startTime - b.startTime);
          for (let i = 0; i < synced.length; i++) {
            const next = synced[i + 1];
            if (next && next.startTime > synced[i].startTime && synced[i].endTime === undefined) {
              synced[i].endTime = next.startTime;
              synced[i].endMs = next.timeMs;
            }
          }
          result.syncedLyrics = synced;
          result.lyricsRaw = synced.map((l) => l.text).join('\n');
        }
      }
    }
  }
}

async function decompressId3Frames(result: TagResult): Promise<void> {
  const frames = result.compressedFrames;
  if (!frames || frames.length === 0 || typeof DecompressionStream === 'undefined') return;

  for (const frame of frames) {
    try {
      const ds = new DecompressionStream('deflate');
      const writer = ds.writable.getWriter();
      await writer.write(new Uint8Array(frame.data));
      await writer.close();
      const inflatedBuf = await new Response(ds.readable).arrayBuffer();
      handleId3Frame(frame.frameId, new Uint8Array(inflatedBuf), result, frame.isV22);
    } catch {
      // Ignore invalid zlib frame
    }
  }
}

function parseApeV2Tail(buffer: ArrayBuffer, result: TagResult): void {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const candidateFooterOffsets = [buffer.byteLength - 32, buffer.byteLength - 160];

  for (const footerOff of candidateFooterOffsets) {
    if (footerOff < 0 || footerOff + 32 > buffer.byteLength) continue;
    if (readAscii(view, footerOff, 8) !== 'APETAGEX') continue;

    const tagSize = view.getUint32(footerOff + 12, true);
    const itemCount = view.getUint32(footerOff + 16, true);
    const itemsStart = footerOff + 32 - tagSize;
    if (itemsStart < 0 || itemCount <= 0 || itemCount > 512) continue;

    let pos = itemsStart;
    for (let i = 0; i < itemCount && pos + 8 <= footerOff; i++) {
      const valSize = view.getUint32(pos, true);
      const flags = view.getUint32(pos + 4, true);
      pos += 8;

      let keyEnd = pos;
      while (keyEnd < footerOff && bytes[keyEnd] !== 0) keyEnd++;
      if (keyEnd >= footerOff) break;

      const key = new TextDecoder('ascii').decode(bytes.subarray(pos, keyEnd)).trim().toUpperCase();
      pos = keyEnd + 1;
      if (pos + valSize > footerOff) break;

      const isText = ((flags >> 1) & 0x03) === 0;
      if (isText && valSize > 0) {
        const val = new TextDecoder('utf-8', { fatal: false })
          .decode(bytes.subarray(pos, pos + valSize))
          .replace(/\0/g, '\n')
          .trim();
        if (val) {
          if (key === 'TITLE' && !result.title) result.title = val;
          else if (key === 'ARTIST' && !result.artist) result.artist = val;
          else if ((key === 'ALBUMARTIST' || key === 'ALBUM ARTIST') && !result.albumArtist) {
            result.albumArtist = val;
          } else if (key === 'ALBUM' && !result.album) result.album = val;
          else if (
            key.includes('LYRIC') ||
            key === 'USLT' ||
            key === 'SYLT' ||
            key === 'LRC'
          ) {
            applyParsedLyricsToResult(result, val);
          }
        }
      }
      pos += valSize;
    }
    return;
  }
}

function parseLyrics3v2Tail(buffer: ArrayBuffer, result: TagResult): void {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const candidateEndOffsets = [buffer.byteLength, buffer.byteLength - 128];

  for (const endOff of candidateEndOffsets) {
    if (endOff < 26) continue;
    if (readAscii(view, endOff - 9, 9) !== 'LYRICS200') continue;

    const lenStr = readAscii(view, endOff - 15, 6);
    const tagSize = parseInt(lenStr, 10);
    if (!Number.isFinite(tagSize) || tagSize < 11) continue;

    const beginOff = endOff - 15 - tagSize;
    if (beginOff < 0 || readAscii(view, beginOff, 11) !== 'LYRICSBEGIN') continue;

    let pos = beginOff + 11;
    const fieldsEnd = endOff - 15;
    while (pos + 8 <= fieldsEnd) {
      const fieldId = readAscii(view, pos, 3);
      const fieldSize = parseInt(readAscii(view, pos + 3, 5), 10);
      pos += 8;
      if (!Number.isFinite(fieldSize) || fieldSize < 0 || pos + fieldSize > fieldsEnd) break;
      const val = decodeText(bytes.subarray(pos, pos + fieldSize), 0).trim();
      pos += fieldSize;

      if (fieldId === 'LYR' && val) {
        applyParsedLyricsToResult(result, val);
      } else if (fieldId === 'ETT' && val && !result.title) {
        result.title = val;
      } else if (fieldId === 'EAR' && val && !result.artist) {
        result.artist = val;
      } else if (fieldId === 'EAL' && val && !result.album) {
        result.album = val;
      }
    }
    return;
  }
}

function parseMp3FrameInfo(buffer: ArrayBuffer, startOffset: number): {
  bitrateKbps?: number;
  sampleRate?: number;
  duration?: number;
} {
  const view = new DataView(buffer);
  const limit = Math.min(view.byteLength - 4, startOffset + 65536);

  const bitratesV1L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
  const bitratesV2L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
  const sampleRatesV1 = [44100, 48000, 32000, 0];
  const sampleRatesV2 = [22050, 24000, 16000, 0];
  const sampleRatesV25 = [11025, 12000, 8000, 0];

  for (let i = startOffset; i < limit; i++) {
    if (view.getUint8(i) !== 0xff || (view.getUint8(i + 1) & 0xe0) !== 0xe0) continue;

    const b1 = view.getUint8(i + 1);
    const b2 = view.getUint8(i + 2);
    const b3 = view.getUint8(i + 3);

    const versionBits = (b1 >> 3) & 0x03;
    const layerBits = (b1 >> 1) & 0x03;
    const bitrateIdx = (b2 >> 4) & 0x0f;
    const sampleRateIdx = (b2 >> 2) & 0x03;
    const channelMode = (b3 >> 6) & 0x03;

    if (versionBits === 1 || layerBits !== 1 || bitrateIdx === 0 || bitrateIdx === 15 || sampleRateIdx === 3) {
      continue;
    }

    const isV1 = versionBits === 3;
    const sampleRate = isV1
      ? sampleRatesV1[sampleRateIdx]
      : versionBits === 2
        ? sampleRatesV2[sampleRateIdx]
        : sampleRatesV25[sampleRateIdx];
    const bitrate = isV1 ? bitratesV1L3[bitrateIdx] : bitratesV2L3[bitrateIdx];
    if (!sampleRate || !bitrate) continue;

    // Check Xing / Info header for accurate VBR duration & average bitrate
    const sideInfoSize = isV1 ? (channelMode === 3 ? 17 : 32) : channelMode === 3 ? 9 : 17;
    const xingOffset = i + 4 + sideInfoSize;
    if (xingOffset + 12 <= view.byteLength) {
      const tag = readAscii(view, xingOffset, 4);
      if (tag === 'Xing' || tag === 'Info') {
        const xFlags = view.getUint32(xingOffset + 4);
        if ((xFlags & 0x01) !== 0 && xingOffset + 12 <= view.byteLength) {
          const totalFrames = view.getUint32(xingOffset + 8);
          const samplesPerFrame = isV1 ? 1152 : 576;
          const duration = (totalFrames * samplesPerFrame) / sampleRate;
          if (duration > 0) {
            const audioBytes = buffer.byteLength - startOffset;
            const avgBitrate = Math.round((audioBytes * 8) / duration / 1000);
            return {
              bitrateKbps: avgBitrate > 0 ? avgBitrate : bitrate,
              sampleRate,
              duration,
            };
          }
        }
      }
    }

    return {
      bitrateKbps: bitrate,
      sampleRate,
    };
  }

  return {};
}

function parseFlac(buffer: ArrayBuffer, startOffset = 0): TagResult {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const result: TagResult = {};
  if (startOffset + 4 > view.byteLength || readAscii(view, startOffset, 4) !== 'fLaC') {
    return result;
  }

  let offset = startOffset + 4;
  let isLast = false;

  while (!isLast && offset + 4 <= view.byteLength) {
    const headerByte = view.getUint8(offset);
    isLast = (headerByte & 0x80) !== 0;
    const blockType = headerByte & 0x7f;
    const blockSize =
      (view.getUint8(offset + 1) << 16) |
      (view.getUint8(offset + 2) << 8) |
      view.getUint8(offset + 3);
    offset += 4;

    if (offset + blockSize > view.byteLength) break;

    if (blockType === 0 && blockSize >= 34) {
      // STREAMINFO
      const b10 = view.getUint8(offset + 10);
      const b11 = view.getUint8(offset + 11);
      const b12 = view.getUint8(offset + 12);
      const b13 = view.getUint8(offset + 13);
      const b14 = view.getUint8(offset + 14);
      const b15 = view.getUint8(offset + 15);
      const b16 = view.getUint8(offset + 16);
      const b17 = view.getUint8(offset + 17);

      const sampleRate = (b10 << 12) | (b11 << 4) | (b12 >> 4);
      const bitsPerSample = (((b12 & 0x01) << 4) | (b13 >> 4)) + 1;
      const totalSamplesHigh = b13 & 0x0f;
      const totalSamplesLow =
        ((b14 << 24) >>> 0) + (b15 << 16) + (b16 << 8) + b17;
      const totalSamples = totalSamplesHigh * 4294967296 + totalSamplesLow;

      if (sampleRate > 0) result.sampleRate = sampleRate;
      if (bitsPerSample > 0) result.bitDepth = bitsPerSample;
      if (sampleRate > 0 && totalSamples > 0) {
        result.duration = totalSamples / sampleRate;
        result.bitrateKbps = Math.round((buffer.byteLength * 8) / result.duration / 1000);
      }
    } else if (blockType === 4) {
      // VORBIS_COMMENT
      parseVorbisComments(bytes.subarray(offset, offset + blockSize), result);
    } else if (blockType === 6 && !result.artworkBlob) {
      // PICTURE
      parseFlacPictureBlock(bytes.subarray(offset, offset + blockSize), result);
    }

    offset += blockSize;
  }

  return result;
}

function parseVorbisComments(data: Uint8Array, result: TagResult) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.byteLength < 8) return;
  let pos = 0;
  const vendorLen = view.getUint32(pos, true);
  pos += 4 + vendorLen;
  if (pos + 4 > data.byteLength) return;

  const commentCount = view.getUint32(pos, true);
  pos += 4;

  for (let i = 0; i < commentCount && pos + 4 <= data.byteLength; i++) {
    const len = view.getUint32(pos, true);
    pos += 4;
    if (pos + len > data.byteLength) break;
    const comment = new TextDecoder('utf-8').decode(data.subarray(pos, pos + len));
    pos += len;

    const eq = comment.indexOf('=');
    if (eq <= 0) continue;
    const key = comment.slice(0, eq).toUpperCase();
    const val = comment.slice(eq + 1).trim();

    if (key === 'TITLE' && !result.title) result.title = val;
    else if (key === 'ARTIST' && !result.artist) result.artist = val;
    else if (key === 'ALBUMARTIST' || key === 'ALBUM ARTIST') {
      if (val) {
        result.albumArtist = result.albumArtist || val;
        if (!result.artist) result.artist = val;
      }
    } else if (key === 'ALBUM' && !result.album) result.album = val;
    else if (key === 'TRACKNUMBER' && !result.trackNumber) {
      const n = parseInt(val.split('/')[0], 10);
      if (Number.isFinite(n) && n > 0) result.trackNumber = n;
    } else if (
      key === 'LYRICS' ||
      key === 'LYRIC' ||
      key === 'UNSYNCEDLYRICS' ||
      key === 'UNSYNCED LYRICS' ||
      key === 'SYNCEDLYRICS' ||
      key === 'SYNCED LYRICS' ||
      key === 'SYNCHRONIZEDLYRICS' ||
      key === 'SYNCHRONIZED LYRICS' ||
      key === 'USLT' ||
      key === 'SYLT'
    ) {
      applyParsedLyricsToResult(result, val);
    } else if (key === 'METADATA_BLOCK_PICTURE' && !result.artworkBlob) {
      try {
        const binStr = atob(val);
        const picBytes = new Uint8Array(binStr.length);
        for (let k = 0; k < binStr.length; k++) picBytes[k] = binStr.charCodeAt(k);
        parseFlacPictureBlock(picBytes, result);
      } catch {
        // Ignore invalid base64 picture
      }
    }
  }
}

function parseFlacPictureBlock(data: Uint8Array, result: TagResult) {
  if (data.byteLength < 32) return;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let pos = 4; // picture type
  const mimeLen = view.getUint32(pos, false);
  pos += 4;
  if (pos + mimeLen + 4 > data.byteLength) return;
  const mime = new TextDecoder('ascii').decode(data.subarray(pos, pos + mimeLen)) || 'image/jpeg';
  pos += mimeLen;
  const descLen = view.getUint32(pos, false);
  pos += 4 + descLen + 16; // skip width, height, depth, colors
  if (pos + 4 > data.byteLength) return;
  const picLen = view.getUint32(pos, false);
  pos += 4;
  if (picLen > 16 && pos + picLen <= data.byteLength) {
    const copy = new Uint8Array(picLen);
    copy.set(data.subarray(pos, pos + picLen));
    result.artworkBlob = new Blob([copy], { type: mime });
  }
}

function decodeMp4Text(payload: Uint8Array, dataType: number): string {
  if (dataType === 2) {
    return new TextDecoder('utf-16be').decode(payload).trim();
  }
  return new TextDecoder('utf-8').decode(payload).trim();
}

function parseMp4(buffer: ArrayBuffer): TagResult & { isAlac?: boolean } {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const result: TagResult & { isAlac?: boolean } = {};

  function walkAtoms(start: number, end: number) {
    let pos = start;
    while (pos + 8 <= end) {
      let size = view.getUint32(pos, false);
      const type = readAscii(view, pos + 4, 4);
      let headerSize = 8;

      if (size === 1 && pos + 16 <= end) {
        const hi = view.getUint32(pos + 8, false);
        const lo = view.getUint32(pos + 12, false);
        size = hi * 4294967296 + lo;
        headerSize = 16;
      } else if (size === 0) {
        size = end - pos;
      }

      if (size < headerSize || pos + size > end) break;
      const bodyStart = pos + headerSize;
      const bodyEnd = pos + size;

      if (
        type === 'moov' ||
        type === 'udta' ||
        type === 'trak' ||
        type === 'mdia' ||
        type === 'minf' ||
        type === 'stbl'
      ) {
        walkAtoms(bodyStart, bodyEnd);
      } else if (type === 'stsd' && bodyStart + 16 <= bodyEnd) {
        const entryCount = view.getUint32(bodyStart + 4, false);
        let stsdPos = bodyStart + 8;
        for (let i = 0; i < entryCount && stsdPos + 8 <= bodyEnd; i++) {
          const entrySize = view.getUint32(stsdPos, false);
          const codecId = readAscii(view, stsdPos + 4, 4);
          if (codecId === 'alac') result.isAlac = true;
          if (entrySize < 8) break;
          stsdPos += entrySize;
        }
      } else if (type === 'meta') {
        // meta usually has 4-byte version/flags before sub-atoms, but some muxers omit them
        if (bodyStart + 8 <= bodyEnd) {
          const directAtomType = readAscii(view, bodyStart + 4, 4);
          if (
            directAtomType === 'hdlr' ||
            directAtomType === 'ilst' ||
            directAtomType === 'udta'
          ) {
            walkAtoms(bodyStart, bodyEnd);
          } else if (bodyStart + 4 <= bodyEnd) {
            walkAtoms(bodyStart + 4, bodyEnd);
          }
        }
      } else if (type === 'mvhd') {
        if (bodyStart + 20 <= bodyEnd) {
          const version = view.getUint8(bodyStart);
          if (version === 0 && bodyStart + 20 <= bodyEnd) {
            const timescale = view.getUint32(bodyStart + 12, false);
            const dur = view.getUint32(bodyStart + 16, false);
            if (timescale > 0 && dur > 0) {
              result.duration = dur / timescale;
              result.bitrateKbps = Math.round((buffer.byteLength * 8) / result.duration / 1000);
            }
          } else if (version === 1 && bodyStart + 32 <= bodyEnd) {
            const timescale = view.getUint32(bodyStart + 20, false);
            const durHi = view.getUint32(bodyStart + 24, false);
            const durLo = view.getUint32(bodyStart + 28, false);
            const dur = durHi * 4294967296 + durLo;
            if (timescale > 0 && dur > 0) {
              result.duration = dur / timescale;
              result.bitrateKbps = Math.round((buffer.byteLength * 8) / result.duration / 1000);
            }
          }
        }
      } else if (type === 'ilst') {
        walkIlst(bodyStart, bodyEnd);
      }

      pos += size;
    }
  }

  function walkIlst(start: number, end: number) {
    let pos = start;
    while (pos + 8 <= end) {
      const size = view.getUint32(pos, false);
      // Use latin1 char codes so © (0xA9) matches cleanly
      const type = String.fromCharCode(
        view.getUint8(pos + 4),
        view.getUint8(pos + 5),
        view.getUint8(pos + 6),
        view.getUint8(pos + 7),
      );
      if (size < 8 || pos + size > end) break;

      let childPos = pos + 8;
      const itemEnd = pos + size;
      let freeformName = '';

      while (childPos + 8 <= itemEnd) {
        const cSize = view.getUint32(childPos, false);
        const cType = readAscii(view, childPos + 4, 4);
        if (cSize < 8 || childPos + cSize > itemEnd) break;

        if (type === '----' && cType === 'name' && cSize >= 12) {
          freeformName = new TextDecoder('utf-8')
            .decode(bytes.subarray(childPos + 12, childPos + cSize))
            .trim()
            .toUpperCase();
        } else if (cType === 'data' && cSize >= 16) {
          const dataType = view.getUint32(childPos + 8, false);
          const payload = bytes.subarray(childPos + 16, childPos + cSize);

          if (type === '\xA9nam') {
            result.title = decodeMp4Text(payload, dataType) || result.title;
          } else if (type === '\xA9ART') {
            result.artist = decodeMp4Text(payload, dataType) || result.artist;
          } else if (
            type === 'aART' ||
            (type === '----' && (freeformName === 'ALBUMARTIST' || freeformName === 'ALBUM ARTIST'))
          ) {
            const albumArtist = decodeMp4Text(payload, dataType);
            if (albumArtist) {
              result.albumArtist = result.albumArtist || albumArtist;
              if (!result.artist) result.artist = albumArtist;
            }
          } else if (type === '\xA9alb') {
            result.album = decodeMp4Text(payload, dataType) || result.album;
          } else if (
            type === '\xA9lyr' ||
            (type === '----' &&
              (freeformName.includes('LYRIC') || freeformName === 'LRC' || freeformName === 'TTML'))
          ) {
            const rawLyrics = decodeMp4Text(payload, dataType);
            if (rawLyrics) {
              applyParsedLyricsToResult(result, rawLyrics);
            }
          } else if (type === 'trkn' && payload.byteLength >= 4) {
            const n = (payload[2] << 8) | payload[3];
            if (n > 0) result.trackNumber = n;
          } else if (type === 'covr' && !result.artworkBlob && payload.byteLength > 16) {
            const fallbackMime = dataType === 14 ? 'image/png' : 'image/jpeg';
            const copy = new Uint8Array(payload.byteLength);
            copy.set(payload);
            const mime = sniffImageMime(copy, fallbackMime);
            result.artworkBlob = new Blob([copy], { type: mime });
          }
        }
        childPos += cSize;
      }

      pos += size;
    }
  }

  walkAtoms(0, view.byteLength);
  return result;
}

function parseWav(buffer: ArrayBuffer): TagResult {
  const view = new DataView(buffer);
  const result: TagResult = {};
  if (view.byteLength < 12 || readAscii(view, 0, 4) !== 'RIFF' || readAscii(view, 8, 4) !== 'WAVE') {
    return result;
  }

  let offset = 12;
  let byteRate = 0;
  let dataSize = 0;

  while (offset + 8 <= view.byteLength) {
    const chunkId = readAscii(view, offset, 4);
    const chunkSize = view.getUint32(offset + 4, true);
    const bodyStart = offset + 8;
    if (bodyStart > view.byteLength) break;
    const clampedEnd = Math.min(view.byteLength, bodyStart + chunkSize);

    if (chunkId === 'fmt ' && chunkSize >= 16 && clampedEnd - bodyStart >= 16) {
      const channels = view.getUint16(bodyStart + 2, true);
      const sampleRate = view.getUint32(bodyStart + 4, true);
      byteRate = view.getUint32(bodyStart + 8, true);
      const bitDepth = view.getUint16(bodyStart + 14, true);
      result.sampleRate = sampleRate;
      result.bitDepth = bitDepth;
      if (sampleRate > 0 && channels > 0 && bitDepth > 0) {
        result.bitrateKbps = Math.round((sampleRate * channels * bitDepth) / 1000);
      } else if (byteRate > 0) {
        result.bitrateKbps = Math.round((byteRate * 8) / 1000);
      }
    } else if (chunkId === 'data') {
      dataSize = clampedEnd - bodyStart;
    } else if (chunkId === 'id3 ' || chunkId === 'ID3 ') {
      const id3 = parseId3v2(buffer, bodyStart);
      Object.assign(result, {
        ...id3,
        sampleRate: result.sampleRate,
        bitDepth: result.bitDepth,
        bitrateKbps: result.bitrateKbps,
      });
    } else if (
      chunkId === 'LIST' &&
      clampedEnd - bodyStart >= 4 &&
      readAscii(view, bodyStart, 4) === 'INFO'
    ) {
      let infoPos = bodyStart + 4;
      while (infoPos + 8 <= clampedEnd) {
        const subId = readAscii(view, infoPos, 4);
        const subLen = view.getUint32(infoPos + 4, true);
        const subStart = infoPos + 8;
        if (subStart + subLen > clampedEnd) break;
        const val = decodeText(new Uint8Array(buffer, subStart, subLen), 0).trim();
        if (subId === 'INAM' && !result.title) result.title = val;
        if (subId === 'IART' && !result.artist) result.artist = val;
        if (subId === 'IPRD' && !result.album) result.album = val;
        infoPos = subStart + subLen + (subLen % 2);
      }
    }

    offset = clampedEnd + (chunkSize % 2);
  }

  if (byteRate > 0 && dataSize > 0) {
    result.duration = dataSize / byteRate;
  }

  return result;
}

function readExtended80Float(view: DataView, offset: number): number {
  const expon = view.getUint16(offset, false);
  const hiMant = view.getUint32(offset + 2, false);
  const loMant = view.getUint32(offset + 6, false);
  if (expon === 0 && hiMant === 0 && loMant === 0) return 0;
  const sign = (expon & 0x8000) !== 0 ? -1 : 1;
  const exp = (expon & 0x7fff) - 16383;
  const mant = hiMant * Math.pow(2, -31) + loMant * Math.pow(2, -63);
  return sign * mant * Math.pow(2, exp);
}

function parseAiff(buffer: ArrayBuffer): TagResult {
  const view = new DataView(buffer);
  const result: TagResult = {};
  if (view.byteLength < 12 || readAscii(view, 0, 4) !== 'FORM') return result;
  const formType = readAscii(view, 8, 4);
  if (formType !== 'AIFF' && formType !== 'AIFC') return result;

  let offset = 12;
  while (offset + 8 <= view.byteLength) {
    const chunkId = readAscii(view, offset, 4);
    const chunkSize = view.getUint32(offset + 4, false);
    const bodyStart = offset + 8;
    const clampedEnd = Math.min(view.byteLength, bodyStart + chunkSize);
    if (bodyStart > view.byteLength) break;

    if (chunkId === 'COMM' && chunkSize >= 18 && clampedEnd - bodyStart >= 18) {
      const channels = view.getUint16(bodyStart, false);
      const sampleFrames = view.getUint32(bodyStart + 2, false);
      const bitDepth = view.getUint16(bodyStart + 6, false);
      const sampleRate = Math.round(readExtended80Float(view, bodyStart + 8));
      if (sampleRate > 0) {
        result.sampleRate = sampleRate;
        result.bitDepth = bitDepth;
        result.duration = sampleFrames / sampleRate;
        result.bitrateKbps = Math.round((sampleRate * channels * bitDepth) / 1000);
      }
    } else if (chunkId === 'NAME' && !result.title) {
      result.title = decodeText(new Uint8Array(buffer, bodyStart, clampedEnd - bodyStart), 3).trim();
    } else if (chunkId === 'AUTH' && !result.artist) {
      result.artist = decodeText(new Uint8Array(buffer, bodyStart, clampedEnd - bodyStart), 3).trim();
    } else if (chunkId === 'ID3 ' || chunkId === 'id3 ') {
      const id3 = parseId3v2(buffer, bodyStart);
      Object.assign(result, {
        ...id3,
        sampleRate: result.sampleRate,
        bitDepth: result.bitDepth,
        bitrateKbps: result.bitrateKbps,
        duration: result.duration,
      });
    }

    offset = clampedEnd + (chunkSize % 2);
  }

  return result;
}

function parseOgg(buffer: ArrayBuffer): TagResult {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const result: TagResult = {};
  if (view.byteLength < 28 || readAscii(view, 0, 4) !== 'OggS') return result;

  // Reassemble second Ogg packet (VorbisComment or OpusTags) cleanly across multiple OggS pages
  let pos = 0;
  let pageCount = 0;
  let capturingCommentPacket = false;
  const packetChunks: Uint8Array[] = [];
  let totalPacketBytes = 0;

  while (pos + 27 <= view.byteLength && pageCount < 64 && totalPacketBytes < 4 * 1024 * 1024) {
    if (readAscii(view, pos, 4) !== 'OggS') break;
    pageCount++;
    const numSegments = view.getUint8(pos + 26);
    if (pos + 27 + numSegments > view.byteLength) break;

    let bodyOffset = pos + 27 + numSegments;
    for (let s = 0; s < numSegments; s++) {
      const segLen = view.getUint8(pos + 27 + s);
      if (bodyOffset + segLen > view.byteLength) break;
      const segData = bytes.subarray(bodyOffset, bodyOffset + segLen);
      bodyOffset += segLen;

      if (!capturingCommentPacket) {
        const isVorbisHeader =
          segData.byteLength >= 7 &&
          segData[0] === 0x03 &&
          segData[1] === 0x76 &&
          segData[2] === 0x6f &&
          segData[3] === 0x72 &&
          segData[4] === 0x62 &&
          segData[5] === 0x69 &&
          segData[6] === 0x73;
        const isOpusHeader =
          segData.byteLength >= 8 && readAscii(view, bodyOffset - segLen, 8) === 'OpusTags';

        if (isVorbisHeader) {
          capturingCommentPacket = true;
          const tail = segData.subarray(7);
          packetChunks.push(tail);
          totalPacketBytes += tail.byteLength;
          if (segLen < 255) break;
        } else if (isOpusHeader) {
          capturingCommentPacket = true;
          const tail = segData.subarray(8);
          packetChunks.push(tail);
          totalPacketBytes += tail.byteLength;
          if (segLen < 255) break;
        }
      } else {
        packetChunks.push(segData);
        totalPacketBytes += segLen;
        if (segLen < 255) {
          // Packet complete!
          const assembled = new Uint8Array(totalPacketBytes);
          let writeAt = 0;
          for (const chunk of packetChunks) {
            assembled.set(chunk, writeAt);
            writeAt += chunk.byteLength;
          }
          parseVorbisComments(assembled, result);
          return result;
        }
      }
    }

    if (capturingCommentPacket && numSegments > 0 && view.getUint8(pos + 27 + numSegments - 1) < 255) {
      const assembled = new Uint8Array(totalPacketBytes);
      let writeAt = 0;
      for (const chunk of packetChunks) {
        assembled.set(chunk, writeAt);
        writeAt += chunk.byteLength;
      }
      parseVorbisComments(assembled, result);
      return result;
    }

    pos = bodyOffset;
  }

  return result;
}

function probeDurationWithAudioElement(file: File): Promise<number> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const audio = new Audio();
    let settled = false;

    const finish = (dur: number) => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(url);
      audio.src = '';
      resolve(Number.isFinite(dur) && dur > 0 ? dur : 0);
    };

    const timer = window.setTimeout(() => finish(0), 2500);

    audio.addEventListener('loadedmetadata', () => {
      window.clearTimeout(timer);
      finish(audio.duration);
    });

    audio.addEventListener('error', () => {
      window.clearTimeout(timer);
      finish(0);
    });

    audio.preload = 'metadata';
    audio.src = url;
  });
}

function getId3v2EndOffset(view: DataView): number {
  if (view.byteLength < 10 || readAscii(view, 0, 3) !== 'ID3') return 0;
  const syncSafeSize =
    ((view.getUint8(6) & 0x7f) << 21) |
    ((view.getUint8(7) & 0x7f) << 14) |
    ((view.getUint8(8) & 0x7f) << 7) |
    (view.getUint8(9) & 0x7f);
  return Math.min(view.byteLength, 10 + syncSafeSize);
}

function detectContainerFormat(
  buffer: ArrayBuffer,
  file: { name: string },
): { format: string; payloadOffset: number } {
  const view = new DataView(buffer);
  const ext = getFileExtension(file.name);

  if (view.byteLength >= 4) {
    const magic4 = readAscii(view, 0, 4);
    if (magic4 === 'fLaC') return { format: 'FLAC', payloadOffset: 0 };
    if (magic4 === 'RIFF' && view.byteLength >= 12 && readAscii(view, 8, 4) === 'WAVE') {
      return { format: 'WAV', payloadOffset: 0 };
    }
    if (magic4 === 'FORM' && view.byteLength >= 12) {
      const form = readAscii(view, 8, 4);
      if (form === 'AIFF' || form === 'AIFC') return { format: 'AIFF', payloadOffset: 0 };
    }
    if (magic4 === 'OggS') return { format: ext === 'opus' ? 'OPUS' : 'OGG', payloadOffset: 0 };
    if (
      view.getUint8(0) === 0x1a &&
      view.getUint8(1) === 0x45 &&
      view.getUint8(2) === 0xdf &&
      view.getUint8(3) === 0xa3
    ) {
      return { format: 'WEBM', payloadOffset: 0 };
    }
    if (view.byteLength >= 8 && readAscii(view, 4, 4) === 'ftyp') {
      return { format: ext === 'mp4' ? 'MP4' : 'M4A', payloadOffset: 0 };
    }
    if (magic4.startsWith('ID3')) {
      const afterId3 = getId3v2EndOffset(view);
      if (afterId3 + 4 <= view.byteLength) {
        const inner4 = readAscii(view, afterId3, 4);
        if (inner4 === 'fLaC') return { format: 'FLAC', payloadOffset: afterId3 };
        if (inner4 === 'OggS') {
          return { format: ext === 'opus' ? 'OPUS' : 'OGG', payloadOffset: afterId3 };
        }
        if (afterId3 + 8 <= view.byteLength && readAscii(view, afterId3 + 4, 4) === 'ftyp') {
          return { format: ext === 'mp4' ? 'MP4' : 'M4A', payloadOffset: afterId3 };
        }
        if (ext === 'aac') return { format: 'AAC', payloadOffset: afterId3 };
      }
      if (ext === 'flac') return { format: 'FLAC', payloadOffset: afterId3 };
      return { format: 'MP3', payloadOffset: 0 };
    }
    // ADTS AAC sync word (0xFFFx where layer bits == 00)
    if (view.getUint8(0) === 0xff && (view.getUint8(1) & 0xf6) === 0xf0 && ext === 'aac') {
      return { format: 'AAC', payloadOffset: 0 };
    }
  }

  if (ext) return { format: ext.toUpperCase(), payloadOffset: 0 };
  return { format: 'AUDIO', payloadOffset: 0 };
}

function sniffImageMime(bytes: Uint8Array, fallback = 'image/jpeg'): string {
  if (bytes.length >= 4) {
    if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      return 'image/png';
    }
    if (
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes.length >= 12 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    ) {
      return 'image/webp';
    }
  }
  return fallback;
}

export function isAlacMp4Buffer(buffer: ArrayBuffer): boolean {
  try {
    return Boolean(parseMp4(buffer).isAlac);
  } catch {
    return false;
  }
}

export function stripPrependedId3Header(buffer: ArrayBuffer): ArrayBuffer {
  const view = new DataView(buffer);
  if (view.byteLength < 10 || readAscii(view, 0, 3) !== 'ID3') return buffer;
  const afterId3 = getId3v2EndOffset(view);
  if (afterId3 <= 10 || afterId3 + 4 > view.byteLength) return buffer;
  const inner4 = readAscii(view, afterId3, 4);
  const isMp4 = afterId3 + 8 <= view.byteLength && readAscii(view, afterId3 + 4, 4) === 'ftyp';
  if (inner4 === 'fLaC' || inner4 === 'OggS' || isMp4) {
    return buffer.slice(afterId3);
  }
  if (
    view.getUint8(afterId3) === 0xff &&
    (view.getUint8(afterId3 + 1) & 0xf6) === 0xf0
  ) {
    return buffer.slice(afterId3);
  }
  return buffer;
}

export function resolveAudioMimeType(format: string, fileType?: string): string {
  switch (format.toUpperCase()) {
    case 'MP3':
      return 'audio/mpeg';
    case 'M4A':
    case 'MP4':
    case 'ALAC':
      return 'audio/mp4';
    case 'AAC':
      return fileType === 'audio/mp4' ? 'audio/mp4' : 'audio/aac';
    case 'FLAC':
      return 'audio/flac';
    case 'WAV':
    case 'WAVE':
      return 'audio/wav';
    case 'AIFF':
    case 'AIF':
    case 'AIFC':
      return 'audio/aiff';
    case 'OGG':
    case 'OGA':
      return 'audio/ogg';
    case 'OPUS':
      return 'audio/ogg; codecs=opus';
    case 'WEBM':
      return 'audio/webm';
    default:
      if (fileType && fileType.startsWith('audio/')) return fileType;
      return 'audio/mpeg';
  }
}

export function convertAiffToWavBlob(buffer: ArrayBuffer): Blob | null {
  const view = new DataView(buffer);
  if (view.byteLength < 12 || readAscii(view, 0, 4) !== 'FORM') return null;
  const formType = readAscii(view, 8, 4);
  if (formType !== 'AIFF' && formType !== 'AIFC') return null;

  let channels = 0;
  let sampleFrames = 0;
  let bitDepth = 0;
  let sampleRate = 0;
  let compressionType = 'NONE';
  let ssndBodyStart = -1;
  let ssndBodyEnd = -1;

  let offset = 12;
  while (offset + 8 <= view.byteLength) {
    const chunkId = readAscii(view, offset, 4);
    const chunkSize = view.getUint32(offset + 4, false);
    const bodyStart = offset + 8;
    const clampedEnd = Math.min(view.byteLength, bodyStart + chunkSize);
    if (bodyStart > view.byteLength) break;

    if (chunkId === 'COMM' && clampedEnd - bodyStart >= 18) {
      channels = view.getUint16(bodyStart, false);
      sampleFrames = view.getUint32(bodyStart + 2, false);
      bitDepth = view.getUint16(bodyStart + 6, false);
      sampleRate = Math.round(readExtended80Float(view, bodyStart + 8));
      if (formType === 'AIFC' && clampedEnd - bodyStart >= 22) {
        compressionType = readAscii(view, bodyStart + 18, 4);
      }
    } else if (chunkId === 'SSND' && clampedEnd - bodyStart >= 8) {
      const ssndOffset = view.getUint32(bodyStart, false);
      ssndBodyStart = bodyStart + 8 + ssndOffset;
      ssndBodyEnd = clampedEnd;
    }

    offset = clampedEnd + (chunkSize % 2);
  }

  if (
    channels <= 0 ||
    sampleRate <= 0 ||
    bitDepth <= 0 ||
    ssndBodyStart < 0 ||
    ssndBodyEnd <= ssndBodyStart
  ) {
    return null;
  }

  const isFloat32 = (compressionType === 'fl32' || compressionType === 'FL32') && bitDepth === 32;
  const isLittleEndian = compressionType === 'sowt';
  if (
    compressionType !== 'NONE' &&
    compressionType !== 'sowt' &&
    !isFloat32
  ) {
    // Compressed AIFC codecs (e.g. ima4/alaw/ulaw) are not raw PCM
    return null;
  }

  if (channels > 32 || bitDepth > 32) {
    return null;
  }

  const srcBytes = new Uint8Array(buffer, ssndBodyStart, ssndBodyEnd - ssndBodyStart);
  const bytesPerSample = Math.ceil(bitDepth / 8);
  if (bytesPerSample < 1 || bytesPerSample > 4) return null;
  const frameBytes = channels * bytesPerSample;
  if (frameBytes <= 0) return null;
  const maxFramesByBytes = Math.floor(srcBytes.byteLength / frameBytes);
  const totalFrames =
    sampleFrames > 0 ? Math.min(sampleFrames, maxFramesByBytes) : maxFramesByBytes;
  if (totalFrames <= 0) return null;

  const outBytesPerSample = isFloat32 ? 2 : bytesPerSample;
  const outDataBytes = totalFrames * channels * outBytesPerSample;
  const wavBuf = new ArrayBuffer(44 + outDataBytes);
  const outView = new DataView(wavBuf);
  const outBytes = new Uint8Array(wavBuf);

  const writeStr = (pos: number, str: string) => {
    for (let i = 0; i < str.length; i++) outView.setUint8(pos + i, str.charCodeAt(i));
  };

  const outBits = outBytesPerSample * 8;
  const blockAlign = channels * outBytesPerSample;
  const byteRate = sampleRate * blockAlign;

  writeStr(0, 'RIFF');
  outView.setUint32(4, 36 + outDataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  outView.setUint32(16, 16, true);
  outView.setUint16(20, 1, true); // PCM
  outView.setUint16(22, channels, true);
  outView.setUint32(24, sampleRate, true);
  outView.setUint32(28, byteRate, true);
  outView.setUint16(32, blockAlign, true);
  outView.setUint16(34, outBits, true);
  writeStr(36, 'data');
  outView.setUint32(40, outDataBytes, true);

  const totalSamples = totalFrames * channels;
  if (isFloat32) {
    const srcView = new DataView(buffer, ssndBodyStart, totalFrames * frameBytes);
    for (let i = 0; i < totalSamples; i++) {
      const sample = srcView.getFloat32(i * 4, false);
      const clamped = Number.isFinite(sample) ? Math.max(-1, Math.min(1, sample)) : 0;
      outView.setInt16(44 + i * 2, clamped < 0 ? clamped * 32768 : clamped * 32767, true);
    }
  } else if (bytesPerSample === 1) {
    for (let i = 0; i < totalSamples; i++) {
      // Signed 8-bit AIFF -> unsigned 8-bit WAV
      outBytes[44 + i] = srcBytes[i] ^ 0x80;
    }
  } else if (isLittleEndian) {
    outBytes.set(srcBytes.subarray(0, outDataBytes), 44);
  } else {
    // Byte-swap big-endian AIFF samples (16-bit / 24-bit / 32-bit) to little-endian WAV
    for (let i = 0; i < totalSamples; i++) {
      const srcBase = i * bytesPerSample;
      const dstBase = 44 + i * bytesPerSample;
      for (let b = 0; b < bytesPerSample; b++) {
        outBytes[dstBase + b] = srcBytes[srcBase + bytesPerSample - 1 - b];
      }
    }
  }

  return new Blob([wavBuf], { type: 'audio/wav' });
}

export function convertExtensibleWavToPcmBlob(buffer: ArrayBuffer): Blob | null {
  const view = new DataView(buffer);
  if (view.byteLength < 44 || readAscii(view, 0, 4) !== 'RIFF' || readAscii(view, 8, 4) !== 'WAVE') {
    return null;
  }

  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitDepth = 0;
  let subFormatTag = 0;
  let dataStart = -1;
  let dataEnd = -1;

  let offset = 12;
  while (offset + 8 <= view.byteLength) {
    const chunkId = readAscii(view, offset, 4);
    const chunkSize = view.getUint32(offset + 4, true);
    const bodyStart = offset + 8;
    const clampedEnd = Math.min(view.byteLength, bodyStart + chunkSize);
    if (bodyStart > view.byteLength) break;

    if (chunkId === 'fmt ' && clampedEnd - bodyStart >= 16) {
      audioFormat = view.getUint16(bodyStart, true);
      channels = view.getUint16(bodyStart + 2, true);
      sampleRate = view.getUint32(bodyStart + 4, true);
      bitDepth = view.getUint16(bodyStart + 14, true);
      if (audioFormat === 0xfffe && clampedEnd - bodyStart >= 26) {
        subFormatTag = view.getUint16(bodyStart + 24, true);
      }
    } else if (chunkId === 'data') {
      dataStart = bodyStart;
      dataEnd = clampedEnd;
    }

    offset = clampedEnd + (chunkSize % 2);
  }

  const effectiveTag = audioFormat === 0xfffe ? subFormatTag : audioFormat;
  const needsRewrite =
    audioFormat === 0xfffe || audioFormat === 3 || (audioFormat === 1 && bitDepth > 24);
  if (
    !needsRewrite ||
    (effectiveTag !== 1 && effectiveTag !== 3) ||
    channels <= 0 ||
    channels > 32 ||
    sampleRate <= 0 ||
    dataStart < 0 ||
    dataEnd <= dataStart
  ) {
    return null;
  }

  const bytesPerSample = Math.ceil(bitDepth / 8);
  if (bytesPerSample < 1 || bytesPerSample > 8) return null;
  const frameBytes = channels * bytesPerSample;
  const totalFrames = Math.floor((dataEnd - dataStart) / frameBytes);
  if (totalFrames <= 0) return null;

  const outDataSize = totalFrames * channels * 2;
  const outBuf = new ArrayBuffer(44 + outDataSize);
  const outView = new DataView(outBuf);

  const writeStr = (pos: number, str: string) => {
    for (let i = 0; i < str.length; i++) outView.setUint8(pos + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  outView.setUint32(4, 36 + outDataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  outView.setUint32(16, 16, true);
  outView.setUint16(20, 1, true);
  outView.setUint16(22, channels, true);
  outView.setUint32(24, sampleRate, true);
  outView.setUint32(28, sampleRate * channels * 2, true);
  outView.setUint16(32, channels * 2, true);
  outView.setUint16(34, 16, true);
  writeStr(36, 'data');
  outView.setUint32(40, outDataSize, true);

  let writePos = 44;
  for (let i = 0; i < totalFrames * channels; i++) {
    const sampleOffset = dataStart + i * bytesPerSample;
    let normalized = 0;
    if (effectiveTag === 3 && bytesPerSample === 4) {
      const f = view.getFloat32(sampleOffset, true);
      normalized = Number.isFinite(f) ? f : 0;
    } else if (effectiveTag === 3 && bytesPerSample === 8) {
      const f = view.getFloat64(sampleOffset, true);
      normalized = Number.isFinite(f) ? f : 0;
    } else if (effectiveTag === 1 && bytesPerSample === 4) {
      normalized = view.getInt32(sampleOffset, true) / 2147483648;
    } else if (effectiveTag === 1 && bytesPerSample === 3) {
      const b0 = view.getUint8(sampleOffset);
      const b1 = view.getUint8(sampleOffset + 1);
      const b2 = view.getUint8(sampleOffset + 2);
      let s = b0 | (b1 << 8) | (b2 << 16);
      if (s & 0x800000) s |= ~0xffffff;
      normalized = s / 8388608;
    } else if (effectiveTag === 1 && bytesPerSample === 2) {
      normalized = view.getInt16(sampleOffset, true) / 32768;
    } else if (effectiveTag === 1 && bytesPerSample === 1) {
      normalized = (view.getUint8(sampleOffset) - 128) / 128;
    }
    const clamped = Math.max(-1, Math.min(1, normalized));
    outView.setInt16(writePos, clamped < 0 ? clamped * 32768 : clamped * 32767, true);
    writePos += 2;
  }

  return new Blob([outBuf], { type: 'audio/wav' });
}

export function audioBufferToWavBlob(audioBuffer: AudioBuffer): Blob {
  const channels = Math.min(2, audioBuffer.numberOfChannels || 1);
  const sampleRate = audioBuffer.sampleRate || 44100;
  const length = audioBuffer.length;
  const dataSize = length * channels * 2;
  const wavBuf = new ArrayBuffer(44 + dataSize);
  const view = new DataView(wavBuf);

  const writeStr = (pos: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(pos + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  const channelArrays: Float32Array[] = [];
  for (let c = 0; c < channels; c++) {
    channelArrays.push(audioBuffer.getChannelData(c));
  }

  let writePos = 44;
  for (let i = 0; i < length; i++) {
    for (let c = 0; c < channels; c++) {
      const s = Math.max(-1, Math.min(1, channelArrays[c][i]));
      view.setInt16(writePos, s < 0 ? s * 32768 : s * 32767, true);
      writePos += 2;
    }
  }

  return new Blob([wavBuf], { type: 'audio/wav' });
}

function blobToDataUrl(blob: Blob): Promise<string | undefined> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(typeof reader.result === 'string' ? reader.result : undefined);
    };
    reader.onerror = () => resolve(undefined);
    reader.readAsDataURL(blob);
  });
}

export async function parseAudioFile(file: File): Promise<ParsedAudioMetadata> {
  const buffer = await file.arrayBuffer();
  const detected = detectContainerFormat(buffer, file);
  let format = detected.format;
  let tagData: TagResult = {};

  try {
    if (format === 'FLAC') {
      const id3 = detected.payloadOffset > 0 ? parseId3v2(buffer, 0) : {};
      await decompressId3Frames(id3);
      const flac = parseFlac(buffer, detected.payloadOffset);
      tagData = {
        ...id3,
        ...flac,
        lyricsRaw: flac.lyricsRaw || id3.lyricsRaw,
        syncedLyrics: flac.syncedLyrics || id3.syncedLyrics,
        artworkBlob: flac.artworkBlob || id3.artworkBlob,
      };
    } else if (format === 'M4A' || format === 'MP4' || format === 'ALAC' || format === 'AAC') {
      const id3 = detected.payloadOffset > 0 ? parseId3v2(buffer, 0) : {};
      await decompressId3Frames(id3);
      const mp4 = parseMp4(buffer);
      if (mp4.isAlac) format = 'ALAC';
      tagData = {
        ...id3,
        ...mp4,
        lyricsRaw: mp4.lyricsRaw || id3.lyricsRaw,
        syncedLyrics: mp4.syncedLyrics || id3.syncedLyrics,
        artworkBlob: mp4.artworkBlob || id3.artworkBlob,
      };
    } else if (format === 'WAV') {
      tagData = parseWav(buffer);
      await decompressId3Frames(tagData);
    } else if (format === 'AIFF') {
      tagData = parseAiff(buffer);
      await decompressId3Frames(tagData);
    } else if (format === 'OGG' || format === 'OPUS') {
      tagData = parseOgg(buffer);
    } else {
      tagData = parseId3v2(buffer, 0);
      await decompressId3Frames(tagData);
      parseApeV2Tail(buffer, tagData);
      parseLyrics3v2Tail(buffer, tagData);
      const mp3Info = parseMp3FrameInfo(buffer, tagData.tagEndOffset || 0);
      if (!tagData.bitrateKbps && mp3Info.bitrateKbps) tagData.bitrateKbps = mp3Info.bitrateKbps;
      if (!tagData.sampleRate && mp3Info.sampleRate) tagData.sampleRate = mp3Info.sampleRate;
      if (!tagData.duration && mp3Info.duration) tagData.duration = mp3Info.duration;
    }
  } catch {
    // Preserve partially parsed metadata or fall back to filename & audio duration probe
  }

  let duration = tagData.duration || 0;
  if (duration <= 0) {
    duration = await probeDurationWithAudioElement(file);
  }

  let bitrateKbps = tagData.bitrateKbps || 0;
  if (bitrateKbps <= 0 && duration > 0) {
    bitrateKbps = Math.max(1, Math.round((file.size * 8) / duration / 1000));
  }

  const fallback = fallbackTitleFromFileName(file.name);
  const cleanBuffer =
    detected.payloadOffset > 0 && format !== 'MP3'
      ? buffer.slice(detected.payloadOffset)
      : buffer;
  const audioBlob = new Blob([cleanBuffer], { type: resolveAudioMimeType(format, file.type) });
  const artworkDataUrl = tagData.artworkBlob ? await blobToDataUrl(tagData.artworkBlob) : undefined;

  return {
    title: tagData.title || fallback.title,
    artist: tagData.artist || fallback.artist,
    albumArtist: tagData.albumArtist || undefined,
    album: tagData.album || 'Single / Unknown Album',
    trackNumber: tagData.trackNumber ?? fallback.trackNumber,
    duration,
    format,
    bitrateKbps,
    sampleRate: tagData.sampleRate,
    bitDepth: tagData.bitDepth,
    artworkBlob: tagData.artworkBlob,
    artworkDataUrl,
    audioBlob,
    lyricsRaw: tagData.lyricsRaw,
    syncedLyrics: tagData.syncedLyrics,
  };
}

export async function extractEmbeddedLyricsFromBuffer(
  buffer: ArrayBuffer,
  fileName: string,
  formatHint?: string,
): Promise<{ lyricsRaw?: string; syncedLyrics?: LyricLine[] }> {
  const detected = detectContainerFormat(buffer, { name: fileName });
  const format = detected.format || formatHint?.toUpperCase() || 'AUDIO';
  let tagData: TagResult = {};

  try {
    if (format === 'FLAC') {
      const id3 = detected.payloadOffset > 0 ? parseId3v2(buffer, 0) : {};
      await decompressId3Frames(id3);
      const flac = parseFlac(buffer, detected.payloadOffset);
      tagData = {
        lyricsRaw: flac.lyricsRaw || id3.lyricsRaw,
        syncedLyrics: flac.syncedLyrics || id3.syncedLyrics,
      };
    } else if (format === 'M4A' || format === 'MP4' || format === 'ALAC' || format === 'AAC') {
      const id3 = detected.payloadOffset > 0 ? parseId3v2(buffer, 0) : {};
      await decompressId3Frames(id3);
      const mp4 = parseMp4(buffer);
      tagData = {
        lyricsRaw: mp4.lyricsRaw || id3.lyricsRaw,
        syncedLyrics: mp4.syncedLyrics || id3.syncedLyrics,
      };
    } else if (format === 'WAV') {
      tagData = parseWav(buffer);
      await decompressId3Frames(tagData);
    } else if (format === 'AIFF') {
      tagData = parseAiff(buffer);
      await decompressId3Frames(tagData);
    } else if (format === 'OGG' || format === 'OPUS') {
      tagData = parseOgg(buffer);
    } else {
      tagData = parseId3v2(buffer, 0);
      await decompressId3Frames(tagData);
      parseApeV2Tail(buffer, tagData);
      parseLyrics3v2Tail(buffer, tagData);
    }
  } catch {
    return {};
  }

  return {
    lyricsRaw: tagData.lyricsRaw,
    syncedLyrics: tagData.syncedLyrics,
  };
}
