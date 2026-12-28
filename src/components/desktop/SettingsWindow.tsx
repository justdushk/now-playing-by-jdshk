import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  chooseAndStoreNativeCover,
  chooseAndStoreNativeImage,
  deleteCustomCover,
  deleteCustomImage,
} from '../../services/customCoverStorage';
import {
  listenForSettingsSnapshots,
  requestWidgetSettings,
  updateWidgetSettings,
  type SettingsSnapshot,
} from '../../services/tauriSettingsEvents';
import { DEFAULT_WIDGET_SETTINGS, type WidgetSettings } from '../../types/music';
import { t } from '../../i18n';
import { SettingsPanel } from '../prototype/SettingsPanel';

export function SettingsWindow() {
  const [settings, setSettings] = useState<WidgetSettings>(DEFAULT_WIDGET_SETTINGS);
  const [isConnected, setIsConnected] = useState(false);
  const [clickThroughAvailable, setClickThroughAvailable] = useState<boolean | null>(null);
  const [launchAtStartup, setLaunchAtStartup] = useState<boolean | undefined>(undefined);
  const [launchAtStartupError, setLaunchAtStartupError] = useState<string | null>(null);
  const settingsRef = useRef(settings);
  const latestSequenceRef = useRef(-1);
  const latestRevisionRef = useRef(-1);
  const latestAcknowledgedSequenceRef = useRef(-1);
  const acknowledgedSettingsRef = useRef(settings);
  const ackWaitersRef = useRef(new Map<number, {
    patch: Partial<WidgetSettings>;
    resolve: () => void;
    reject: (error: Error) => void;
  }>());
  const [coverBusy, setCoverBusy] = useState(false);
  const [coverError, setCoverError] = useState<string | null>(null);
  const [vinylBusy, setVinylBusy] = useState(false);
  const [vinylError, setVinylError] = useState<string | null>(null);
  const [backgroundBusy, setBackgroundBusy] = useState(false);
  const [backgroundError, setBackgroundError] = useState<string | null>(null);

  useEffect(() => {
    void getCurrentWindow().setTitle(t(settings.language, 'Widget Settings')).catch((error: unknown) => {
      console.error('Failed to update the Settings window title:', error);
    });
  }, [settings.language]);

  useEffect(() => {
    let active = true;
    void invoke<{ emergencyShortcutAvailable: boolean }>('get_click_through_status')
      .then((status) => {
        if (active) setClickThroughAvailable(status.emergencyShortcutAvailable);
      })
      .catch((error: unknown) => {
        console.error('Failed to check the click-through emergency shortcut:', error);
        if (active) setClickThroughAvailable(false);
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    let retryTimer: number | undefined;

    void listenForSettingsSnapshots((snapshot: SettingsSnapshot) => {
      if (
        snapshot.revision < latestRevisionRef.current ||
        snapshot.acknowledgedSequence < latestSequenceRef.current
      ) {
        return;
      }

      if (retryTimer !== undefined) {
        window.clearInterval(retryTimer);
        retryTimer = undefined;
      }
      latestRevisionRef.current = snapshot.revision;
      latestAcknowledgedSequenceRef.current = snapshot.acknowledgedSequence;
      latestSequenceRef.current = Math.max(latestSequenceRef.current, snapshot.acknowledgedSequence);
      acknowledgedSettingsRef.current = snapshot.settings;
      settingsRef.current = snapshot.settings;
      setSettings(snapshot.settings);
      setIsConnected(true);
      for (const [sequence, waiter] of ackWaitersRef.current) {
        if (snapshot.acknowledgedSequence < sequence) continue;
        const confirmed = Object.entries(waiter.patch).every(
          ([key, value]) => snapshot.settings[key as keyof WidgetSettings] === value,
        );
        ackWaitersRef.current.delete(sequence);
        if (confirmed) waiter.resolve();
        else waiter.reject(new Error('The widget did not confirm the cover change.'));
      }
    })
      .then((stopListening) => {
        if (!active) {
          stopListening();
          return;
        }

        unlisten = stopListening;
        const requestSnapshot = () => {
          void requestWidgetSettings(latestSequenceRef.current).catch((error: unknown) => {
            console.error('Failed to request widget settings:', error);
          });
        };
        requestSnapshot();
        retryTimer = window.setInterval(requestSnapshot, 300);
      })
      .catch((error: unknown) => {
        console.error('Failed to listen for widget settings:', error);
      });

    return () => {
      active = false;
      unlisten?.();
      if (retryTimer !== undefined) window.clearInterval(retryTimer);
    };
  }, []);

  useEffect(() => {
    // Re-read on focus: the entry can also be switched off in Task Manager.
    const refresh = () => {
      void invoke<boolean>('get_autostart').then(setLaunchAtStartup).catch((error: unknown) => {
        console.error('Failed to read the launch at startup state:', error);
      });
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);

  const changeLaunchAtStartup = async (enabled: boolean) => {
    setLaunchAtStartupError(null);
    try {
      setLaunchAtStartup(await invoke<boolean>('set_autostart', { enabled }));
    } catch (error) {
      console.error('Failed to change launch at startup:', error);
      setLaunchAtStartupError('Could not change launch at startup.');
    }
  };

  const applyPatch = (patch: Partial<WidgetSettings>) => {
    const nextSettings = { ...settingsRef.current, ...patch };
    settingsRef.current = nextSettings;
    setSettings(nextSettings);
    latestSequenceRef.current += 1;
    void updateWidgetSettings(latestSequenceRef.current, patch).catch((error: unknown) => {
      console.error('Failed to update widget settings:', error);
      setIsConnected(false);
    });
  };

  const applyPatchAndWait = async (patch: Partial<WidgetSettings>) => {
    const nextSettings = { ...settingsRef.current, ...patch };
    settingsRef.current = nextSettings;
    setSettings(nextSettings);
    const sequence = ++latestSequenceRef.current;
    const confirmation = new Promise<void>((resolve, reject) => {
      if (
        acknowledgedSettingsRef.current &&
        sequence <= latestAcknowledgedSequenceRef.current &&
        Object.entries(patch).every(([key, value]) => acknowledgedSettingsRef.current[key as keyof WidgetSettings] === value)
      ) {
        resolve();
      } else {
        ackWaitersRef.current.set(sequence, { patch, resolve, reject });
      }
    });
    let timeout: number | undefined;
    try {
      await updateWidgetSettings(sequence, patch);
      await Promise.race([
        confirmation,
        new Promise<never>((_, reject) => {
          timeout = window.setTimeout(
            () => reject(new Error('Timed out waiting for the widget to apply the cover change.')),
            10_000,
          );
        }),
      ]);
    } catch (error) {
      ackWaitersRef.current.delete(sequence);
      throw error;
    } finally {
      if (timeout !== undefined) window.clearTimeout(timeout);
    }
  };

  const handleChooseCover = async () => {
    setCoverBusy(true);
    setCoverError(null);
    try {
      const cover = await chooseAndStoreNativeCover();
      if (!cover) return;
      const previousId = settingsRef.current.customCoverId;
      await applyPatchAndWait({
        coverMode: 'custom',
        customCoverId: cover.id,
        customCoverMimeType: cover.mimeType,
      });
      if (previousId && previousId !== cover.id) await deleteCustomCover(previousId);
    } catch (error) {
      // Keep the newly staged file if acknowledgement timed out: the widget may
      // already have switched and only the reply could have been lost.
      setCoverError(error instanceof Error ? error.message : 'Could not save the selected image.');
    } finally {
      setCoverBusy(false);
    }
  };

  const handleRemoveCover = async () => {
    const previousId = settingsRef.current.customCoverId;
    if (!previousId) return;
    setCoverBusy(true);
    setCoverError(null);
    try {
      await applyPatchAndWait({ coverMode: 'track', customCoverId: null, customCoverMimeType: null });
      await deleteCustomCover(previousId);
    } catch (error) {
      setCoverError(error instanceof Error ? error.message : 'Could not remove the saved image.');
    } finally {
      setCoverBusy(false);
    }
  };

  const handleChooseVinyl = async () => {
    setVinylBusy(true);
    setVinylError(null);
    try {
      const texture = await chooseAndStoreNativeImage('vinyl');
      if (!texture) return;
      const previousId = settingsRef.current.customVinylId;
      await applyPatchAndWait({
        vinylTextureMode: 'custom',
        customVinylId: texture.id,
        customVinylMimeType: texture.mimeType,
      });
      if (previousId && previousId !== texture.id) await deleteCustomImage(previousId);
    } catch (error) {
      // Keep the staged texture if the acknowledgement was lost; the widget may have switched.
      setVinylError(error instanceof Error ? error.message : 'Could not save the selected texture.');
    } finally {
      setVinylBusy(false);
    }
  };

  const handleRemoveVinyl = async () => {
    const previousId = settingsRef.current.customVinylId;
    if (!previousId) return;
    setVinylBusy(true);
    setVinylError(null);
    try {
      await applyPatchAndWait({
        vinylTextureMode: 'default',
        customVinylId: null,
        customVinylMimeType: null,
      });
      await deleteCustomImage(previousId);
    } catch (error) {
      setVinylError(error instanceof Error ? error.message : 'Could not remove the saved texture.');
    } finally {
      setVinylBusy(false);
    }
  };

  const handleChooseBackground = async () => {
    setBackgroundBusy(true);
    setBackgroundError(null);
    try {
      const background = await chooseAndStoreNativeImage('background');
      if (!background) return;
      const previousId = settingsRef.current.customBackgroundId;
      await applyPatchAndWait({
        backgroundMode: 'image',
        customBackgroundId: background.id,
        customBackgroundMimeType: background.mimeType,
      });
      if (previousId && previousId !== background.id) await deleteCustomImage(previousId);
    } catch (error) {
      // Keep the staged image if acknowledgement was lost; the widget may already have switched.
      setBackgroundError(error instanceof Error ? error.message : 'Could not save the background image.');
    } finally {
      setBackgroundBusy(false);
    }
  };

  const handleRemoveBackground = async () => {
    const previousId = settingsRef.current.customBackgroundId;
    if (!previousId) return;
    setBackgroundBusy(true);
    setBackgroundError(null);
    try {
      await applyPatchAndWait({
        backgroundMode: 'default',
        customBackgroundId: null,
        customBackgroundMimeType: null,
      });
      await deleteCustomImage(previousId);
    } catch (error) {
      setBackgroundError(error instanceof Error ? error.message : 'Could not remove the background image.');
    } finally {
      setBackgroundBusy(false);
    }
  };

  const handleResetSettings = async () => {
    const previousCoverId = settingsRef.current.customCoverId;
    const previousVinylId = settingsRef.current.customVinylId;
    const previousBackgroundId = settingsRef.current.customBackgroundId;
    setCoverBusy(Boolean(previousCoverId));
    setVinylBusy(Boolean(previousVinylId));
    setBackgroundBusy(Boolean(previousBackgroundId));
    setCoverError(null);
    setBackgroundError(null);
    try {
      await applyPatchAndWait(DEFAULT_WIDGET_SETTINGS);
      if (launchAtStartup) await changeLaunchAtStartup(false);
      const deletions = await Promise.allSettled([
        ...(previousCoverId ? [deleteCustomCover(previousCoverId)] : []),
        ...(previousVinylId ? [deleteCustomImage(previousVinylId)] : []),
        ...(previousBackgroundId ? [deleteCustomImage(previousBackgroundId)] : []),
      ]);
      if (deletions.some((result) => result.status === 'rejected')) {
        setCoverError('Settings were reset, but a saved image could not be removed.');
      }
    } catch (error) {
      setCoverError(error instanceof Error ? error.message : 'Could not reset settings.');
    } finally {
      setCoverBusy(false);
      setVinylBusy(false);
      setBackgroundBusy(false);
    }
  };

  return (
    <main className="min-h-screen bg-[#0B0C10] p-6 text-[#ECEEF2]">
      {isConnected && clickThroughAvailable !== null ? (
        <SettingsPanel
          settings={settings}
          onUpdateSettings={applyPatch}
          onResetSettings={() => { void handleResetSettings(); }}
          storageDescription="Preferences save locally on this device."
          onChooseCustomCover={handleChooseCover}
          onRemoveCustomCover={() => { void handleRemoveCover(); }}
          onChooseCustomVinyl={handleChooseVinyl}
          onRemoveCustomVinyl={() => { void handleRemoveVinyl(); }}
          onChooseCustomBackground={handleChooseBackground}
          onRemoveCustomBackground={() => { void handleRemoveBackground(); }}
          isNative
          coverBusy={coverBusy}
          coverError={coverError}
          vinylBusy={vinylBusy}
          vinylError={vinylError}
          backgroundBusy={backgroundBusy}
          backgroundError={backgroundError}
          clickThroughAvailable={clickThroughAvailable}
          launchAtStartup={launchAtStartup}
          onLaunchAtStartupChange={(enabled) => { void changeLaunchAtStartup(enabled); }}
          launchAtStartupError={launchAtStartupError}
        />
      ) : (
        <p role="status" className="text-sm text-[#88909E]">
          {t(settings.language, 'Connecting to the widget…')}
        </p>
      )}
    </main>
  );
}
