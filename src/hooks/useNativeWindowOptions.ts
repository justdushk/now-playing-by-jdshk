import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { WidgetSettings } from '../types/music';

interface UseNativeWindowOptionsArgs {
  settings: WidgetSettings;
  isWidgetVisible: boolean;
  updateSettings: (patch: Partial<WidgetSettings>) => void;
  publishCurrentSettings: () => void;
}

interface AppliedWindowOptions {
  clickThroughActive: boolean;
  emergencyShortcutAvailable: boolean;
}

export function useNativeWindowOptions({
  settings,
  isWidgetVisible,
  updateSettings,
  publishCurrentSettings,
}: UseNativeWindowOptionsArgs) {
  const settingsRef = useRef(settings);
  const applyQueueRef = useRef<Promise<void>>(Promise.resolve());
  const previousClickThroughRef = useRef<boolean | null>(null);
  const [clickThroughNotice, setClickThroughNotice] = useState<'enabled' | 'unavailable' | null>(null);
  const [clickThroughActive, setClickThroughActive] = useState(false);
  settingsRef.current = settings;

  useEffect(() => {
    let active = true;
    applyQueueRef.current = applyQueueRef.current.catch(() => undefined).then(async () => {
      if (!active) return;
      const requestedSettings = {
        alwaysOnTop: settingsRef.current.alwaysOnTop,
        clickThrough: settingsRef.current.clickThrough,
        // A dismissed notification must not block the windows underneath it.
        passThrough: !isWidgetVisible,
      };
      try {
        const result = await invoke<AppliedWindowOptions>('apply_widget_window_options', requestedSettings);
        if (!active) return;
        setClickThroughActive(result.clickThroughActive);
        const wasClickThroughActive = previousClickThroughRef.current;
        previousClickThroughRef.current = result.clickThroughActive;
        if (!result.emergencyShortcutAvailable) setClickThroughNotice('unavailable');
        if (requestedSettings.clickThrough && !result.clickThroughActive) {
          updateSettings({ clickThrough: false });
          publishCurrentSettings();
        } else if (result.clickThroughActive && wasClickThroughActive !== true) {
          setClickThroughNotice('enabled');
        }
      } catch (error) {
        if (!active) return;
        console.error('Failed to apply native widget window options:', error);
        setClickThroughActive(false);
        if (settingsRef.current.clickThrough) {
          updateSettings({ clickThrough: false });
          publishCurrentSettings();
        }
      }
    });

    return () => {
      active = false;
    };
  }, [settings.alwaysOnTop, settings.clickThrough, isWidgetVisible, updateSettings, publishCurrentSettings]);

  useEffect(() => {
    if (!clickThroughNotice) return;
    let active = true;
    let timer: number | undefined;
    const poll = window.setInterval(() => {
      if (timer !== undefined) return;
      void getCurrentWindow().isVisible().then((visible) => {
        if (!active || !visible || timer !== undefined) return;
        timer = window.setTimeout(() => setClickThroughNotice(null), 7000);
        window.clearInterval(poll);
      }).catch((error: unknown) => {
        console.error('Failed to check widget visibility for the Click-through notice:', error);
      });
    }, 250);
    return () => {
      active = false;
      window.clearInterval(poll);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [clickThroughNotice]);

  return { clickThroughNotice, clickThroughActive };
}
