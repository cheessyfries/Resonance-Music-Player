type ScreenOrientationPlugin = {
  lock?: (options: { orientation: string }) => Promise<void>;
  unlock?: () => Promise<void>;
};

function getCapacitorScreenOrientation(): ScreenOrientationPlugin | undefined {
  if (typeof window === 'undefined') return undefined;
  const win = window as unknown as {
    Capacitor?: {
      Plugins?: {
        ScreenOrientation?: ScreenOrientationPlugin;
      };
    };
  };
  return win.Capacitor?.Plugins?.ScreenOrientation;
}

export async function lockPortraitOrientation(): Promise<void> {
  try {
    const capPlugin = getCapacitorScreenOrientation();
    if (capPlugin?.lock) {
      await capPlugin.lock({ orientation: 'portrait' });
      return;
    }

    if (typeof screen !== 'undefined') {
      const webOrientation = (
        screen as Screen & { orientation?: { lock?: (orientation: string) => Promise<void> } }
      ).orientation;
      if (webOrientation?.lock) {
        await webOrientation.lock('portrait');
      }
    }
  } catch {
    // Ignore unsupported orientation locking in web browsers/preview iframes
  }
}

export async function unlockScreenOrientation(): Promise<void> {
  try {
    const capPlugin = getCapacitorScreenOrientation();
    if (capPlugin?.unlock) {
      await capPlugin.unlock();
      return;
    }

    if (typeof screen !== 'undefined') {
      const webOrientation = (
        screen as Screen & { orientation?: { unlock?: () => void } }
      ).orientation;
      if (webOrientation?.unlock) {
        webOrientation.unlock();
      }
    }
  } catch {
    // Ignore unsupported orientation unlocking in web browsers/preview iframes
  }
}
