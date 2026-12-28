import type { Track } from '../types/music';
import type {
  DesktopPlatformBridge,
  MusicProviderAdapter,
  NativeCapabilitiesSnapshot,
  TrayMenuAction,
  WindowPlacement,
} from '../types/platform';
import type { MusicCommandCapabilities, MusicSnapshot, MusicSourceId } from '../types/music';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

/**
 * Formats seconds as mm:ss with clean padding for tabular-nums display.
 */
export function formatDuration(totalSeconds: number | null): string {
  if (totalSeconds === null || !Number.isFinite(totalSeconds)) return '--:--';
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(clamped / 60);
  const seconds = clamped % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

/**
 * Advances a mock track's playback position cleanly, wrapping or signaling
 * track completion so the prototype simulates continuous playback.
 */
export function advanceTrackPosition(
  track: Track,
  deltaSeconds: number,
): { updatedTrack: Track; didFinish: boolean } {
  if (track.playbackState !== 'playing') {
    return { updatedTrack: track, didFinish: false };
  }

  if (track.durationSeconds === null) return { updatedTrack: track, didFinish: false };

  const nextPos = track.positionSeconds + deltaSeconds;
  if (nextPos >= track.durationSeconds) {
    return {
      updatedTrack: { ...track, positionSeconds: track.durationSeconds },
      didFinish: true,
    };
  }

  return {
    updatedTrack: { ...track, positionSeconds: nextPos },
    didFinish: false,
  };
}

/**
 * Browser-safe prototype implementation of DesktopPlatformBridge.
 * Exposes the exact surface a Tauri 2 Rust backend will fulfill later,
 * while clearly reporting runtime capabilities as 'browser-prototype'.
 */
export class BrowserPrototypeBridge implements DesktopPlatformBridge {
  private trayListeners = new Set<(action: TrayMenuAction) => void>();

  getCapabilities(): NativeCapabilitiesSnapshot {
    return {
      runtime: 'browser-prototype',
      supportsTransparentFramelessWindow: false,
      supportsSystemTray: false,
      supportsAlwaysOnTop: false,
      supportsWindowsStartup: false,
      supportsNativeSmtc: false,
    };
  }

  async setAlwaysOnTop(_enabled: boolean): Promise<void> {
    // Future Tauri 2 implementation: invoke('set_always_on_top', { enabled })
  }

  async setLaunchAtStartup(_enabled: boolean): Promise<void> {
    // Future Tauri 2 implementation: tauri-plugin-autostart enable/disable
  }

  async hideMainWindowToTray(): Promise<void> {
    // Future Tauri 2 implementation: appWindow.hide()
  }

  async showMainWindow(): Promise<void> {
    // Future Tauri 2 implementation: appWindow.show() + setFocus()
  }

  async saveWindowPlacement(_placement: Partial<WindowPlacement>): Promise<void> {
    // Future Tauri 2 implementation: persist window coordinates to AppData
  }

  registerTrayActionHandler(handler: (action: TrayMenuAction) => void): () => void {
    this.trayListeners.add(handler);
    return () => {
      this.trayListeners.delete(handler);
    };
  }
}

export const desktopBridge = new BrowserPrototypeBridge();

const EMPTY_CAPABILITIES: MusicCommandCapabilities = { play: false, pause: false, next: false, previous: false, seek: false };
/** Tauri IPC adapter; all platform-specific details stay behind this boundary. */
class WindowsSmtcAdapter implements MusicProviderAdapter {
  readonly sourceId = 'windows-smtc' as const;
  readonly displayName = 'Windows media session';
  readonly transportType = 'windows-smtc' as const;

  async getSnapshot(): Promise<MusicSnapshot> {
    const snapshot = await invoke<MusicSnapshot>('get_music_snapshot');
    return this.resolveArtwork(snapshot);
  }

  async subscribe(listener: (snapshot: MusicSnapshot) => void): Promise<() => void> {
    return listen<MusicSnapshot>('music:snapshot', ({ payload }) => listener(this.resolveArtwork(payload)));
  }

  async sendCommand(command: 'play' | 'pause' | 'next' | 'previous'): Promise<void> {
    await invoke('music_source_command', { command, positionSeconds: null });
  }

  async seekTo(positionSeconds: number): Promise<void> {
    await invoke('music_source_command', { command: 'seek', positionSeconds });
  }

  private resolveArtwork(snapshot: MusicSnapshot): MusicSnapshot {
    if (!snapshot.track?.artworkUrl) return snapshot;
    try {
      return { ...snapshot, track: { ...snapshot.track, artworkUrl: convertFileSrc(snapshot.track.artworkUrl) } };
    } catch (error) {
      console.warn('Could not resolve the SMTC artwork path:', error);
      return snapshot;
    }
  }
}

/** Owns adapter selection and a single normalized snapshot independently of React. */
export class MusicSourceManager {
  private snapshot: MusicSnapshot | null = null;
  private listeners = new Set<(snapshot: MusicSnapshot) => void>();
  private adapters = new Map<MusicSourceId, MusicProviderAdapter>();
  private adapterStops = new Map<MusicSourceId, () => void>();
  private sourceSnapshots = new Map<MusicSourceId, MusicSnapshot>();
  private activeSourceId: MusicSourceId | null = null;
  private startPromise: Promise<() => void> | null = null;

  constructor(adapter: MusicProviderAdapter) {
    this.registerAdapter(adapter);
  }

  registerAdapter(adapter: MusicProviderAdapter): void {
    this.adapters.set(adapter.sourceId, adapter);
    if (this.activeSourceId === null) this.activeSourceId = adapter.sourceId;
  }

  selectSource(sourceId: MusicSourceId): boolean {
    if (!this.adapters.has(sourceId)) return false;
    this.activeSourceId = sourceId;
    this.publish(this.sourceSnapshots.get(sourceId) ?? emptyMusicSnapshot());
    return true;
  }

  start(): Promise<() => void> {
    if (this.startPromise) return this.startPromise;
    this.startPromise = (async () => {
      await Promise.all([...this.adapters.entries()].map(async ([sourceId, adapter]) => {
        const stop = await adapter.subscribe((snapshot) => this.acceptSnapshot(sourceId, snapshot));
        this.adapterStops.set(sourceId, stop);
        // Listener installation precedes the initial handshake, so no session change is missed.
        this.acceptSnapshot(sourceId, await adapter.getSnapshot());
      }));
      return () => { void this.stop(); };
    })();
    return this.startPromise;
  }

  async stop(): Promise<void> {
    this.adapterStops.forEach((stop) => stop());
    this.adapterStops.clear();
    this.startPromise = null;
  }

  subscribe(listener: (snapshot: MusicSnapshot) => void): () => void {
    this.listeners.add(listener);
    if (this.snapshot) listener(this.snapshot);
    return () => this.listeners.delete(listener);
  }

  getSnapshot = (): MusicSnapshot => this.snapshot ?? emptyMusicSnapshot();

  async sendCommand(command: 'play' | 'pause' | 'next' | 'previous'): Promise<void> {
    const adapter = this.activeSourceId ? this.adapters.get(this.activeSourceId) : undefined;
    if (!adapter) throw new Error('No active music source');
    await adapter.sendCommand(command);
  }

  async seekTo(positionSeconds: number): Promise<void> {
    const adapter = this.activeSourceId ? this.adapters.get(this.activeSourceId) : undefined;
    if (!adapter) throw new Error('No active music source');
    await adapter.seekTo(Math.max(0, positionSeconds));
  }

  /** The native side owns position tracking; here only out-of-order delivery is rejected. */
  private acceptSnapshot(sourceId: MusicSourceId, snapshot: MusicSnapshot) {
    const previous = this.sourceSnapshots.get(sourceId);
    if (previous && snapshot.revision <= previous.revision) return;
    this.sourceSnapshots.set(sourceId, snapshot);
    if (sourceId === this.activeSourceId) this.publish(snapshot);
  }

  private publish(snapshot: MusicSnapshot) {
    if (this.snapshot && snapshot.revision < this.snapshot.revision) return;
    this.snapshot = snapshot;
    this.listeners.forEach((listener) => listener(snapshot));
  }
}

export function createWindowsMusicSourceManager(): MusicSourceManager {
  return new MusicSourceManager(new WindowsSmtcAdapter());
}

export function emptyMusicSnapshot(): MusicSnapshot {
  return {
    revision: 0,
    sourceId: null,
    sourceName: null,
    sessionId: null,
    track: null,
    playbackState: 'stopped',
    playbackRate: 1,
    positionSeconds: 0,
    positionUpdatedAtMs: Date.now(),
    durationSeconds: null,
    capabilities: EMPTY_CAPABILITIES,
    error: null,
  };
}
