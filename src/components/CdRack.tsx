import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AlbumGroup } from '../types/audio';
import { Artwork } from './Artwork';

interface CdRackProps {
  albums: AlbumGroup[];
  initialAlbumKey?: string | null;
  onFocusAlbumKey?: (key: string) => void;
  onSelectAlbum: (key: string) => void;
}

export function CdRack({
  albums,
  initialAlbumKey,
  onFocusAlbumKey,
  onSelectAlbum,
}: CdRackProps) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const slotRefs = useRef<Array<HTMLDivElement | null>>([]);
  const cardRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const rafRef = useRef<number | null>(null);
  const dragStateRef = useRef<{
    active: boolean;
    startX: number;
    startScrollLeft: number;
    moved: boolean;
  }>({
    active: false,
    startX: 0,
    startScrollLeft: 0,
    moved: false,
  });

  const [focusedIndex, setFocusedIndex] = useState(() => {
    if (initialAlbumKey) {
      const idx = albums.findIndex((a) => a.key === initialAlbumKey);
      if (idx >= 0) return idx;
    }
    return 0;
  });
  const focusedIndexRef = useRef(focusedIndex);
  focusedIndexRef.current = focusedIndex;

  const [isMouseDragging, setIsMouseDragging] = useState(false);

  const getStepPx = useCallback((): number => {
    if (albums.length > 1) {
      const s0 = slotRefs.current[0];
      const s1 = slotRefs.current[1];
      if (s0 && s1) {
        const diff = s1.offsetLeft - s0.offsetLeft;
        if (diff > 0) return diff;
      }
    }
    if (typeof window !== 'undefined' && window.innerWidth >= 640) {
      return 144;
    }
    return 120;
  }, [albums.length]);

  const applyRackTransforms = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller || albums.length === 0) return;

    const step = getStepPx();
    const floatIdx = step > 0 ? scroller.scrollLeft / step : 0;
    const snapped = Math.max(0, Math.min(albums.length - 1, Math.round(floatIdx)));

    if (snapped !== focusedIndexRef.current) {
      focusedIndexRef.current = snapped;
      setFocusedIndex(snapped);
      const focusedAlbum = albums[snapped];
      if (focusedAlbum) {
        onFocusAlbumKey?.(focusedAlbum.key);
      }
    }

    const normFactor = 56 / Math.atan(5.2);

    for (let i = 0; i < albums.length; i++) {
      const slotEl = slotRefs.current[i];
      const cardEl = cardRefs.current[i];
      if (!slotEl || !cardEl) continue;

      const d = i - floatIdx;
      const absD = Math.abs(d);
      const clampedAbs = Math.min(3.5, absD);

      const angle = Math.sign(-d) * Math.min(56, Math.atan(absD * 1.65) * normFactor);
      const scale = Math.max(0.7, 1 - Math.min(0.3, clampedAbs * 0.13));
      const tz = -Math.min(130, clampedAbs * 44);
      const tx = Math.sign(d) * Math.min(28, clampedAbs * 10);
      const opacity = absD > 3.8 ? 0.1 : Math.max(0.24, 1 - clampedAbs * 0.24);
      const zIndex = Math.round(100 - absD * 10);

      slotEl.style.zIndex = String(zIndex);
      cardEl.style.transform = `perspective(900px) translate3d(${tx.toFixed(1)}px, 0px, ${tz.toFixed(1)}px) rotateY(${angle.toFixed(2)}deg) scale(${scale.toFixed(3)})`;
      cardEl.style.opacity = opacity.toFixed(3);
    }
  }, [albums, getStepPx, onFocusAlbumKey]);

  const scheduleTransformUpdate = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      applyRackTransforms();
    });
  }, [applyRackTransforms]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

  const initialAlbumKeyRef = useRef(initialAlbumKey);
  initialAlbumKeyRef.current = initialAlbumKey;
  const didInitialPositionRef = useRef(false);

  // Position scroll on initial mount and keep transforms synced when album list changes
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || albums.length === 0) return;

    if (!didInitialPositionRef.current) {
      didInitialPositionRef.current = true;
      let targetIdx = 0;
      if (initialAlbumKeyRef.current) {
        const matched = albums.findIndex((a) => a.key === initialAlbumKeyRef.current);
        if (matched >= 0) targetIdx = matched;
      }
      const step = getStepPx();
      scroller.scrollLeft = targetIdx * step;
      focusedIndexRef.current = targetIdx;
      setFocusedIndex(targetIdx);
    } else if (focusedIndexRef.current >= albums.length) {
      const clampedIdx = albums.length - 1;
      const step = getStepPx();
      scroller.scrollLeft = clampedIdx * step;
      focusedIndexRef.current = clampedIdx;
      setFocusedIndex(clampedIdx);
    }

    applyRackTransforms();
  }, [albums, applyRackTransforms, getStepPx]);

  useEffect(() => {
    const onResize = () => scheduleTransformUpdate();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [scheduleTransformUpdate]);

  const scrollToIndex = useCallback(
    (index: number) => {
      const scroller = scrollerRef.current;
      if (!scroller || albums.length === 0) return;
      const clamped = Math.max(0, Math.min(albums.length - 1, index));
      const step = getStepPx();
      scroller.scrollTo({ left: clamped * step, behavior: 'smooth' });
    },
    [albums.length, getStepPx],
  );

  const focusedAlbum = albums[Math.min(focusedIndex, Math.max(0, albums.length - 1))];

  if (albums.length === 0 || !focusedAlbum) return null;

  return (
    <div className="select-none">
      {/* 3D CD Rack Stage */}
      <div className="relative -mx-4 sm:mx-0">
        <div
          ref={scrollerRef}
          onScroll={scheduleTransformUpdate}
          onPointerDown={(e) => {
            if (e.pointerType !== 'mouse') return;
            const scroller = scrollerRef.current;
            if (!scroller) return;
            dragStateRef.current = {
              active: true,
              startX: e.clientX,
              startScrollLeft: scroller.scrollLeft,
              moved: false,
            };
            setIsMouseDragging(true);
          }}
          onPointerMove={(e) => {
            if (!dragStateRef.current.active) return;
            const scroller = scrollerRef.current;
            if (!scroller) return;
            const dx = e.clientX - dragStateRef.current.startX;
            if (Math.abs(dx) > 5) {
              dragStateRef.current.moved = true;
            }
            scroller.scrollLeft = dragStateRef.current.startScrollLeft - dx;
          }}
          onPointerUp={() => {
            if (!dragStateRef.current.active) return;
            dragStateRef.current.active = false;
            setIsMouseDragging(false);
            const scroller = scrollerRef.current;
            if (scroller && dragStateRef.current.moved) {
              const step = getStepPx();
              const nearest = Math.round(scroller.scrollLeft / step);
              scrollToIndex(nearest);
            }
          }}
          onPointerCancel={() => {
            dragStateRef.current.active = false;
            setIsMouseDragging(false);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight') {
              e.preventDefault();
              scrollToIndex(focusedIndex + 1);
            } else if (e.key === 'ArrowLeft') {
              e.preventDefault();
              scrollToIndex(focusedIndex - 1);
            }
          }}
          tabIndex={0}
          role="region"
          aria-label="Albums CD rack"
          className={`flex items-center overflow-x-auto no-scrollbar py-5 px-[calc(50%-60px)] sm:px-[calc(50%-72px)] focus-visible:outline-none ${
            isMouseDragging ? 'cursor-grabbing' : 'snap-x snap-mandatory cursor-grab'
          }`}
          style={{ WebkitOverflowScrolling: 'touch' }}
        >
          {albums.map((album, idx) => {
            const isCenter = idx === focusedIndex;
            return (
              <div
                key={album.key}
                ref={(el) => {
                  slotRefs.current[idx] = el;
                }}
                className="w-[120px] sm:w-[144px] h-[184px] sm:h-[216px] shrink-0 snap-center relative flex items-center justify-center overflow-visible"
              >
                <button
                  ref={(el) => {
                    cardRefs.current[idx] = el;
                  }}
                  type="button"
                  onClick={() => {
                    if (dragStateRef.current.moved) {
                      dragStateRef.current.moved = false;
                      return;
                    }
                    if (isCenter) {
                      onSelectAlbum(album.key);
                    } else {
                      scrollToIndex(idx);
                    }
                  }}
                  aria-label={`${album.name} by ${album.artist}`}
                  aria-current={isCenter ? 'true' : undefined}
                  className={`relative w-[176px] h-[176px] sm:w-[208px] sm:h-[208px] shrink-0 rounded-2xl overflow-hidden border transition-colors duration-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/70 will-change-transform ${
                    isCenter ? 'border-white/45' : 'border-white/[0.14] hover:border-white/30'
                  }`}
                >
                  <Artwork
                    src={album.artworkUrl}
                    alt={album.name}
                    sizeClass="w-full h-full"
                    roundedClass="rounded-2xl"
                    iconSize={34}
                    className="border-0"
                  />
                  {/* Subtle CD Jewel-Case Left Spine Groove */}
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 left-0 w-[6px] bg-white/[0.04] border-r border-white/[0.16]"
                  />
                </button>
              </div>
            );
          })}
        </div>

        {/* Hairline Shelf Divider */}
        <div
          aria-hidden="true"
          className="h-[1px] mx-6 sm:mx-12 bg-gradient-to-r from-transparent via-white/25 to-transparent"
        />
      </div>

      {/* Focused Album Readout & Rack Controls */}
      <div className="mt-4 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => scrollToIndex(focusedIndex - 1)}
          disabled={focusedIndex <= 0}
          aria-label="Previous album"
          className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center text-white/60 hover:text-white disabled:opacity-20 transition-colors shrink-0"
        >
          <ChevronLeft size={20} strokeWidth={1.6} />
        </button>

        <button
          type="button"
          onClick={() => onSelectAlbum(focusedAlbum.key)}
          className="min-w-0 flex-1 text-center px-2 py-1 rounded-2xl hover:bg-white/[0.04] transition-colors"
        >
          <div className="text-[15px] font-semibold tracking-tight text-white truncate">
            {focusedAlbum.name}
          </div>
          <div className="text-xs text-white/55 truncate mt-0.5">
            {focusedAlbum.artist}
          </div>
          <div className="text-[10px] font-mono tabular-nums text-white/35 mt-1">
            {focusedIndex + 1} / {albums.length} · {focusedAlbum.tracks.length}{' '}
            {focusedAlbum.tracks.length === 1 ? 'track' : 'tracks'}
          </div>
        </button>

        <button
          type="button"
          onClick={() => scrollToIndex(focusedIndex + 1)}
          disabled={focusedIndex >= albums.length - 1}
          aria-label="Next album"
          className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center text-white/60 hover:text-white disabled:opacity-20 transition-colors shrink-0"
        >
          <ChevronRight size={20} strokeWidth={1.6} />
        </button>
      </div>
    </div>
  );
}
