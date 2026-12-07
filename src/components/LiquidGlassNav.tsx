import { Disc3, Heart, Library, Settings } from 'lucide-react';
import { motion } from 'motion/react';
import type { TabId } from '../types/audio';

interface LiquidGlassNavProps {
  activeTab: TabId;
  onSelectTab: (tab: TabId) => void;
}

const TABS: Array<{ id: TabId; label: string; icon: typeof Library }> = [
  { id: 'library', label: 'Library', icon: Library },
  { id: 'favorites', label: 'Favorites', icon: Heart },
  { id: 'playing', label: 'Playing', icon: Disc3 },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export function LiquidGlassNav({ activeTab, onSelectTab }: LiquidGlassNavProps) {
  return (
    <div className="fixed bottom-4 left-0 right-0 z-40 flex justify-center px-4 pointer-events-none pb-[env(safe-area-inset-bottom,0px)]">
      <nav
        aria-label="Primary navigation"
        className="pointer-events-auto liquid-glass rounded-full p-1.5 grid grid-cols-4 items-center w-full max-w-[392px]"
      >
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onSelectTab(tab.id)}
              aria-current={isActive ? 'page' : undefined}
              className="relative min-h-[44px] px-2 py-1 rounded-full flex flex-col items-center justify-center gap-0.5 transition-all duration-150 active:scale-95 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/70"
            >
              {isActive && (
                <motion.span
                  layoutId="liquid-glass-active-pill"
                  transition={{
                    type: 'spring',
                    stiffness: 420,
                    damping: 32,
                    mass: 0.78,
                  }}
                  className="absolute inset-0 rounded-full liquid-glass-lens"
                  aria-hidden="true"
                />
              )}
              <Icon
                size={18}
                strokeWidth={isActive ? 2.1 : 1.5}
                className={`relative z-10 transition-colors duration-150 ${
                  isActive ? 'text-white' : 'text-white/55'
                }`}
              />
              <span
                className={`relative z-10 text-[10px] tracking-[0.01em] whitespace-nowrap transition-colors duration-150 ${
                  isActive ? 'font-semibold text-white' : 'font-medium text-white/55'
                }`}
              >
                {tab.label}
              </span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
