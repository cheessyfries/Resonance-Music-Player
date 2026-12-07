import { useCallback, useEffect, useRef, useState } from 'react';
import { EQ_FREQUENCIES, type EqBandGains, type Track } from '../types/audio';
import {
  audioBufferToWavBlob,
  convertAiffToWavBlob,
  convertExtensibleWavToPcmBlob,
  isAlacMp4Buffer,
  stripPrependedId3Header,
} from '../utils/audioMetadata';
import { getTrackAudioBlob } from '../utils/storage';

interface UseAudioEngineOptions {
  tracks: Track[];
  initialTrackId?: string;
  initialShuffle: boolean;
  initialEqEnabled: boolean;
  initialEqGains: EqBandGains;
  gaplessPlayback: boolean;
  crossfadeSeconds: number;
  skipIntervalSeconds: number;
  onTrackPlayed: (trackId: string) => void;
  onPreferencesChange: (patch: {
    shuffle?: boolean;
    eqEnabled?: boolean;
    eqGains?: EqBandGains;
    lastTrackId?: string;
  }) => void;
}

function needsWebAudioEq(enabled: boolean, gains: EqBandGains): boolean {
  return enabled && gains.some((g) => Math.abs(g) > 0.01);
}

function inferImageMimeFromUrl(url: string): string {
  if (url.startsWith('data:image/png')) return 'image/png';
  const match = url.match(/^data:(image\/[a-zA-Z0-9+.-]+);/);
  return match ? match[1] : 'image/png';
}

async function convertArtworkUrlToDataUrl(url: string): Promise<string | null> {
  if (!url) return null;
  if (url.startsWith('data:')) return url;

  if (typeof Image === 'undefined' || typeof document === 'undefined') {
    return url;
  }

  return await new Promise<string | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const size = 512;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(url);
          return;
        }
        const natW = img.naturalWidth || size;
        const natH = img.naturalHeight || size;
        const scale = Math.max(size / natW, size / natH);
        const drawW = natW * scale;
        const drawH = natH * scale;
        const dx = (size - drawW) / 2;
        const dy = (size - drawH) / 2;
        ctx.drawImage(img, dx, dy, drawW, drawH);
        resolve(canvas.toDataURL('image/png'));
      } catch {
        resolve(url);
      }
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

function safeSetCurrentTime(deck: HTMLAudioElement | null | undefined, seconds: number): void {
  if (!deck || !Number.isFinite(seconds) || seconds < 0) return;
  try {
    deck.currentTime = seconds;
  } catch {
    // Ignore invalid seek state on unloaded or transitioning media elements
  }
}

function isWebmMagic(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 4) return false;
  const bytes = new Uint8Array(buffer, 0, 4);
  return bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
}

interface WebKitAudioElement extends HTMLAudioElement {
  webkitShowPlaybackTargetPicker?: () => void;
  webkitCurrentPlaybackTargetIsWireless?: boolean;
}

interface WebKitPlaybackTargetAvailabilityEvent extends Event {
  availability?: 'available' | 'not-available';
}

export function useAudioEngine({
  tracks,
  initialTrackId,
  initialShuffle,
  initialEqEnabled,
  initialEqGains,
  gaplessPlayback,
  crossfadeSeconds,
  skipIntervalSeconds,
  onTrackPlayed,
  onPreferencesChange,
}: UseAudioEngineOptions) {
  const decksRef = useRef<[HTMLAudioElement | null, HTMLAudioElement | null]>([null, null]);
  const detachListenersRef = useRef<[(() => void) | null, (() => void) | null]>([null, null]);
  const activeDeckIdxRef = useRef<0 | 1>(0);
  const deckTrackIdsRef = useRef<[string | undefined, string | undefined]>([undefined, undefined]);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const deckGainsRef = useRef<[GainNode | null, GainNode | null]>([null, null]);
  const filtersRef = useRef<BiquadFilterNode[]>([]);
  const blobUrlCacheRef = useRef<Map<string, string>>(new Map());
  const artworkDataUrlCacheRef = useRef<Map<string, string>>(new Map());
  const recoveryPromisesRef = useRef<Map<string, Promise<string | null>>>(new Map());
  const detectedAlacIdsRef = useRef<Set<string>>(new Set());
  const userPlaybackRequestedRef = useRef<boolean>(false);
  const transitionTriggeredForRef = useRef<string | null>(null);
  const upcomingTrackIdRef = useRef<string | undefined>(undefined);
  const volumeFadeTimerRef = useRef<number | null>(null);
  const simulatedModeRef = useRef<boolean>(false);
  const simTrackIdsRef = useRef<Set<string>>(new Set());
  const simTimerRef = useRef<number | null>(null);
  const simTimeRef = useRef<number>(0);
  const simPlayingRef = useRef<boolean>(false);
  const simLastTickRef = useRef<number>(0);
  const nextRef = useRef<() => void>(() => {});

  const [currentTrackId, setCurrentTrackId] = useState<string | undefined>(initialTrackId);
  const [queueIds, setQueueIds] = useState<string[]>([]);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [shuffle, setShuffle] = useState(initialShuffle);
  const [eqEnabled, setEqEnabled] = useState(initialEqEnabled);
  const [eqGains, setEqGains] = useState<EqBandGains>(initialEqGains);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [airPlaySupported] = useState<boolean>(
    () =>
      typeof HTMLAudioElement !== 'undefined' &&
      typeof (HTMLAudioElement.prototype as WebKitAudioElement).webkitShowPlaybackTargetPicker ===
        'function',
  );
  const [airPlayAvailable, setAirPlayAvailable] = useState(false);
  const [isAirPlayActive, setIsAirPlayActive] = useState(false);

  const currentTrack = tracks.find((t) => t.id === currentTrackId) ?? null;

  const stateRef = useRef({
    tracks,
    queueIds,
    currentTrackId,
    shuffle,
    isPlaying,
    currentTime,
    duration,
    gaplessPlayback,
    crossfadeSeconds,
    skipIntervalSeconds,
  });
  stateRef.current = {
    tracks,
    queueIds,
    currentTrackId,
    shuffle,
    isPlaying,
    currentTime,
    duration,
    gaplessPlayback,
    crossfadeSeconds,
    skipIntervalSeconds,
  };

  const eqStateRef = useRef({ eqEnabled, eqGains });
  eqStateRef.current = { eqEnabled, eqGains };

  const clearVolumeFade = () => {
    if (volumeFadeTimerRef.current !== null) {
      window.clearInterval(volumeFadeTimerRef.current);
      volumeFadeTimerRef.current = null;
    }
  };

  const stopSimulatedTimer = useCallback(() => {
    if (simTimerRef.current !== null) {
      window.clearInterval(simTimerRef.current);
      simTimerRef.current = null;
    }
    simPlayingRef.current = false;
  }, []);

  const getSimulatedDuration = useCallback((trackId?: string): number => {
    const meta = trackId ? stateRef.current.tracks.find((t) => t.id === trackId) : undefined;
    if (meta && Number.isFinite(meta.duration) && meta.duration > 0) {
      return meta.duration;
    }
    if (Number.isFinite(stateRef.current.duration) && stateRef.current.duration > 0) {
      return stateRef.current.duration;
    }
    return 180;
  }, []);

  const resolveTrackBlobUrl = useCallback(async (trackId: string): Promise<string | null> => {
    const meta = stateRef.current.tracks.find((t) => t.id === trackId);
    const cached = blobUrlCacheRef.current.get(trackId);
    if (cached) return cached;

    let blob: Blob | undefined;
    try {
      blob = await getTrackAudioBlob(trackId, meta?.format);
    } catch {
      return null;
    }
    if (!blob) return null;

    let playableBlob: Blob = blob;
    const fmt = meta?.format?.toUpperCase() ?? '';
    if (
      fmt === 'AIFF' ||
      fmt === 'WAV' ||
      fmt === 'FLAC' ||
      fmt === 'OGG' ||
      fmt === 'OPUS' ||
      fmt === 'WEBM' ||
      fmt === 'M4A' ||
      fmt === 'MP4' ||
      fmt === 'ALAC' ||
      fmt === 'AAC'
    ) {
      try {
        const buf = await blob.arrayBuffer();
        if (fmt === 'AIFF') {
          if (typeof Audio !== 'undefined' && !new Audio().canPlayType('audio/aiff')) {
            const wav = convertAiffToWavBlob(buf);
            if (wav) playableBlob = wav;
          }
        } else if (fmt === 'WAV') {
          const pcmWav = convertExtensibleWavToPcmBlob(buf);
          if (pcmWav) playableBlob = pcmWav;
        } else {
          const stripped = stripPrependedId3Header(buf);
          if (isWebmMagic(stripped) && (blob.type !== 'audio/webm' || stripped !== buf)) {
            playableBlob = new Blob([stripped], { type: 'audio/webm' });
          } else if (stripped !== buf) {
            playableBlob = new Blob([stripped], { type: blob.type || undefined });
          }
          if ((fmt === 'M4A' || fmt === 'MP4' || fmt === 'ALAC') && isAlacMp4Buffer(stripped)) {
            detectedAlacIdsRef.current.add(trackId);
          }
        }
      } catch {
        // Fallback to original blob
      }
    }

    try {
      const url = URL.createObjectURL(playableBlob);
      blobUrlCacheRef.current.set(trackId, url);
      return url;
    } catch {
      return null;
    }
  }, []);

  const recoverPlayableBlobUrl = useCallback((trackId: string): Promise<string | null> => {
    const existingPromise = recoveryPromisesRef.current.get(trackId);
    if (existingPromise) return existingPromise;

    const job = (async () => {
      const meta = stateRef.current.tracks.find((t) => t.id === trackId);
      let blob: Blob | undefined;
      try {
        blob = await getTrackAudioBlob(trackId, meta?.format);
      } catch {
        return null;
      }
      if (!blob) return null;

      let buf: ArrayBuffer;
      try {
        buf = await blob.arrayBuffer();
      } catch {
        return null;
      }

      const fmt = meta?.format?.toUpperCase() ?? '';
      let recoveredBlob: Blob | null = null;

      if (fmt !== 'MP3') {
        const stripped = stripPrependedId3Header(buf);
        if (stripped !== buf) {
          buf = stripped;
          recoveredBlob = new Blob([stripped], {
            type: isWebmMagic(stripped) ? 'audio/webm' : blob.type || undefined,
          });
        } else if ((fmt === 'OGG' || fmt === 'OPUS') && isWebmMagic(buf) && blob.type !== 'audio/webm') {
          recoveredBlob = new Blob([buf], { type: 'audio/webm' });
        }
      }

      if ((fmt === 'M4A' || fmt === 'MP4' || fmt === 'ALAC') && isAlacMp4Buffer(buf)) {
        detectedAlacIdsRef.current.add(trackId);
      }

      if (!recoveredBlob) {
        recoveredBlob = convertAiffToWavBlob(buf) ?? convertExtensibleWavToPcmBlob(buf);
      }

      if (!recoveredBlob) {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          let tempCtx: AudioContext | null = null;
          try {
            tempCtx = audioCtxRef.current ?? new AudioCtx();
            const decoded = await tempCtx.decodeAudioData(buf.slice(0));
            recoveredBlob = audioBufferToWavBlob(decoded);
          } catch {
            recoveredBlob = null;
          } finally {
            if (tempCtx && tempCtx !== audioCtxRef.current && tempCtx.state !== 'closed') {
              tempCtx.close().catch(() => {});
            }
          }
        }
      }

      if (!recoveredBlob) {
        return null;
      }

      const oldUrl = blobUrlCacheRef.current.get(trackId);
      if (oldUrl && oldUrl.startsWith('blob:')) {
        try {
          URL.revokeObjectURL(oldUrl);
        } catch {
          // Ignore revoke errors
        }
      }

      try {
        const newUrl = URL.createObjectURL(recoveredBlob);
        blobUrlCacheRef.current.set(trackId, newUrl);
        return newUrl;
      } catch {
        return null;
      }
    })().finally(() => {
      recoveryPromisesRef.current.delete(trackId);
    });

    recoveryPromisesRef.current.set(trackId, job);
    return job;
  }, []);

  const getActiveOrder = useCallback((): string[] => {
    const validIds = stateRef.current.tracks.map((t) => t.id);
    const q = stateRef.current.queueIds.filter((id) => validIds.includes(id));
    return q.length > 0 ? q : validIds;
  }, []);

  const startSimulatedTimer = useCallback(
    (trackId: string, startAtSec?: number) => {
      stopSimulatedTimer();
      decksRef.current[0]?.pause();
      decksRef.current[1]?.pause();
      simulatedModeRef.current = true;
      simTrackIdsRef.current.add(trackId);
      const maxDur = getSimulatedDuration(trackId);
      setDuration(maxDur);

      const baseStart =
        typeof startAtSec === 'number' && Number.isFinite(startAtSec)
          ? startAtSec >= maxDur
            ? 0
            : Math.max(0, startAtSec)
          : simTimeRef.current >= maxDur
            ? 0
            : Math.max(0, simTimeRef.current);

      simTimeRef.current = baseStart;
      setCurrentTime(baseStart);
      simPlayingRef.current = true;
      simLastTickRef.current = performance.now();
      setPlaybackError(null);
      setIsPlaying(true);

      simTimerRef.current = window.setInterval(() => {
        if (stateRef.current.currentTrackId !== trackId) {
          stopSimulatedTimer();
          return;
        }
        const now = performance.now();
        const elapsed = (now - simLastTickRef.current) / 1000;
        simLastTickRef.current = now;
        const step = elapsed > 0 && elapsed < 1 ? elapsed : 0.05;
        const durLimit = getSimulatedDuration(trackId);
        const nextTime = simTimeRef.current + step;

        if (nextTime >= durLimit) {
          simTimeRef.current = durLimit;
          setCurrentTime(durLimit);
          stopSimulatedTimer();
          const order = getActiveOrder();
          if (order.length > 1) {
            nextRef.current();
          } else {
            setIsPlaying(false);
          }
          return;
        }

        simTimeRef.current = nextTime;
        setCurrentTime(nextTime);
      }, 50);
    },
    [getActiveOrder, getSimulatedDuration, stopSimulatedTimer],
  );

  const peekNextTrackId = useCallback(
    (fromTrackId?: string, orderOverride?: string[]): string | undefined => {
      const order = orderOverride ?? getActiveOrder();
      if (order.length === 0) return undefined;

      // Reuse pre-selected next track if still valid and not the current track
      if (
        upcomingTrackIdRef.current &&
        upcomingTrackIdRef.current !== fromTrackId &&
        order.includes(upcomingTrackIdRef.current)
      ) {
        return upcomingTrackIdRef.current;
      }

      if (stateRef.current.shuffle && order.length > 1) {
        const candidates = order.filter((id) => id !== fromTrackId);
        const picked = candidates[Math.floor(Math.random() * candidates.length)];
        upcomingTrackIdRef.current = picked;
        return picked;
      }

      const idx = fromTrackId ? order.indexOf(fromTrackId) : -1;
      const nextIdx = idx >= 0 ? (idx + 1) % order.length : 0;
      const nextId = order[nextIdx];
      upcomingTrackIdRef.current = nextId;
      return nextId;
    },
    [getActiveOrder],
  );

  // Only attach Web Audio EQ graph when non-flat EQ is active on local files so default playback
  // (and cross-origin external module streams) stays on the native OS media pipeline.
  const ensureEqGraphIfNeeded = useCallback((forTrackId?: string) => {
    if (!needsWebAudioEq(eqStateRef.current.eqEnabled, eqStateRef.current.eqGains)) {
      return;
    }

    const [deck0, deck1] = decksRef.current;
    if (!deck0 || !deck1) return;

    if (!audioCtxRef.current) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      try {
        const ctx = new AudioCtx();
        const source0 = ctx.createMediaElementSource(deck0);
        const source1 = ctx.createMediaElementSource(deck1);

        const gain0 = ctx.createGain();
        const gain1 = ctx.createGain();
        gain0.gain.value = activeDeckIdxRef.current === 0 ? 1 : 0;
        gain1.gain.value = activeDeckIdxRef.current === 1 ? 1 : 0;

        const mixer = ctx.createGain();
        source0.connect(gain0);
        source1.connect(gain1);
        gain0.connect(mixer);
        gain1.connect(mixer);

        const filters = EQ_FREQUENCIES.map((freq, idx) => {
          const filter = ctx.createBiquadFilter();
          if (idx === 0) filter.type = 'lowshelf';
          else if (idx === EQ_FREQUENCIES.length - 1) filter.type = 'highshelf';
          else {
            filter.type = 'peaking';
            filter.Q.value = 1.4;
          }
          filter.frequency.value = freq;
          filter.gain.value = eqStateRef.current.eqEnabled ? (eqStateRef.current.eqGains[idx] ?? 0) : 0;
          return filter;
        });

        let prev: AudioNode = mixer;
        for (const f of filters) {
          prev.connect(f);
          prev = f;
        }
        prev.connect(ctx.destination);

        ctx.onstatechange = () => {
          if (stateRef.current.isPlaying && ctx.state !== 'running') {
            void ctx.resume().catch(() => {});
          }
        };

        audioCtxRef.current = ctx;
        deckGainsRef.current = [gain0, gain1];
        filtersRef.current = filters;
      } catch {
        return;
      }
    }

    if (audioCtxRef.current && audioCtxRef.current.state !== 'running') {
      void audioCtxRef.current.resume().catch(() => {});
    }
  }, []);

  // Pre-warm blob URL (always, including Shuffle!) and standby deck (when foregrounded & gapless)
  const preloadUpcoming = useCallback(
    async (currentId: string, orderOverride?: string[]) => {
      try {
        const nextId = peekNextTrackId(currentId, orderOverride);
        if (!nextId || nextId === currentId) return;

        const url = await resolveTrackBlobUrl(nextId);
        if (!url) return;

        if (!stateRef.current.gaplessPlayback) return;

        const standbyIdx: 0 | 1 = activeDeckIdxRef.current === 0 ? 1 : 0;
        const standbyDeck = decksRef.current[standbyIdx];
        if (!standbyDeck) return;

        if (deckTrackIdsRef.current[standbyIdx] === nextId && standbyDeck.src === url) {
          return;
        }

        standbyDeck.pause();
        deckTrackIdsRef.current[standbyIdx] = nextId;
        standbyDeck.src = url;
        safeSetCurrentTime(standbyDeck, 0);
      } catch {
        // Ignore pre-buffer errors
      }
    },
    [peekNextTrackId, resolveTrackBlobUrl],
  );

  const loadAndPlayTrack = useCallback(
    async (
      trackId: string,
      customQueueIds?: string[],
      autoplay = true,
      fadeSeconds = 0,
    ) => {
      const [deck0, deck1] = decksRef.current;
      if (!deck0 || !deck1) return;
      userPlaybackRequestedRef.current = autoplay;
      setPlaybackError(null);
      transitionTriggeredForRef.current = null;
      clearVolumeFade();
      stopSimulatedTimer();
      simulatedModeRef.current = false;
      simTimeRef.current = 0;

      if (autoplay) {
        ensureEqGraphIfNeeded(trackId);
      }

      const effectiveOrder =
        customQueueIds ??
        (stateRef.current.queueIds.length > 0
          ? stateRef.current.queueIds
          : stateRef.current.tracks.map((t) => t.id));

      if (customQueueIds) {
        setQueueIds(customQueueIds);
      } else if (stateRef.current.queueIds.length === 0) {
        setQueueIds(effectiveOrder);
      }

      // Reset upcoming pointer so peekNextTrackId computes the song AFTER trackId
      upcomingTrackIdRef.current = undefined;

      const currentIdx = activeDeckIdxRef.current;
      const otherIdx: 0 | 1 = currentIdx === 0 ? 1 : 0;
      const currentDeck = decksRef.current[currentIdx]!;
      const otherDeck = decksRef.current[otherIdx]!;

      const isHidden = typeof document !== 'undefined' && document.hidden;
      const standbyHasTrack =
        !isHidden &&
        deckTrackIdsRef.current[otherIdx] === trackId &&
        Boolean(otherDeck.src) &&
        !otherDeck.error;

      const targetIdx: 0 | 1 = standbyHasTrack ? otherIdx : currentIdx;
      const outgoingIdx: 0 | 1 = targetIdx === 0 ? 1 : 0;
      const targetDeck = decksRef.current[targetIdx]!;
      const outgoingDeck = decksRef.current[outgoingIdx]!;

      setCurrentTrackId(trackId);
      onPreferencesChange({ lastTrackId: trackId });
      setCurrentTime(0);

      const trackMeta = stateRef.current.tracks.find((t) => t.id === trackId);
      setDuration(trackMeta && trackMeta.duration > 0 ? trackMeta.duration : 0);

      if (simTrackIdsRef.current.has(trackId)) {
        outgoingDeck.pause();
        targetDeck.pause();
        activeDeckIdxRef.current = targetIdx;
        if (autoplay) {
          startSimulatedTimer(trackId, 0);
          onTrackPlayed(trackId);
          void preloadUpcoming(trackId, effectiveOrder);
        } else {
          simulatedModeRef.current = true;
          setIsPlaying(false);
        }
        return;
      }

      // Check synchronous cache first so background transitions never hit an await before play()!
      let url: string | null = blobUrlCacheRef.current.get(trackId) ?? null;
      if (!url) {
        url = await resolveTrackBlobUrl(trackId);
      }
      if (!url) {
        if (autoplay) {
          startSimulatedTimer(trackId, 0);
          onTrackPlayed(trackId);
          void preloadUpcoming(trackId, effectiveOrder);
        } else {
          simulatedModeRef.current = true;
          setIsPlaying(false);
        }
        return;
      }

      if (!standbyHasTrack && (deckTrackIdsRef.current[targetIdx] !== trackId || targetDeck.src !== url || targetDeck.error)) {
        targetDeck.pause();
        deckTrackIdsRef.current[targetIdx] = trackId;
        targetDeck.src = url;
      } else {
        safeSetCurrentTime(targetDeck, 0);
      }

      activeDeckIdxRef.current = targetIdx;

      const ctx = audioCtxRef.current;
      const [gain0, gain1] = deckGainsRef.current;
      const targetGain = targetIdx === 0 ? gain0 : gain1;
      const outgoingGain = outgoingIdx === 0 ? gain0 : gain1;

      if (autoplay) {
        if (ctx && ctx.state !== 'running') {
          void ctx.resume().catch(() => {});
        }

        if (ctx && targetGain && outgoingGain) {
          const now = ctx.currentTime;
          if (fadeSeconds > 0 && outgoingDeck !== targetDeck && !outgoingDeck.paused) {
            targetGain.gain.cancelScheduledValues(now);
            targetGain.gain.setValueAtTime(0.001, now);
            targetGain.gain.linearRampToValueAtTime(1, now + fadeSeconds);

            outgoingGain.gain.cancelScheduledValues(now);
            outgoingGain.gain.setValueAtTime(outgoingGain.gain.value || 1, now);
            outgoingGain.gain.linearRampToValueAtTime(0, now + fadeSeconds);

            window.setTimeout(() => {
              if (activeDeckIdxRef.current !== outgoingIdx) {
                outgoingDeck.pause();
                safeSetCurrentTime(outgoingDeck, 0);
              }
            }, fadeSeconds * 1000 + 80);
          } else {
            if (outgoingDeck !== targetDeck) {
              outgoingDeck.pause();
              safeSetCurrentTime(outgoingDeck, 0);
            }
            targetGain.gain.cancelScheduledValues(now);
            targetGain.gain.setValueAtTime(1, now);
            outgoingGain.gain.cancelScheduledValues(now);
            outgoingGain.gain.setValueAtTime(0, now);
          }
        } else {
          if (fadeSeconds > 0 && outgoingDeck !== targetDeck && !outgoingDeck.paused) {
            targetDeck.volume = 0.01;
            const steps = Math.max(4, Math.round((fadeSeconds * 1000) / 50));
            let step = 0;
            volumeFadeTimerRef.current = window.setInterval(() => {
              step++;
              const ratio = Math.max(0, Math.min(1, step / steps));
              targetDeck.volume = ratio;
              outgoingDeck.volume = Math.max(0, Math.min(1, 1 - ratio));
              if (ratio >= 1) {
                clearVolumeFade();
                if (activeDeckIdxRef.current !== outgoingIdx) {
                  outgoingDeck.pause();
                  safeSetCurrentTime(outgoingDeck, 0);
                  outgoingDeck.volume = 1;
                }
              }
            }, 50);
          } else {
            if (outgoingDeck !== targetDeck) {
              outgoingDeck.pause();
              safeSetCurrentTime(outgoingDeck, 0);
            }
            targetDeck.volume = 1;
          }
        }

        try {
          await targetDeck.play();
          setIsPlaying(true);
          onTrackPlayed(trackId);
          void preloadUpcoming(trackId, effectiveOrder);
        } catch (err) {
          // If standby deck failed NotAllowedError (e.g. background OS restriction),
          // immediately fall back to playing synchronously on the already-authorized deck.
          if (
            err instanceof Error &&
            err.name === 'NotAllowedError' &&
            targetDeck !== currentDeck
          ) {
            try {
              activeDeckIdxRef.current = currentIdx;
              deckTrackIdsRef.current[currentIdx] = trackId;
              currentDeck.src = url;
              safeSetCurrentTime(currentDeck, 0);
              currentDeck.volume = 1;
              await currentDeck.play();
              setIsPlaying(true);
              onTrackPlayed(trackId);
              void preloadUpcoming(trackId, effectiveOrder);
              return;
            } catch {
              // Fall through to error handling below
            }
          }

          if (err instanceof Error && err.name !== 'AbortError') {
            if (err.name === 'NotAllowedError') {
              setIsPlaying(false);
              setPlaybackError('Tap play to start audio playback.');
              return;
            }

            // Attempt fallback decode (ID3-strip / AIFF->WAV / Extensible WAV / AudioContext.decodeAudioData->WAV)
            let recoveredUrl: string | null = null;
            try {
              recoveredUrl = await recoverPlayableBlobUrl(trackId);
            } catch {
              recoveredUrl = null;
            }
            if (recoveredUrl && stateRef.current.currentTrackId === trackId) {
              try {
                if (targetDeck.src !== recoveredUrl) {
                  deckTrackIdsRef.current[targetIdx] = trackId;
                  targetDeck.src = recoveredUrl;
                }
                targetDeck.volume = 1;
                await targetDeck.play();
                setIsPlaying(true);
                setPlaybackError(null);
                onTrackPlayed(trackId);
                void preloadUpcoming(trackId, effectiveOrder);
                return;
              } catch (recoverErr) {
                if (recoverErr instanceof Error && recoverErr.name === 'NotAllowedError') {
                  setIsPlaying(false);
                  setPlaybackError('Tap play to start audio playback.');
                  return;
                }
                if (recoverErr instanceof Error && recoverErr.name === 'AbortError') {
                  return;
                }
              }
            }

            // Browser could not decode audio; fall back to simulated playback timer
            startSimulatedTimer(trackId, 0);
            onTrackPlayed(trackId);
            void preloadUpcoming(trackId, effectiveOrder);
          } else {
            setIsPlaying(false);
          }
        }
      } else if (currentDeck !== targetDeck) {
        outgoingDeck.pause();
      }
    },
    [
      ensureEqGraphIfNeeded,
      onPreferencesChange,
      onTrackPlayed,
      preloadUpcoming,
      recoverPlayableBlobUrl,
      resolveTrackBlobUrl,
      startSimulatedTimer,
      stopSimulatedTimer,
    ],
  );

  // Advance track synchronously when possible (essential for background / phone lock!)
  const advanceToTrackFromEvent = useCallback(
    (nextId: string, order: string[], fade = 0) => {
      const cachedUrl = blobUrlCacheRef.current.get(nextId);
      const isHidden = typeof document !== 'undefined' && document.hidden;
      const activeIdx = activeDeckIdxRef.current;
      const activeDeck = decksRef.current[activeIdx];

      // When backgrounded/screen-locked with cached blob URL, reuse active deck synchronously!
      if (isHidden && cachedUrl && activeDeck && fade === 0 && !simTrackIdsRef.current.has(nextId)) {
        stopSimulatedTimer();
        simulatedModeRef.current = false;
        simTimeRef.current = 0;
        transitionTriggeredForRef.current = null;
        upcomingTrackIdRef.current = undefined;
        setPlaybackError(null);
        setCurrentTrackId(nextId);
        onPreferencesChange({ lastTrackId: nextId });
        deckTrackIdsRef.current[activeIdx] = nextId;
        activeDeck.src = cachedUrl;
        safeSetCurrentTime(activeDeck, 0);
        activeDeck.volume = 1;
        setCurrentTime(0);

        const trackMeta = stateRef.current.tracks.find((t) => t.id === nextId);
        if (trackMeta && trackMeta.duration > 0) {
          setDuration(trackMeta.duration);
        }

        activeDeck
          .play()
          .then(() => {
            setIsPlaying(true);
            onTrackPlayed(nextId);
            void preloadUpcoming(nextId, order);
          })
          .catch((err) => {
            if (err instanceof Error && (err.name === 'NotAllowedError' || err.name === 'AbortError')) {
              setIsPlaying(false);
              return;
            }
            startSimulatedTimer(nextId, 0);
            onTrackPlayed(nextId);
            void preloadUpcoming(nextId, order);
          });
        return;
      }

      void loadAndPlayTrack(nextId, order, true, fade);
    },
    [loadAndPlayTrack, onPreferencesChange, onTrackPlayed, preloadUpcoming, startSimulatedTimer, stopSimulatedTimer],
  );

  const next = useCallback(() => {
    const order = getActiveOrder();
    if (order.length === 0) return;
    const nextId = peekNextTrackId(stateRef.current.currentTrackId, order);
    if (nextId) {
      advanceToTrackFromEvent(nextId, order, 0);
    }
  }, [advanceToTrackFromEvent, getActiveOrder, peekNextTrackId]);
  nextRef.current = next;

  const prev = useCallback(() => {
    const activeDeck = decksRef.current[activeDeckIdxRef.current];
    const currentPos = simulatedModeRef.current
      ? simTimeRef.current
      : activeDeck?.currentTime ?? 0;

    if (currentPos > 3) {
      if (simulatedModeRef.current) {
        simTimeRef.current = 0;
        simLastTickRef.current = performance.now();
        setCurrentTime(0);
      } else if (activeDeck) {
        safeSetCurrentTime(activeDeck, 0);
        setCurrentTime(0);
      }
      return;
    }

    const order = getActiveOrder();
    if (order.length === 0) return;

    const current = stateRef.current.currentTrackId;
    const idx = current ? order.indexOf(current) : 0;
    const prevIdx = (idx - 1 + order.length) % order.length;
    void loadAndPlayTrack(order[prevIdx], order, true, 0);
  }, [getActiveOrder, loadAndPlayTrack]);

  const attachDeckListeners = useCallback(
    (deck: HTMLAudioElement, deckIndex: 0 | 1) => {
      const onTimeUpdate = () => {
        if (activeDeckIdxRef.current !== deckIndex) return;
        const cur = deck.currentTime || 0;
        setCurrentTime(cur);

        const dur = deck.duration;
        const isHidden = typeof document !== 'undefined' && document.hidden;
        if (
          !isHidden &&
          stateRef.current.gaplessPlayback &&
          Number.isFinite(dur) &&
          dur > 1 &&
          !deck.paused
        ) {
          const remaining = dur - cur;
          const fade = stateRef.current.crossfadeSeconds;
          const leadWindow = fade > 0 ? fade : 0.09;
          const activeId = stateRef.current.currentTrackId;

          if (
            remaining <= leadWindow &&
            remaining > 0 &&
            activeId &&
            transitionTriggeredForRef.current !== activeId
          ) {
            const order = getActiveOrder();
            if (order.length > 1) {
              const nextId = peekNextTrackId(activeId, order);
              if (nextId && nextId !== activeId) {
                transitionTriggeredForRef.current = activeId;
                void loadAndPlayTrack(nextId, order, true, fade);
              }
            }
          }
        }
      };

      const onDurationChange = () => {
        if (activeDeckIdxRef.current !== deckIndex) return;
        if (Number.isFinite(deck.duration) && deck.duration > 0) {
          setDuration(deck.duration);
        }
      };

      const onSeeked = () => {
        if (activeDeckIdxRef.current !== deckIndex) return;
        setCurrentTime(deck.currentTime || 0);
      };

      const onPlay = () => {
        if (activeDeckIdxRef.current !== deckIndex) return;
        setIsPlaying(true);
      };

      const onPause = () => {
        if (activeDeckIdxRef.current !== deckIndex) return;
        // Ignore transient pause caused right at natural track end so lock screen stays smooth
        if (deck.ended) return;
        setIsPlaying(false);
      };

      const onEnded = () => {
        if (activeDeckIdxRef.current !== deckIndex) return;
        const activeId = stateRef.current.currentTrackId;
        if (activeId && transitionTriggeredForRef.current === activeId) {
          return;
        }
        next();
      };

      const onError = () => {
        if (activeDeckIdxRef.current !== deckIndex) return;
        const failedTrackId = deckTrackIdsRef.current[deckIndex];
        if (!deck.src) {
          setIsPlaying(false);
          return;
        }

        if (failedTrackId) {
          const shouldAutoPlayAfterRecover =
            userPlaybackRequestedRef.current || stateRef.current.isPlaying;

          void (async () => {
            try {
              const recoveredUrl = await recoverPlayableBlobUrl(failedTrackId);
              if (recoveredUrl && deckTrackIdsRef.current[deckIndex] === failedTrackId) {
                if (deck.src !== recoveredUrl) {
                  deck.src = recoveredUrl;
                }
                if (!shouldAutoPlayAfterRecover) {
                  // Recovered silently during startup preload; wait for user gesture to play
                  setPlaybackError(null);
                  return;
                }
                try {
                  await deck.play();
                  setIsPlaying(true);
                  setPlaybackError(null);
                  return;
                } catch (playErr) {
                  if (playErr instanceof Error && playErr.name === 'NotAllowedError') {
                    setIsPlaying(false);
                    setPlaybackError('Tap play to start audio playback.');
                    return;
                  }
                  if (playErr instanceof Error && playErr.name === 'AbortError') {
                    return;
                  }
                }
              }
            } catch {
              // Fall through to error message
            }

            if (!shouldAutoPlayAfterRecover) {
              simTrackIdsRef.current.add(failedTrackId);
              simulatedModeRef.current = true;
              setPlaybackError(null);
              return;
            }
            startSimulatedTimer(failedTrackId, 0);
            onTrackPlayed(failedTrackId);
          })();
          return;
        }

        if (userPlaybackRequestedRef.current || stateRef.current.isPlaying) {
          const fallbackId = stateRef.current.currentTrackId;
          if (fallbackId) {
            startSimulatedTimer(fallbackId, 0);
            onTrackPlayed(fallbackId);
          } else {
            setIsPlaying(false);
          }
        }
      };

      const onAirPlayAvailability = (ev: Event) => {
        if (activeDeckIdxRef.current !== deckIndex) return;
        const wkEvent = ev as WebKitPlaybackTargetAvailabilityEvent;
        setAirPlayAvailable(wkEvent.availability === 'available');
      };

      const onAirPlayWirelessChanged = () => {
        if (activeDeckIdxRef.current !== deckIndex) return;
        const wkDeck = deck as WebKitAudioElement;
        setIsAirPlayActive(Boolean(wkDeck.webkitCurrentPlaybackTargetIsWireless));
      };

      deck.addEventListener('timeupdate', onTimeUpdate);
      deck.addEventListener('durationchange', onDurationChange);
      deck.addEventListener('loadedmetadata', onDurationChange);
      deck.addEventListener('seeked', onSeeked);
      deck.addEventListener('play', onPlay);
      deck.addEventListener('pause', onPause);
      deck.addEventListener('ended', onEnded);
      deck.addEventListener('error', onError);
      deck.addEventListener('webkitplaybacktargetavailabilitychanged', onAirPlayAvailability);
      deck.addEventListener('webkitcurrentplaybacktargetiswirelesschanged', onAirPlayWirelessChanged);

      return () => {
        deck.removeEventListener('timeupdate', onTimeUpdate);
        deck.removeEventListener('durationchange', onDurationChange);
        deck.removeEventListener('loadedmetadata', onDurationChange);
        deck.removeEventListener('seeked', onSeeked);
        deck.removeEventListener('play', onPlay);
        deck.removeEventListener('pause', onPause);
        deck.removeEventListener('ended', onEnded);
        deck.removeEventListener('error', onError);
        deck.removeEventListener('webkitplaybacktargetavailabilitychanged', onAirPlayAvailability);
        deck.removeEventListener(
          'webkitcurrentplaybacktargetiswirelesschanged',
          onAirPlayWirelessChanged,
        );
      };
    },
    [getActiveOrder, loadAndPlayTrack, next, onTrackPlayed, peekNextTrackId, recoverPlayableBlobUrl, startSimulatedTimer],
  );

  // Initialize dual <audio> decks once
  useEffect(() => {
    const createDeck = () => {
      const a = new Audio() as WebKitAudioElement;
      a.preload = 'auto';
      a.setAttribute('playsinline', '');
      a.setAttribute('webkit-playsinline', '');
      a.setAttribute('x-webkit-airplay', 'allow');
      a.disableRemotePlayback = false;
      return a;
    };

    const deck0 = createDeck();
    const deck1 = createDeck();
    decksRef.current = [deck0, deck1];
    detachListenersRef.current = [
      attachDeckListeners(deck0, 0),
      attachDeckListeners(deck1, 1),
    ];

    const urlCache = blobUrlCacheRef.current;

    return () => {
      clearVolumeFade();
      stopSimulatedTimer();
      detachListenersRef.current[0]?.();
      detachListenersRef.current[1]?.();
      deck0.pause();
      deck1.pause();
      deck0.removeAttribute('src');
      deck1.removeAttribute('src');
      for (const url of urlCache.values()) {
        if (url.startsWith('blob:')) {
          URL.revokeObjectURL(url);
        }
      }
      urlCache.clear();
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        audioCtxRef.current.close().catch(() => {});
      }
    };
  }, [attachDeckListeners, stopSimulatedTimer]);

  // Keep UI & WebAudio synced across background/foreground transitions
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.hidden) {
        // When screen locks or user switches apps, keep AudioContext awake if attached
        if (
          stateRef.current.isPlaying &&
          audioCtxRef.current &&
          audioCtxRef.current.state !== 'running'
        ) {
          void audioCtxRef.current.resume().catch(() => {});
        }
      } else {
        if (simulatedModeRef.current) {
          setIsPlaying(simPlayingRef.current);
          setCurrentTime(simTimeRef.current);
          return;
        }
        const activeDeck = decksRef.current[activeDeckIdxRef.current];
        if (activeDeck) {
          setIsPlaying(!activeDeck.paused);
          setCurrentTime(activeDeck.currentTime || 0);
        }
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, []);

  // Supplement native timeupdate with a 10Hz sync while playing so UI & lyrics timers stay live
  useEffect(() => {
    if (!isPlaying) return;
    const timer = window.setInterval(() => {
      if (simulatedModeRef.current) return;
      const activeDeck = decksRef.current[activeDeckIdxRef.current];
      if (activeDeck && !activeDeck.paused) {
        const cur = activeDeck.currentTime || 0;
        setCurrentTime((prev) => (Math.abs(prev - cur) >= 0.04 ? cur : prev));
      }
    }, 100);
    return () => window.clearInterval(timer);
  }, [isPlaying]);

  // Sync EQ state: attach lazily when non-flat EQ is needed; cleanly detach back to native
  // <audio> decks when bypassed or Flat so background/lock-screen playback never gets suspended.
  useEffect(() => {
    const shouldUseEq = needsWebAudioEq(eqEnabled, eqGains);

    if (shouldUseEq) {
      if (!audioCtxRef.current) {
        ensureEqGraphIfNeeded(currentTrackId);
      }
      filtersRef.current.forEach((filter, idx) => {
        const target = eqEnabled ? (eqGains[idx] ?? 0) : 0;
        if (audioCtxRef.current) {
          filter.gain.setTargetAtTime(target, audioCtxRef.current.currentTime, 0.02);
        } else {
          filter.gain.value = target;
        }
      });
    } else if (audioCtxRef.current) {
      // Tear down WebAudio routing & replace with clean direct <audio> elements
      const prevActiveIdx = activeDeckIdxRef.current;
      const prevActiveDeck = decksRef.current[prevActiveIdx];
      const wasPlaying = prevActiveDeck ? !prevActiveDeck.paused : false;
      const savedTime = prevActiveDeck?.currentTime || 0;
      const savedTrackId = deckTrackIdsRef.current[prevActiveIdx];
      const savedSrc = prevActiveDeck?.src || '';

      detachListenersRef.current[0]?.();
      detachListenersRef.current[1]?.();
      decksRef.current[0]?.pause();
      decksRef.current[1]?.pause();
      decksRef.current[0]?.removeAttribute('src');
      decksRef.current[1]?.removeAttribute('src');

      const oldCtx = audioCtxRef.current;
      audioCtxRef.current = null;
      deckGainsRef.current = [null, null];
      filtersRef.current = [];
      oldCtx.close().catch(() => {});

      const makeFresh = () => {
        const a = new Audio() as WebKitAudioElement;
        a.preload = 'auto';
        a.setAttribute('playsinline', '');
        a.setAttribute('webkit-playsinline', '');
        a.setAttribute('x-webkit-airplay', 'allow');
        a.disableRemotePlayback = false;
        return a;
      };

      const fresh0 = makeFresh();
      const fresh1 = makeFresh();
      decksRef.current = [fresh0, fresh1];
      activeDeckIdxRef.current = 0;
      deckTrackIdsRef.current = [savedTrackId, undefined];
      detachListenersRef.current = [
        attachDeckListeners(fresh0, 0),
        attachDeckListeners(fresh1, 1),
      ];

      if (savedSrc) {
        fresh0.src = savedSrc;
        safeSetCurrentTime(fresh0, savedTime);
        if (wasPlaying) {
          void fresh0.play().catch(() => setIsPlaying(false));
        }
      }
      if (savedTrackId) {
        void preloadUpcoming(savedTrackId);
      }
    }
  }, [attachDeckListeners, currentTrackId, eqEnabled, eqGains, ensureEqGraphIfNeeded, preloadUpcoming, tracks]);

  // Preload initial track without autoplaying on launch
  const initialLoadedRef = useRef(false);
  useEffect(() => {
    if (initialLoadedRef.current) return;
    if (tracks.length === 0) return;

    const targetId =
      initialTrackId && tracks.some((t) => t.id === initialTrackId)
        ? initialTrackId
        : tracks[0].id;

    initialLoadedRef.current = true;
    const order = tracks.map((t) => t.id);
    setQueueIds(order);
    setCurrentTrackId(targetId);

    void (async () => {
      try {
        const deck = decksRef.current[activeDeckIdxRef.current];
        if (!deck) return;
        const url = await resolveTrackBlobUrl(targetId);
        if (!url) return;
        if (!deckTrackIdsRef.current[activeDeckIdxRef.current]) {
          deckTrackIdsRef.current[activeDeckIdxRef.current] = targetId;
          deck.src = url;
        }
        const meta = tracks.find((t) => t.id === targetId);
        if (meta?.duration) setDuration(meta.duration);
        void preloadUpcoming(targetId, order);
      } catch {
        // Ignore startup preload errors
      }
    })();
  }, [tracks, initialTrackId, preloadUpcoming, resolveTrackBlobUrl]);

  // Refresh upcoming buffer when gapless or shuffle changes
  useEffect(() => {
    if (shuffle) {
      upcomingTrackIdRef.current = undefined;
    }
    if (currentTrackId) {
      void preloadUpcoming(currentTrackId);
    }
  }, [gaplessPlayback, shuffle, currentTrackId, preloadUpcoming]);

  const explicitPlay = useCallback(async () => {
    const activeDeck = decksRef.current[activeDeckIdxRef.current];
    if (!activeDeck) return;

    userPlaybackRequestedRef.current = true;
    const activeId = stateRef.current.currentTrackId;
    if (!activeId && stateRef.current.tracks.length > 0) {
      await loadAndPlayTrack(stateRef.current.tracks[0].id, undefined, true, 0);
      return;
    }

    if (activeId && (simulatedModeRef.current || simTrackIdsRef.current.has(activeId))) {
      startSimulatedTimer(activeId, simTimeRef.current);
      onTrackPlayed(activeId);
      void preloadUpcoming(activeId);
      return;
    }

    if (
      activeId &&
      (!activeDeck.src ||
        deckTrackIdsRef.current[activeDeckIdxRef.current] !== activeId ||
        activeDeck.error)
    ) {
      await loadAndPlayTrack(activeId, undefined, true, 0);
      return;
    }

    if (activeDeck.paused) {
      ensureEqGraphIfNeeded();
      if (audioCtxRef.current && audioCtxRef.current.state !== 'running') {
        await audioCtxRef.current.resume().catch(() => {});
      }
      try {
        await activeDeck.play();
        setIsPlaying(true);
        setPlaybackError(null);
        setCurrentTime(activeDeck.currentTime || 0);
        if (activeId) {
          onTrackPlayed(activeId);
          void preloadUpcoming(activeId);
        }
      } catch (err) {
        if (err instanceof Error && err.name === 'NotAllowedError') {
          setIsPlaying(false);
          setPlaybackError('Tap play to start audio playback.');
          return;
        }
        if (err instanceof Error && err.name === 'AbortError') {
          return;
        }
        if (activeId) {
          try {
            const recoveredUrl = await recoverPlayableBlobUrl(activeId);
            if (recoveredUrl) {
              if (activeDeck.src !== recoveredUrl) {
                deckTrackIdsRef.current[activeDeckIdxRef.current] = activeId;
                activeDeck.src = recoveredUrl;
              }
              activeDeck.volume = 1;
              await activeDeck.play();
              setIsPlaying(true);
              setPlaybackError(null);
              onTrackPlayed(activeId);
              void preloadUpcoming(activeId);
              return;
            }
          } catch {
            // Fall through to simulated playback timer
          }
          startSimulatedTimer(activeId, stateRef.current.currentTime);
          onTrackPlayed(activeId);
          void preloadUpcoming(activeId);
          return;
        }
        setIsPlaying(false);
      }
    }
  }, [
    ensureEqGraphIfNeeded,
    loadAndPlayTrack,
    onTrackPlayed,
    preloadUpcoming,
    recoverPlayableBlobUrl,
    startSimulatedTimer,
  ]);

  const explicitPause = useCallback(() => {
    userPlaybackRequestedRef.current = false;
    stopSimulatedTimer();
    const activeDeck = decksRef.current[activeDeckIdxRef.current];
    if (activeDeck && !activeDeck.paused) {
      activeDeck.pause();
    }
    setIsPlaying(false);
  }, [stopSimulatedTimer]);

  const togglePlay = useCallback(async () => {
    const activeDeck = decksRef.current[activeDeckIdxRef.current];
    if (!activeDeck) return;

    if (simulatedModeRef.current) {
      if (simPlayingRef.current) {
        explicitPause();
      } else {
        await explicitPlay();
      }
      return;
    }

    if (activeDeck.paused || !activeDeck.src) {
      await explicitPlay();
    } else {
      explicitPause();
    }
  }, [explicitPause, explicitPlay]);

  const seek = useCallback(
    (seconds: number) => {
      if (!Number.isFinite(seconds)) return;
      if (simulatedModeRef.current) {
        const dur = getSimulatedDuration(stateRef.current.currentTrackId);
        const clamped = Math.max(0, Math.min(seconds, dur));
        simTimeRef.current = clamped;
        simLastTickRef.current = performance.now();
        setCurrentTime(clamped);
        return;
      }

      const activeDeck = decksRef.current[activeDeckIdxRef.current];
      if (!activeDeck) return;
      const maxDur =
        Number.isFinite(activeDeck.duration) && activeDeck.duration > 0
          ? activeDeck.duration
          : stateRef.current.duration;
      const upper = Number.isFinite(maxDur) && maxDur > 0 ? maxDur : seconds;
      const clamped = Math.max(0, Math.min(seconds, upper));
      transitionTriggeredForRef.current = null;
      safeSetCurrentTime(activeDeck, clamped);
      setCurrentTime(clamped);
    },
    [getSimulatedDuration],
  );

  const skipBy = useCallback(
    (deltaSeconds: number) => {
      if (!Number.isFinite(deltaSeconds)) return;
      if (simulatedModeRef.current) {
        seek(simTimeRef.current + deltaSeconds);
        return;
      }
      const activeDeck = decksRef.current[activeDeckIdxRef.current];
      if (!activeDeck) return;
      const baseTime = Number.isFinite(activeDeck.currentTime) ? activeDeck.currentTime : 0;
      seek(baseTime + deltaSeconds);
    },
    [seek],
  );

  const queuePlayNext = useCallback(
    (trackId: string) => {
      const activeId = stateRef.current.currentTrackId;
      if (!activeId) {
        void loadAndPlayTrack(trackId, undefined, true, 0);
        return;
      }

      setQueueIds((prevQueue) => {
        const base =
          prevQueue.length > 0 ? prevQueue : stateRef.current.tracks.map((t) => t.id);
        const filtered = base.filter((id) => id !== trackId);
        const curIdx = filtered.indexOf(activeId);
        if (curIdx >= 0) {
          filtered.splice(curIdx + 1, 0, trackId);
        } else {
          filtered.unshift(trackId);
        }
        return filtered;
      });

      upcomingTrackIdRef.current = trackId;
      void resolveTrackBlobUrl(trackId)
        .then((url) => {
          if (!url || !stateRef.current.gaplessPlayback) return;
          const standbyIdx: 0 | 1 = activeDeckIdxRef.current === 0 ? 1 : 0;
          const standbyDeck = decksRef.current[standbyIdx];
          if (!standbyDeck) return;
          standbyDeck.pause();
          deckTrackIdsRef.current[standbyIdx] = trackId;
          standbyDeck.src = url;
          safeSetCurrentTime(standbyDeck, 0);
        })
        .catch(() => {});
    },
    [loadAndPlayTrack, resolveTrackBlobUrl],
  );

  const removeTrackFromEngine = useCallback(
    (trackId: string, remainingTracks: Track[]) => {
      const cachedUrl = blobUrlCacheRef.current.get(trackId);
      if (cachedUrl) {
        if (cachedUrl.startsWith('blob:')) {
          URL.revokeObjectURL(cachedUrl);
        }
        blobUrlCacheRef.current.delete(trackId);
      }

      if (upcomingTrackIdRef.current === trackId) {
        upcomingTrackIdRef.current = undefined;
      }

      setQueueIds((prevQueue) => prevQueue.filter((id) => id !== trackId));

      const standbyIdx: 0 | 1 = activeDeckIdxRef.current === 0 ? 1 : 0;
      const standbyDeck = decksRef.current[standbyIdx];
      if (standbyDeck && deckTrackIdsRef.current[standbyIdx] === trackId) {
        standbyDeck.pause();
        standbyDeck.removeAttribute('src');
        deckTrackIdsRef.current[standbyIdx] = undefined;
      }

      if (stateRef.current.currentTrackId === trackId) {
        const activeDeck = decksRef.current[activeDeckIdxRef.current];
        const wasPlaying = simulatedModeRef.current
          ? simPlayingRef.current
          : activeDeck
            ? !activeDeck.paused
            : false;
        stopSimulatedTimer();
        simulatedModeRef.current = false;
        simTimeRef.current = 0;
        activeDeck?.pause();
        activeDeck?.removeAttribute('src');
        deckTrackIdsRef.current[activeDeckIdxRef.current] = undefined;

        if (remainingTracks.length === 0) {
          setCurrentTrackId(undefined);
          setIsPlaying(false);
          setCurrentTime(0);
          setDuration(0);
          onPreferencesChange({ lastTrackId: undefined });
        } else if (wasPlaying) {
          void loadAndPlayTrack(
            remainingTracks[0].id,
            remainingTracks.map((t) => t.id),
            true,
            0,
          );
        } else {
          setCurrentTrackId(remainingTracks[0].id);
          setIsPlaying(false);
          setCurrentTime(0);
          setDuration(remainingTracks[0].duration || 0);
          onPreferencesChange({ lastTrackId: remainingTracks[0].id });
        }
      }
    },
    [loadAndPlayTrack, onPreferencesChange, stopSimulatedTimer],
  );

  const toggleShuffle = useCallback(() => {
    setShuffle((prevVal) => {
      const nextVal = !prevVal;
      onPreferencesChange({ shuffle: nextVal });
      return nextVal;
    });
  }, [onPreferencesChange]);

  const updateEqGains = useCallback(
    (gains: EqBandGains) => {
      setEqGains(gains);
      onPreferencesChange({ eqGains: gains });
    },
    [onPreferencesChange],
  );

  const toggleEqEnabled = useCallback(() => {
    setEqEnabled((prevVal) => {
      const nextVal = !prevVal;
      onPreferencesChange({ eqEnabled: nextVal });
      return nextVal;
    });
  }, [onPreferencesChange]);

  // Media Session API for iOS Lock Screen, Dynamic Island & Control Center
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    let cancelled = false;

    const applyMetadata = (resolvedArtworkUrl?: string | null) => {
      if (cancelled || !currentTrack) return;
      try {
        const artwork: MediaImage[] = resolvedArtworkUrl
          ? [
              {
                src: resolvedArtworkUrl,
                sizes: '512x512',
                type: inferImageMimeFromUrl(resolvedArtworkUrl),
              },
            ]
          : [];

        if (typeof MediaMetadata !== 'undefined') {
          navigator.mediaSession.metadata = new MediaMetadata({
            title: currentTrack.title,
            artist: currentTrack.artist,
            album: currentTrack.album,
            artwork,
          });
        }

        navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
      } catch {
        // Ignore MediaSession errors on restricted browsers/webviews
      }
    };

    try {
      if (!currentTrack) {
        navigator.mediaSession.metadata = null;
        navigator.mediaSession.playbackState = 'none';
        return;
      }

      const rawArt = currentTrack.artworkUrl;
      if (!rawArt) {
        applyMetadata(null);
      } else if (rawArt.startsWith('data:')) {
        applyMetadata(rawArt);
      } else if (rawArt.startsWith('blob:')) {
        const cached = artworkDataUrlCacheRef.current.get(rawArt);
        if (cached) {
          applyMetadata(cached);
        } else {
          // Set title/artist immediately, then hydrate canvas PNG data URL for Lock Screen
          applyMetadata(null);
          void convertArtworkUrlToDataUrl(rawArt).then((dataUrl) => {
            if (cancelled) return;
            if (dataUrl) {
              artworkDataUrlCacheRef.current.set(rawArt, dataUrl);
              applyMetadata(dataUrl);
            }
          });
        }
      } else {
        applyMetadata(rawArt);
      }
    } catch {
      // Ignore MediaSession errors on restricted browsers/webviews
    }

    return () => {
      cancelled = true;
    };
  }, [currentTrack, isPlaying]);

  useEffect(() => {
    if (!('mediaSession' in navigator)) return;

    const handlers: Array<[MediaSessionAction, MediaSessionActionHandler]> = [
      ['play', () => void explicitPlay()],
      ['pause', () => explicitPause()],
      ['stop', () => explicitPause()],
      ['previoustrack', () => prev()],
      ['nexttrack', () => next()],
      [
        'seekbackward',
        (details) => skipBy(-(details.seekOffset || stateRef.current.skipIntervalSeconds)),
      ],
      [
        'seekforward',
        (details) => skipBy(details.seekOffset || stateRef.current.skipIntervalSeconds),
      ],
      [
        'seekto',
        (details) => {
          if (typeof details.seekTime === 'number') seek(details.seekTime);
        },
      ],
    ];

    for (const [action, handler] of handlers) {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch {
        // Some browsers do not support every action
      }
    }

    return () => {
      for (const [action] of handlers) {
        try {
          navigator.mediaSession.setActionHandler(action, null);
        } catch {
          // Ignore
        }
      }
    };
  }, [explicitPause, explicitPlay, next, prev, seek, skipBy]);

  useEffect(() => {
    if (!('mediaSession' in navigator) || !('setPositionState' in navigator.mediaSession)) return;
    if (!currentTrack || !Number.isFinite(duration) || duration <= 0) return;

    const safePosition = Math.max(0, Math.min(currentTime, duration));
    try {
      navigator.mediaSession.setPositionState({
        duration,
        playbackRate: isPlaying ? 1 : 0,
        position: safePosition,
      });
    } catch {
      try {
        navigator.mediaSession.setPositionState({
          duration,
          playbackRate: 1,
          position: safePosition,
        });
      } catch {
        // Ignore invalid position state transitions
      }
    }
  }, [currentTrack, currentTime, duration, isPlaying]);

  const getPlaybackSnapshot = useCallback(() => {
    if (simulatedModeRef.current) {
      return {
        time: simTimeRef.current,
        seeking: false,
      };
    }
    const activeDeck = decksRef.current[activeDeckIdxRef.current];
    return {
      time: activeDeck?.currentTime ?? stateRef.current.currentTime,
      seeking: activeDeck?.seeking ?? false,
    };
  }, []);

  const openAirPlayPicker = useCallback((): boolean => {
    const activeDeck = decksRef.current[activeDeckIdxRef.current] as WebKitAudioElement | null;
    const fallbackDeck = decksRef.current.find(
      (d): d is WebKitAudioElement =>
        Boolean(d && typeof (d as WebKitAudioElement).webkitShowPlaybackTargetPicker === 'function'),
    ) as WebKitAudioElement | undefined;
    const targetDeck: WebKitAudioElement | undefined =
      activeDeck && typeof activeDeck.webkitShowPlaybackTargetPicker === 'function'
        ? activeDeck
        : fallbackDeck;

    if (!targetDeck || typeof targetDeck.webkitShowPlaybackTargetPicker !== 'function') {
      return false;
    }

    try {
      targetDeck.webkitShowPlaybackTargetPicker();
      return true;
    } catch {
      return false;
    }
  }, []);

  return {
    currentTrack,
    currentTrackId,
    isPlaying,
    currentTime,
    duration: duration || currentTrack?.duration || 0,
    shuffle,
    eqEnabled,
    eqGains,
    playbackError,
    airPlaySupported,
    airPlayAvailable,
    isAirPlayActive,
    playTrack: loadAndPlayTrack,
    togglePlay,
    next,
    prev,
    seek,
    skipBy,
    queuePlayNext,
    removeTrackFromEngine,
    toggleShuffle,
    updateEqGains,
    toggleEqEnabled,
    openAirPlayPicker,
    getPlaybackSnapshot,
  };
}
