import { useCallback, useEffect, useRef } from 'react';
import {
  listenForSettingsRequests,
  listenForSettingsUpdates,
  sendSettingsSnapshot,
  type SettingsUpdate,
} from '../services/tauriSettingsEvents';
import type { WidgetSettings } from '../types/music';

interface UseWidgetSettingsSyncOptions {
  updateSettings: (patch: Partial<WidgetSettings>) => void;
  getSettings: () => WidgetSettings;
}

export function useWidgetSettingsSync({
  updateSettings,
  getSettings,
}: UseWidgetSettingsSyncOptions) {
  const revisionRef = useRef(0);
  const acknowledgedSequenceRef = useRef(-1);
  const pendingUpdatesRef = useRef(new Map<number, SettingsUpdate>());
  const publishSnapshotRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    let active = true;
    let unlistenRequests: (() => void) | undefined;
    let unlistenUpdates: (() => void) | undefined;

    const publishSnapshot = () => {
      void sendSettingsSnapshot({
        revision: revisionRef.current,
        acknowledgedSequence: acknowledgedSequenceRef.current,
        settings: getSettings(),
      }).catch((error: unknown) => {
        console.error('Failed to send widget settings snapshot:', error);
      });
    };
    publishSnapshotRef.current = publishSnapshot;

    void (async () => {
      const updates = await listenForSettingsUpdates((incoming) => {
        if (incoming.clientSequence <= acknowledgedSequenceRef.current) {
          publishSnapshot();
          return;
        }

        pendingUpdatesRef.current.set(incoming.clientSequence, incoming);
        let changed = false;
        while (true) {
          const nextSequence = acknowledgedSequenceRef.current + 1;
          const nextUpdate = pendingUpdatesRef.current.get(nextSequence);
          if (!nextUpdate) break;
          pendingUpdatesRef.current.delete(nextSequence);
          updateSettings(nextUpdate.patch);
          acknowledgedSequenceRef.current = nextSequence;
          revisionRef.current += 1;
          changed = true;
        }

        if (changed || pendingUpdatesRef.current.size === 0) {
          publishSnapshot();
        }
      });
      if (!active) {
        updates();
        return;
      }
      unlistenUpdates = updates;

      const requests = await listenForSettingsRequests(publishSnapshot);

      if (!active) {
        requests();
        return;
      }
      unlistenRequests = requests;
    })().catch((error: unknown) => {
      console.error('Failed to listen for settings events:', error);
      if (!active) return;
    });

    return () => {
      active = false;
      unlistenRequests?.();
      unlistenUpdates?.();
    };
  }, [getSettings, updateSettings]);

  return useCallback(() => {
    revisionRef.current += 1;
    publishSnapshotRef.current();
  }, []);
}
