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
const PENDING_SEEK_WINDOW_MS = 1_500;
const SEEK_POSITION_TOLERANCE_SECONDS = 0.75;

export function recordMusicDiagnostic(message: string): void {
  if (!import.meta.env.DEV) return;
  void invoke('log_music_diagnostic', { message }).catch((error: unknown) => {
    console.warn('Could not write the temporary SMTC diagnostic:', error);
  });
}

interface PendingSeek {
  sourceId: MusicSourceId;
  sessionId: string | null;
  trackId: string | null;
  requestedPosition: number;
  previousPosition: number;
  requestedAtMs: number;
  expiresAtMs: number;
}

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
  private pendingSeek: PendingSeek | null = null;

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
    const sourceId = this.activeSourceId;
    const adapter = sourceId ? this.adapters.get(sourceId) : undefined;
    if (!adapter) throw new Error('No active music source');
    const current = this.snapshot ?? emptyMusicSnapshot();
    const requestedAtMs = Date.now();
    recordMusicDiagnostic(`frontend_seek_requested at_ms=${requestedAtMs} source=${sourceId} session_id=${current.sessionId} track_id=${current.track?.id ?? null} requested_seconds=${positionSeconds.toFixed(3)} current_position_seconds=${current.positionSeconds.toFixed(3)} anchor_ms=${current.positionUpdatedAtMs} duration_seconds=${current.durationSeconds} revision=${current.revision}`);
    const pending: PendingSeek = {
      sourceId: sourceId!,
      sessionId: current.sessionId,
      trackId: current.track?.id ?? null,
      requestedPosition: Math.max(0, positionSeconds),
      previousPosition: current.positionSeconds,
      requestedAtMs,
      expiresAtMs: requestedAtMs + PENDING_SEEK_WINDOW_MS,
    };
    this.pendingSeek = pending;
    this.publish(this.withPosition(current, pending.requestedPosition, requestedAtMs));
    try {
      await adapter.seekTo(pending.requestedPosition);
    } catch (error) {
      if (this.pendingSeek === pending) this.pendingSeek = null;
      const latest = this.sourceSnapshots.get(sourceId!) ?? current;
      this.publish(latest);
      throw error;
    }
  }

  private acceptSnapshot(sourceId: MusicSourceId, snapshot: MusicSnapshot) {
    const previous = this.sourceSnapshots.get(sourceId);
    recordMusicDiagnostic(`typescript_snapshot_received at_ms=${Date.now()} source=${sourceId} session_id=${snapshot.sessionId} track_id=${snapshot.track?.id ?? null} revision=${snapshot.revision} incoming_position_seconds=${snapshot.positionSeconds.toFixed(3)} incoming_anchor_ms=${snapshot.positionUpdatedAtMs} playback_state=${snapshot.playbackState} previous_revision=${previous?.revision ?? null} previous_position_seconds=${previous?.positionSeconds ?? null} previous_anchor_ms=${previous?.positionUpdatedAtMs ?? null}`);
    if (previous && snapshot.revision <= previous.revision) {
      recordMusicDiagnostic(`typescript_snapshot_dropped source=${sourceId} session_id=${snapshot.sessionId} revision=${snapshot.revision} previous_revision=${previous.revision} reason=non_increasing_revision`);
      return;
    }

    let currentSnapshot = snapshot;
    let pendingPositionHandled = false;
    const pending = this.pendingSeek;
    if (pending?.sourceId === sourceId) {
      const sameTrack = pending.sessionId === snapshot.sessionId
        && pending.trackId === (snapshot.track?.id ?? null)
        && snapshot.track !== null;
      if (!sameTrack || Date.now() >= pending.expiresAtMs) {
        this.pendingSeek = null;
      } else {
        const position = snapshot.positionSeconds;
        const timelineIsFresh = snapshot.positionUpdatedAtMs > pending.requestedAtMs;
        const matchesRequestedPosition = Math.abs(position - pending.requestedPosition) <= SEEK_POSITION_TOLERANCE_SECONDS;
        const isExternalSeek = Math.abs(position - pending.previousPosition) > SEEK_POSITION_TOLERANCE_SECONDS
          && !matchesRequestedPosition;
        if (timelineIsFresh || matchesRequestedPosition || isExternalSeek) {
          recordMusicDiagnostic(`typescript_pending_seek_resolved session_id=${snapshot.sessionId} revision=${snapshot.revision} timeline_fresh=${timelineIsFresh} matches_target=${matchesRequestedPosition} external_position_change=${isExternalSeek} position_seconds=${position.toFixed(3)}`);
          this.pendingSeek = null;
          pendingPositionHandled = true;
        } else {
          recordMusicDiagnostic(`typescript_pending_seek_held session_id=${snapshot.sessionId} revision=${snapshot.revision} incoming_position_seconds=${position.toFixed(3)} held_position_seconds=${pending.requestedPosition.toFixed(3)} expires_at_ms=${pending.expiresAtMs}`);
          currentSnapshot = this.withPosition(snapshot, pending.requestedPosition, pending.requestedAtMs);
          pendingPositionHandled = true;
        }
      }
    }
    const sameTrack = previous?.sessionId === snapshot.sessionId
      && previous?.track?.id === snapshot.track?.id
      && snapshot.track !== null;
    if (!pendingPositionHandled && sameTrack && previous.positionUpdatedAtMs > currentSnapshot.positionUpdatedAtMs) {
      recordMusicDiagnostic(`typescript_position_preserved source=${sourceId} session_id=${snapshot.sessionId} revision=${snapshot.revision} reason=older_position_anchor incoming_position_seconds=${currentSnapshot.positionSeconds.toFixed(3)} incoming_anchor_ms=${currentSnapshot.positionUpdatedAtMs} preserved_position_seconds=${previous.positionSeconds.toFixed(3)} preserved_anchor_ms=${previous.positionUpdatedAtMs}`);
      currentSnapshot = {
        ...currentSnapshot,
        positionSeconds: previous.positionSeconds,
        positionUpdatedAtMs: previous.positionUpdatedAtMs,
        durationSeconds: currentSnapshot.durationSeconds ?? previous.durationSeconds,
        track: currentSnapshot.track
          ? {
            ...currentSnapshot.track,
            positionSeconds: previous.positionSeconds,
            durationSeconds: currentSnapshot.durationSeconds ?? previous.durationSeconds,
          }
          : null,
      };
    }

    this.sourceSnapshots.set(sourceId, currentSnapshot);
    recordMusicDiagnostic(`typescript_snapshot_accepted source=${sourceId} session_id=${snapshot.sessionId} revision=${snapshot.revision} position_seconds=${currentSnapshot.positionSeconds.toFixed(3)} anchor_ms=${currentSnapshot.positionUpdatedAtMs} playback_state=${currentSnapshot.playbackState}`);
    if (sourceId === this.activeSourceId) this.publish(currentSnapshot);
  }

  private withPosition(snapshot: MusicSnapshot, positionSeconds: number, positionUpdatedAtMs: number): MusicSnapshot {
    return {
      ...snapshot,
      positionSeconds,
      positionUpdatedAtMs,
      track: snapshot.track
        ? { ...snapshot.track, positionSeconds }
        : null,
    };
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
    positionSeconds: 0,
    positionUpdatedAtMs: Date.now(),
    durationSeconds: null,
    capabilities: EMPTY_CAPABILITIES,
    error: null,
  };
}
