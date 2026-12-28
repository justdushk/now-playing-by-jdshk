import { useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { openSettingsWindow } from '../services/openSettingsWindow';
import type { WidgetSettings } from '../types/music';
import { trayLabels } from '../i18n';

const TRAY_ACTION_EVENT = 'tray:action';

interface UseNativeTrayOptions {
  settings: WidgetSettings;
  updateSettings: (patch: Partial<WidgetSettings>) => void;
  publishCurrentSettings: () => void;
}

interface TraySettingsSnapshot {
  mode: WidgetSettings['mode'];
  coverMode: WidgetSettings['coverMode'];
  customCoverId: string | null;
  vinylTextureMode: WidgetSettings['vinylTextureMode'];
  customVinylId: string | null;
  widgetSize: WidgetSettings['widgetSize'];
  widgetScale: number;
  vinylProtrusion: number;
  vinylPosition: WidgetSettings['vinylPosition'];
  vinylColor: WidgetSettings['vinylColor'];
  backgroundMode: WidgetSettings['backgroundMode'];
  customBackgroundId: string | null;
  backgroundGradientDirection: WidgetSettings['backgroundGradientDirection'];
  showInlineControls: boolean;
  alwaysOnTop: boolean;
  clickThrough: boolean;
  labels: Record<string, string>;
}

export function useNativeTray({
  settings,
  updateSettings,
  publishCurrentSettings,
}: UseNativeTrayOptions) {
  const settingsRef = useRef(settings);
  const trayInitializedRef = useRef(false);
  settingsRef.current = settings;

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;

    void (async () => {
      const stopListening = await listen<string>(TRAY_ACTION_EVENT, ({ payload }) => {
        if (payload === 'settings') {
          void openSettingsWindow().catch((error: unknown) => {
            console.error('Failed to open Settings from the system tray:', error);
          });
          return;
        }

        const patch = getTraySettingsPatch(payload, settingsRef.current);
        if (!patch) return;
        updateSettings(patch);
        publishCurrentSettings();
      });

      if (!active) {
        stopListening();
        return;
      }

      unlisten = stopListening;
      await invoke('initialize_tray', { settings: toTraySettingsSnapshot(settingsRef.current) });
      if (active) trayInitializedRef.current = true;
    })().catch((error: unknown) => {
      console.error('Failed to initialize the native system tray:', error);
    });

    return () => {
      active = false;
      unlisten?.();
    };
  }, [publishCurrentSettings, updateSettings]);

  useEffect(() => {
    if (!trayInitializedRef.current) return;
    void invoke('sync_tray_menu', { settings: toTraySettingsSnapshot(settings) }).catch((error: unknown) => {
      console.error('Failed to synchronize the system tray menu:', error);
    });
  }, [
    settings.mode,
    settings.coverMode,
    settings.customCoverId,
    settings.vinylTextureMode,
    settings.customVinylId,
    settings.widgetSize,
    settings.widgetScale,
    settings.vinylProtrusion,
    settings.vinylPosition,
    settings.vinylColor,
    settings.backgroundMode,
    settings.customBackgroundId,
    settings.backgroundGradientDirection,
    settings.showInlineControls,
    settings.alwaysOnTop,
    settings.clickThrough,
    settings.language,
  ]);
}

function toTraySettingsSnapshot(settings: WidgetSettings): TraySettingsSnapshot {
  return {
    mode: settings.mode,
    coverMode: settings.coverMode,
    customCoverId: settings.customCoverId,
    vinylTextureMode: settings.vinylTextureMode,
    customVinylId: settings.customVinylId,
    widgetSize: settings.widgetSize,
    widgetScale: settings.widgetScale,
    vinylProtrusion: settings.vinylProtrusion,
    vinylPosition: settings.vinylPosition,
    vinylColor: settings.vinylColor,
    backgroundMode: settings.backgroundMode,
    customBackgroundId: settings.customBackgroundId,
    backgroundGradientDirection: settings.backgroundGradientDirection,
    showInlineControls: settings.showInlineControls,
    alwaysOnTop: settings.alwaysOnTop,
    clickThrough: settings.clickThrough,
    labels: trayLabels(settings.language),
  };
}

function getTraySettingsPatch(
  action: string,
  settings: WidgetSettings,
): Partial<WidgetSettings> | null {
  switch (action) {
    case 'mode-persistent': return { mode: 'persistent' };
    case 'mode-notification': return { mode: 'notification' };
    case 'cover-track': return { coverMode: 'track' };
    case 'cover-custom':
      return settings.customCoverId ? { coverMode: 'custom' } : null;
    case 'vinyl-texture-default': return { vinylTextureMode: 'default' };
    case 'vinyl-texture-custom':
      return settings.customVinylId ? { vinylTextureMode: 'custom' } : null;
    case 'size-compact': return { widgetSize: 'compact' };
    case 'size-standard': return { widgetSize: 'standard' };
    case 'size-large': return { widgetSize: 'large' };
    case 'scale-decrease': return { widgetScale: Math.max(0.75, Math.round((settings.widgetScale - 0.05) * 100) / 100) };
    case 'scale-increase': return { widgetScale: Math.min(1.25, Math.round((settings.widgetScale + 0.05) * 100) / 100) };
    case 'protrusion-decrease': return { vinylProtrusion: Math.max(0.25, Math.round((settings.vinylProtrusion - 0.05) * 100) / 100) };
    case 'protrusion-increase': return { vinylProtrusion: Math.min(0.8, Math.round((settings.vinylProtrusion + 0.05) * 100) / 100) };
    case 'vinyl-left': return { vinylPosition: 'left' };
    case 'vinyl-right': return { vinylPosition: 'right' };
    case 'vinyl-color-classic-black': return { vinylColor: 'classic-black' };
    case 'vinyl-color-obsidian-smoke': return { vinylColor: 'obsidian-smoke' };
    case 'vinyl-color-midnight-slate': return { vinylColor: 'midnight-slate' };
    case 'vinyl-color-warm-amber': return { vinylColor: 'warm-amber' };
    case 'vinyl-color-crimson-wax': return { vinylColor: 'crimson-wax' };
    case 'vinyl-color-bone-ivory': return { vinylColor: 'bone-ivory' };
    case 'background-default': return { backgroundMode: 'default' };
    case 'background-solid': return { backgroundMode: 'solid' };
    case 'background-gradient': return { backgroundMode: 'gradient' };
    case 'background-image':
      return settings.customBackgroundId ? { backgroundMode: 'image' } : null;
    case 'gradient-left-to-right': return { backgroundGradientDirection: 'left-to-right' };
    case 'gradient-top-to-bottom': return { backgroundGradientDirection: 'top-to-bottom' };
    case 'gradient-diagonal': return { backgroundGradientDirection: 'diagonal' };
    case 'inline-controls': return { showInlineControls: !settings.showInlineControls };
    case 'always-on-top-toggle': return { alwaysOnTop: !settings.alwaysOnTop };
    case 'click-through-toggle': return { clickThrough: !settings.clickThrough };
    case 'click-through-disable': return { clickThrough: false };
    default: break;
  }
  const scaleMatch = /^scale-(75|85|100|110|125)$/.exec(action);
  if (scaleMatch) return { widgetScale: Number(scaleMatch[1]) / 100 };
  const protrusionMatch = /^protrusion-(25|40|55|70|80)$/.exec(action);
  if (protrusionMatch) return { vinylProtrusion: Number(protrusionMatch[1]) / 100 };
  return null;
}
