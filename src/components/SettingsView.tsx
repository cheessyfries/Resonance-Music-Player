import { Minus, Plus, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import type { Track } from '../types/audio';

interface SettingsViewProps {
  tracks: Track[];
  gaplessPlayback: boolean;
  crossfadeSeconds: number;
  skipIntervalSeconds: number;
  lyricsOffsetMs: number;
  wordSyncEnabled: boolean;
  onToggleGapless: () => void;
  onChangeCrossfade: (seconds: number) => void;
  onChangeSkipInterval: (seconds: number) => void;
  onChangeLyricsOffset: (offsetMs: number) => void;
  onToggleWordSync: () => void;
  onClearLibrary: () => Promise<void>;
}

const SKIP_OPTIONS = [5, 10, 15, 30] as const;
const CROSSFADE_OPTIONS = [0, 3, 6] as const;

export function SettingsView({
  tracks,
  gaplessPlayback,
  crossfadeSeconds,
  skipIntervalSeconds,
  lyricsOffsetMs,
  wordSyncEnabled,
  onToggleGapless,
  onChangeCrossfade,
  onChangeSkipInterval,
  onChangeLyricsOffset,
  onToggleWordSync,
  onClearLibrary,
}: SettingsViewProps) {
  const [confirmClear, setConfirmClear] = useState(false);
  const [isClearing, setIsClearing] = useState(false);

  const totalBytes = tracks.reduce((acc, t) => acc + (t.fileSize || 0), 0);
  const totalMb = (totalBytes / (1024 * 1024)).toFixed(1);

  return (
    <div className="w-full max-w-3xl mx-auto px-4 sm:px-8 pb-safe-page">
      <header className="pt-[max(1.5rem,calc(env(safe-area-inset-top,0px)+0.5rem))] pb-4 border-b border-white/[0.12]">
        <h1 className="text-2xl font-semibold tracking-tight text-white">Settings</h1>
      </header>

      {/* Playback Section */}
      <section aria-labelledby="settings-playback" className="pt-6 pb-2">
        <h2
          id="settings-playback"
          className="text-xs font-mono uppercase tracking-wider text-white/45 pb-3 border-b border-white/[0.10]"
        >
          Playback
        </h2>

        {/* Gapless Playback */}
        <div className="flex items-center justify-between gap-4 py-4 border-b border-white/[0.10]">
          <div className="min-w-0">
            <div className="text-[15px] font-medium text-white">Gapless Playback</div>
            <p className="text-xs text-white/45 mt-0.5">
              Pre-buffer the next song so tracks transition without silence.
            </p>
          </div>
          <ToggleSwitch
            checked={gaplessPlayback}
            label="Toggle gapless playback"
            onToggle={onToggleGapless}
          />
        </div>

        {/* Crossfade */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-4 border-b border-white/[0.10]">
          <div className="min-w-0">
            <div className="text-[15px] font-medium text-white">Crossfade</div>
            <p className="text-xs text-white/45 mt-0.5">
              Smoothly blend the end of one song into the next when gapless is enabled.
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {CROSSFADE_OPTIONS.map((sec) => {
              const active = crossfadeSeconds === sec;
              return (
                <button
                  key={sec}
                  type="button"
                  disabled={!gaplessPlayback}
                  onClick={() => onChangeCrossfade(sec)}
                  className={`min-h-[40px] px-3.5 rounded-full text-xs font-mono border transition-colors disabled:opacity-35 ${
                    active
                      ? 'border-white bg-white text-black font-medium'
                      : 'border-white/20 text-white/65 hover:text-white hover:border-white/50'
                  }`}
                >
                  {sec === 0 ? 'Off' : `${sec}s`}
                </button>
              );
            })}
          </div>
        </div>

        {/* Skip Interval */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-4 border-b border-white/[0.10]">
          <div className="min-w-0">
            <div className="text-[15px] font-medium text-white">Skip Interval</div>
            <p className="text-xs text-white/45 mt-0.5">
              Jump duration for Now Playing and lock screen skip controls.
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {SKIP_OPTIONS.map((sec) => {
              const active = skipIntervalSeconds === sec;
              return (
                <button
                  key={sec}
                  type="button"
                  onClick={() => onChangeSkipInterval(sec)}
                  className={`min-h-[40px] px-3.5 rounded-full text-xs font-mono border transition-colors ${
                    active
                      ? 'border-white bg-white text-black font-medium'
                      : 'border-white/20 text-white/65 hover:text-white hover:border-white/50'
                  }`}
                >
                  {sec}s
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Lyrics Section */}
      <section aria-labelledby="settings-lyrics" className="pt-6 pb-2">
        <h2
          id="settings-lyrics"
          className="text-xs font-mono uppercase tracking-wider text-white/45 pb-3 border-b border-white/[0.10]"
        >
          Lyrics
        </h2>

        {/* Word-by-Word TTML Sweep */}
        <div className="flex items-center justify-between gap-4 py-4 border-b border-white/[0.10]">
          <div className="min-w-0">
            <div className="text-[15px] font-medium text-white">Word-by-Word Highlight</div>
            <p className="text-xs text-white/45 mt-0.5">
              Sweep highlights across individual syllables and words in TTML files.
            </p>
          </div>
          <ToggleSwitch
            checked={wordSyncEnabled}
            label="Toggle word-by-word highlight"
            onToggle={onToggleWordSync}
          />
        </div>

        {/* Sync Offset */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-4 border-b border-white/[0.10]">
          <div className="min-w-0">
            <div className="text-[15px] font-medium text-white">Lyrics Timing Offset</div>
            <p className="text-xs text-white/45 mt-0.5">
              Shift synced LRC or TTML highlights earlier or later if a file drifts.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {lyricsOffsetMs !== 0 && (
              <button
                type="button"
                onClick={() => onChangeLyricsOffset(0)}
                aria-label="Reset timing offset"
                className="min-w-[40px] min-h-[40px] rounded-full border border-white/20 flex items-center justify-center text-white/60 hover:text-white hover:border-white/50 transition-colors"
              >
                <RotateCcw size={13} />
              </button>
            )}
            <button
              type="button"
              onClick={() => onChangeLyricsOffset(Math.max(-10000, lyricsOffsetMs - 100))}
              aria-label="Delay lyrics by 0.1s"
              className="min-w-[40px] min-h-[40px] rounded-full border border-white/20 flex items-center justify-center text-white/80 hover:text-white hover:border-white/60 transition-colors"
            >
              <Minus size={14} />
            </button>
            <span className="w-20 text-center font-mono tabular-nums text-xs text-white">
              {lyricsOffsetMs === 0
                ? '0.0s'
                : `${lyricsOffsetMs > 0 ? '+' : ''}${(lyricsOffsetMs / 1000).toFixed(1)}s`}
            </span>
            <button
              type="button"
              onClick={() => onChangeLyricsOffset(Math.min(10000, lyricsOffsetMs + 100))}
              aria-label="Advance lyrics by 0.1s"
              className="min-w-[40px] min-h-[40px] rounded-full border border-white/20 flex items-center justify-center text-white/80 hover:text-white hover:border-white/60 transition-colors"
            >
              <Plus size={14} />
            </button>
          </div>
        </div>
      </section>

      {/* Device Storage */}
      <section aria-labelledby="settings-storage" className="pt-6">
        <h2
          id="settings-storage"
          className="text-xs font-mono uppercase tracking-wider text-white/45 pb-3 border-b border-white/[0.10]"
        >
          On Device
        </h2>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 py-4 border-b border-white/[0.10]">
          <div>
            <div className="text-[15px] font-medium text-white">Offline Audio Library</div>
            <p className="text-xs font-mono tabular-nums text-white/50 mt-0.5">
              {tracks.length} {tracks.length === 1 ? 'song' : 'songs'} · {totalMb} MB stored locally
            </p>
          </div>

          {tracks.length > 0 && (
            <div className="flex items-center gap-2 shrink-0">
              {confirmClear ? (
                <>
                  <button
                    type="button"
                    onClick={() => setConfirmClear(false)}
                    disabled={isClearing}
                    className="min-h-[44px] px-4 rounded-full border border-white/20 text-xs text-white/70 hover:text-white transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={isClearing}
                    onClick={async () => {
                      setIsClearing(true);
                      await onClearLibrary();
                      setIsClearing(false);
                      setConfirmClear(false);
                    }}
                    className="min-h-[44px] px-4 rounded-full bg-white text-black text-xs font-medium hover:bg-white/90 transition-colors"
                  >
                    {isClearing ? 'Clearing…' : 'Confirm Clear'}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClear(true)}
                  className="min-h-[44px] px-4 rounded-full border border-white/25 text-xs font-medium text-white/80 hover:text-white hover:border-white/60 transition-colors"
                >
                  Clear All Music
                </button>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

interface ToggleSwitchProps {
  checked: boolean;
  label: string;
  onToggle: () => void;
}

function ToggleSwitch({ checked, label, onToggle }: ToggleSwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={onToggle}
      className={`relative w-12 h-7 rounded-full border transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/70 ${
        checked ? 'bg-white border-white' : 'bg-black border-white/30'
      }`}
    >
      <span
        className={`block w-5 h-5 rounded-full transition-transform duration-200 ${
          checked ? 'translate-x-6 bg-black' : 'translate-x-1 bg-white/75'
        }`}
      />
    </button>
  );
}
