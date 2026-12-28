import { useCallback, useEffect, useRef, useState } from 'react';
import { loadWidgetSettings, resetWidgetSettings, saveWidgetSettings } from '../services/settingsStorage';
import type { WidgetSettings } from '../types/music';

export function useWidgetSettings() {
  const [settings, setSettings] = useState<WidgetSettings>(() => loadWidgetSettings());
  const settingsRef = useRef(settings);

  useEffect(() => { saveWidgetSettings(settings); }, [settings]);

  const updateSettings = useCallback((patch: Partial<WidgetSettings>) => {
    const nextSettings = { ...settingsRef.current, ...patch };
    settingsRef.current = nextSettings;
    setSettings(nextSettings);
  }, []);

  const resetSettings = useCallback(() => {
    const nextSettings = resetWidgetSettings();
    settingsRef.current = nextSettings;
    setSettings(nextSettings);
  }, []);

  const getSettings = useCallback(() => settingsRef.current, []);

  return { settings, updateSettings, resetSettings, getSettings };
}
