import { emitTo, listen } from '@tauri-apps/api/event';
import type { UnlistenFn } from '@tauri-apps/api/event';
import type { WidgetSettings } from '../types/music';

export const SETTINGS_REQUEST_EVENT = 'widget-settings:request';
export const SETTINGS_UPDATE_EVENT = 'widget-settings:update';
export const SETTINGS_SNAPSHOT_EVENT = 'widget-settings:snapshot';

export interface SettingsRequest {
  clientSequence: number;
}

export interface SettingsUpdate {
  clientSequence: number;
  patch: Partial<WidgetSettings>;
}

export interface SettingsSnapshot {
  revision: number;
  acknowledgedSequence: number;
  settings: WidgetSettings;
}

export function listenForSettingsRequests(
  handler: (request: SettingsRequest) => void,
): Promise<UnlistenFn> {
  return listen<SettingsRequest>(SETTINGS_REQUEST_EVENT, (event) => handler(event.payload));
}

export function listenForSettingsUpdates(
  handler: (update: SettingsUpdate) => void,
): Promise<UnlistenFn> {
  return listen<SettingsUpdate>(SETTINGS_UPDATE_EVENT, (event) => handler(event.payload));
}

export function listenForSettingsSnapshots(
  handler: (snapshot: SettingsSnapshot) => void,
): Promise<UnlistenFn> {
  return listen<SettingsSnapshot>(SETTINGS_SNAPSHOT_EVENT, (event) => handler(event.payload));
}

export function requestWidgetSettings(clientSequence: number): Promise<void> {
  return emitTo('main', SETTINGS_REQUEST_EVENT, { clientSequence });
}

export function updateWidgetSettings(
  clientSequence: number,
  patch: Partial<WidgetSettings>,
): Promise<void> {
  return emitTo('main', SETTINGS_UPDATE_EVENT, { clientSequence, patch });
}

export function sendSettingsSnapshot(snapshot: SettingsSnapshot): Promise<void> {
  return emitTo('settings', SETTINGS_SNAPSHOT_EVENT, snapshot);
}
