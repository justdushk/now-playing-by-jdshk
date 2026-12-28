import { useCallback, useEffect, useRef, useState } from 'react';
import type { MusicCommandCapabilities, MusicSnapshot, Track, WidgetSettings } from '../types/music';
import { createWindowsMusicSourceManager, emptyMusicSnapshot, recordMusicDiagnostic, type MusicSourceManager } from '../services/musicSourceManager';
import { t } from '../i18n';
import defaultArtwork from '../assets/images/white_canvas.svg';

const NO_COMMANDS: MusicCommandCapabilities = { play: false, pause: false, next: false, previous: false, seek: false };

function noMediaTrack(language: WidgetSettings['language']): Track {
  return {
    id: 'no-media', title: t(language, 'No media playing'), artist: '', album: '', artworkUrl: defaultArtwork,
    durationSeconds: null, positionSeconds: 0, playbackState: 'stopped', source: 'windows-smtc',
    sourceName: '', labelAccentHex: '#C7A36A', releaseYear: 0,
  };
}

export function useNativeMusicSource(settings: WidgetSettings) {
  const managerRef = useRef<MusicSourceManager | null>(null);
  if (!managerRef.current) managerRef.current = createWindowsMusicSourceManager();
  const manager = managerRef.current;
  const [snapshot, setSnapshot] = useState<MusicSnapshot>(() => emptyMusicSnapshot());
  const [now, setNow] = useState(() => Date.now());
  const [notificationVisible, setNotificationVisible] = useState(false);
  const previousTrackIdRef = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    const unsubscribe = manager.subscribe((next) => {
      if (!active) return;
      const receivedAt = Date.now();
      const elapsed = next.playbackState === 'playing'
        ? Math.max(0, receivedAt - next.positionUpdatedAtMs) / 1_000
        : 0;
      const interpolated = Math.max(0, next.positionSeconds + elapsed);
      const renderedPosition = next.durationSeconds === null
        ? interpolated
        : Math.min(next.durationSeconds, interpolated);
      recordMusicDiagnostic(`react_snapshot_applied at_ms=${receivedAt} session_id=${next.sessionId} track_id=${next.track?.id ?? null} revision=${next.revision} position_seconds=${next.positionSeconds.toFixed(3)} anchor_ms=${next.positionUpdatedAtMs} playback_state=${next.playbackState} duration_seconds=${next.durationSeconds} interpolated_ui_position_seconds=${renderedPosition.toFixed(3)}`);
      setSnapshot(next);
      setNow(receivedAt);
    });
    void manager.start().catch((error: unknown) => {
      console.error('Could not start the Windows music source manager:', error);
    });
    return () => {
      active = false;
      unsubscribe();
      void manager.stop();
    };
  }, [manager]);

  useEffect(() => {
    if (snapshot.playbackState !== 'playing') return;
    const timer = window.setInterval(() => setNow(Date.now()), 120);
    return () => window.clearInterval(timer);
  }, [snapshot.playbackState, snapshot.positionUpdatedAtMs]);

  useEffect(() => {
    const trackId = snapshot.track?.id ?? null;
    if (trackId && trackId !== previousTrackIdRef.current && settings.mode === 'notification') {
      setNotificationVisible(true);
      const timer = window.setTimeout(() => setNotificationVisible(false), settings.notificationDurationSeconds * 1000);
      previousTrackIdRef.current = trackId;
      return () => window.clearTimeout(timer);
    }
    previousTrackIdRef.current = trackId;
  }, [snapshot.track?.id, snapshot.revision, settings.mode, settings.notificationDurationSeconds]);

  const elapsedSeconds = snapshot.playbackState === 'playing'
    ? Math.max(0, now - snapshot.positionUpdatedAtMs) / 1000
    : 0;
  const currentPosition = Math.max(0, snapshot.positionSeconds + elapsedSeconds);
  const positionSeconds = snapshot.durationSeconds === null ? currentPosition : Math.min(snapshot.durationSeconds, currentPosition);
  const currentTrack = snapshot.track
    ? {
      ...snapshot.track,
      title: snapshot.track.title === 'Unknown track' ? t(settings.language, 'Unknown track') : snapshot.track.title,
      artworkUrl: snapshot.track.artworkUrl || defaultArtwork,
      positionSeconds,
      durationSeconds: snapshot.durationSeconds,
      playbackState: snapshot.playbackState,
    }
    : noMediaTrack(settings.language);

  const invokeCommand = useCallback(async (command: 'play' | 'pause' | 'next' | 'previous') => {
    try { await manager.sendCommand(command); }
    catch (error) { console.error(`SMTC ${command} command failed:`, error); }
  }, [manager]);
  const handleTogglePlayPause = useCallback(() => {
    void invokeCommand(snapshot.playbackState === 'playing' ? 'pause' : 'play');
  }, [invokeCommand, snapshot.playbackState]);
  const handleNextTrack = useCallback(() => { void invokeCommand('next'); }, [invokeCommand]);
  const handlePrevTrack = useCallback(() => { void invokeCommand('previous'); }, [invokeCommand]);
  const handleSeek = useCallback((position: number) => {
    if (!snapshot.capabilities.seek) return;
    const requestedPosition = Math.max(
      0,
      snapshot.durationSeconds === null ? position : Math.min(snapshot.durationSeconds, position),
    );
    const updatedAt = Date.now();
    recordMusicDiagnostic(`react_seek_dispatched at_ms=${updatedAt} session_id=${snapshot.sessionId} track_id=${snapshot.track?.id ?? null} revision=${snapshot.revision} requested_seconds=${requestedPosition.toFixed(3)} displayed_position_seconds=${snapshot.positionSeconds.toFixed(3)} anchor_ms=${snapshot.positionUpdatedAtMs} duration_seconds=${snapshot.durationSeconds}`);
    setSnapshot((current) => ({
      ...current,
      positionSeconds: requestedPosition,
      positionUpdatedAtMs: updatedAt,
      track: current.track
        ? { ...current.track, positionSeconds: requestedPosition }
        : current.track,
    }));
    void manager.seekTo(requestedPosition).catch((error: unknown) => {
      console.error('SMTC seek failed:', error);
      setSnapshot(manager.getSnapshot());
    });
  }, [manager, snapshot.capabilities.seek]);

  return {
    currentTrack,
    hasMedia: snapshot.track !== null,
    capabilities: snapshot.capabilities ?? NO_COMMANDS,
    isWidgetVisible: settings.mode === 'persistent' || notificationVisible,
    handleTogglePlayPause,
    handleNextTrack,
    handlePrevTrack,
    handleSeek,
  };
}
