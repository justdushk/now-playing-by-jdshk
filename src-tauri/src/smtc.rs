use crate::music::{
    now_ms, MusicCommandCapabilities, MusicSnapshot, MusicSourceManager, MusicTrack,
};
use std::{
    hash::{Hash, Hasher},
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
    },
};
use tauri::{AppHandle, Manager};
use windows::{
    Foundation::TypedEventHandler,
    Media::Control::{
        GlobalSystemMediaTransportControlsSession,
        GlobalSystemMediaTransportControlsSessionManager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus,
    },
    Storage::Streams::DataReader,
};

const SOURCE_ID: &str = "windows-smtc";
const MAX_ARTWORK_BYTES: u64 = 12 * 1024 * 1024;
static SMTC_EVENT_SEQUENCE: AtomicU64 = AtomicU64::new(1);
static LAST_TIMELINE_EVENT: Mutex<Option<(String, u64)>> = Mutex::new(None);

#[derive(Default)]
pub struct SmtcService {
    inner: Mutex<SmtcState>,
}

#[derive(Default)]
struct SmtcState {
    started: bool,
    manager: Option<GlobalSystemMediaTransportControlsSessionManager>,
    current_changed_token: Option<i64>,
    sessions_changed_token: Option<i64>,
    active: Option<ActiveSession>,
}

struct ActiveSession {
    session: GlobalSystemMediaTransportControlsSession,
    session_id: String,
    app_id: String,
    refresh_token: u64,
    track_generation: u64,
    track_id: Option<String>,
    media_changed_token: Option<i64>,
    playback_changed_token: Option<i64>,
    timeline_changed_token: Option<i64>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum RefreshKind {
    Initial,
    Media,
    Playback,
    Timeline,
}

impl RefreshKind {
    fn diagnostic_name(self) -> &'static str {
        match self {
            Self::Initial => "Initial",
            Self::Media => "MediaPropertiesChanged",
            Self::Playback => "PlaybackInfoChanged",
            Self::Timeline => "TimelinePropertiesChanged",
        }
    }
}

#[derive(Clone, Copy, Debug)]
struct TimelineSample {
    position_seconds: f64,
    duration_seconds: Option<f64>,
    updated_at_ms: Option<u64>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct SeekRange {
    min_ticks: i64,
    max_ticks: i64,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MusicCommandRequest {
    pub command: String,
    pub position_seconds: Option<f64>,
}

pub fn initialize(app: AppHandle) {
    {
        let service = app.state::<SmtcService>();
        let mut state = match service.inner.lock() {
            Ok(state) => state,
            Err(error) => {
                log::error!("Could not initialize SMTC service: {error}");
                return;
            }
        };
        if state.started {
            return;
        }
        state.started = true;
    }
    std::thread::spawn(move || {
        unsafe {
            use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
            if let Err(error) = CoInitializeEx(None, COINIT_MULTITHREADED).ok() {
                log::error!("Could not initialize the SMTC worker apartment: {error}");
                publish_unavailable(
                    &app,
                    format!("Could not initialize Windows media access: {error}"),
                );
                return;
            }
        }
        match GlobalSystemMediaTransportControlsSessionManager::RequestAsync() {
            Ok(operation) => match operation.join() {
                Ok(manager) => {
                    let manager_for_current = manager.clone();
                    let app_for_current = app.clone();
                    let current_handler = TypedEventHandler::new(move |_, _| {
                        let manager = manager_for_current.clone();
                        let app = app_for_current.clone();
                        log::info!("[SMTC-DIAG] manager_event event=CurrentSessionChanged received_at_ms={}", now_ms());
                        refresh_current_session(&app, &manager);
                        Ok(())
                    });
                    let manager_for_sessions = manager.clone();
                    let app_for_sessions = app.clone();
                    let sessions_handler = TypedEventHandler::new(move |_, _| {
                        let manager = manager_for_sessions.clone();
                        let app = app_for_sessions.clone();
                        log::info!("[SMTC-DIAG] manager_event event=SessionsChanged received_at_ms={}", now_ms());
                        refresh_current_session(&app, &manager);
                        Ok(())
                    });
                    let current_token = manager.CurrentSessionChanged(&current_handler).ok();
                    let sessions_token = manager.SessionsChanged(&sessions_handler).ok();
                    if let Ok(mut state) = app.state::<SmtcService>().inner.lock() {
                        state.manager = Some(manager.clone());
                        state.current_changed_token = current_token;
                        state.sessions_changed_token = sessions_token;
                    }
                    refresh_current_session(&app, &manager);
                }
                Err(error) => publish_unavailable(
                    &app,
                    format!("Windows could not open media sessions: {error}"),
                ),
            },
            Err(error) => {
                publish_unavailable(&app, format!("Windows SMTC is unavailable: {error}"))
            }
        }
    });
}

fn refresh_current_session(
    app: &AppHandle,
    manager: &GlobalSystemMediaTransportControlsSessionManager,
) {
    let session = match manager.GetCurrentSession() {
        Ok(session) => session,
        Err(_) => {
            clear_active_session(app);
            return;
        }
    };
    let app_id = session
        .SourceAppUserModelId()
        .map(|id| id.to_string())
        .unwrap_or_default();
    let existing_id = app
        .state::<SmtcService>()
        .inner
        .lock()
        .ok()
        .and_then(|state| {
            state
                .active
                .as_ref()
                .filter(|active| active.app_id == app_id && active.session == session)
                .map(|active| active.session_id.clone())
        });
    let session_id = if let Some(id) = existing_id {
        id
    } else {
        remove_active_session_events(app);
        let generation = app.state::<MusicSourceManager>().next_session_id();
        let id = format!("{app_id}:{generation}");
        register_session_events(app, session.clone(), id.clone(), app_id.clone());
        id
    };
    refresh_session(app, session, session_id, RefreshKind::Initial);
}

fn register_session_events(
    app: &AppHandle,
    session: GlobalSystemMediaTransportControlsSession,
    session_id: String,
    app_id: String,
) {
    let app_media = app.clone();
    let session_media = session.clone();
    let id_media = session_id.clone();
    let media_handler = TypedEventHandler::new(move |_, _| {
        let app = app_media.clone();
        let session = session_media.clone();
        let id = id_media.clone();
        refresh_session(&app, session, id, RefreshKind::Media);
        Ok(())
    });
    let app_playback = app.clone();
    let session_playback = session.clone();
    let id_playback = session_id.clone();
    let playback_handler = TypedEventHandler::new(move |_, _| {
        let app = app_playback.clone();
        let session = session_playback.clone();
        let id = id_playback.clone();
        refresh_session(&app, session, id, RefreshKind::Playback);
        Ok(())
    });
    let app_timeline = app.clone();
    let session_timeline = session.clone();
    let id_timeline = session_id.clone();
    let timeline_handler = TypedEventHandler::new(move |_, _| {
        let app = app_timeline.clone();
        let session = session_timeline.clone();
        let id = id_timeline.clone();
        refresh_session(&app, session, id, RefreshKind::Timeline);
        Ok(())
    });

    let media_token = session.MediaPropertiesChanged(&media_handler).ok();
    let playback_token = session.PlaybackInfoChanged(&playback_handler).ok();
    let timeline_token = session.TimelinePropertiesChanged(&timeline_handler).ok();
    if let Ok(mut state) = app.state::<SmtcService>().inner.lock() {
        state.active = Some(ActiveSession {
            session,
            session_id,
            app_id,
            refresh_token: 0,
            track_generation: 0,
            track_id: None,
            media_changed_token: media_token,
            playback_changed_token: playback_token,
            timeline_changed_token: timeline_token,
        });
    }
}

fn refresh_session(
    app: &AppHandle,
    session: GlobalSystemMediaTransportControlsSession,
    session_id: String,
    refresh_kind: RefreshKind,
) {
    let event_sequence = SMTC_EVENT_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let received_at_ms = now_ms();
    let timeline_delta_ms = if refresh_kind == RefreshKind::Timeline {
        LAST_TIMELINE_EVENT.lock().ok().map(|mut last| {
            let delta = last
                .as_ref()
                .filter(|(last_session, _)| last_session == &session_id)
                .map(|(_, last_at)| received_at_ms.saturating_sub(*last_at));
            *last = Some((session_id.clone(), received_at_ms));
            delta
        }).flatten()
    } else {
        None
    };
    let token = {
        let service = app.state::<SmtcService>();
        let Ok(mut state) = service.inner.lock() else {
            return;
        };
        let Some(active) = state.active.as_mut() else {
            log::info!("[SMTC-DIAG] event_rejected seq={event_sequence} event={} received_at_ms={received_at_ms} session_id={session_id} reason=no_active_session", refresh_kind.diagnostic_name());
            return;
        };
        if active.session_id != session_id {
            log::info!("[SMTC-DIAG] event_rejected seq={event_sequence} event={} received_at_ms={received_at_ms} source={} session_id={session_id} active_session_id={} reason=session_mismatch", refresh_kind.diagnostic_name(), display_app_name(&active.app_id).unwrap_or("Unknown application"), active.session_id);
            return;
        }
        active.refresh_token = active.refresh_token.wrapping_add(1);
        log::info!("[SMTC-DIAG] event_received seq={event_sequence} event={} received_at_ms={received_at_ms} event_delta_ms={timeline_delta_ms:?} source={} aumid={} session_id={session_id} refresh_token={} track_generation={} previous_track_id={:?}", refresh_kind.diagnostic_name(), display_app_name(&active.app_id).unwrap_or("Unknown application"), active.app_id, active.refresh_token, active.track_generation, active.track_id);
        active.refresh_token
    };
    let previous = match app.state::<MusicSourceManager>().snapshot() {
        Ok(snapshot) => snapshot,
        Err(error) => {
            log::warn!("Could not read the last SMTC snapshot: {error}");
            return;
        }
    };

    match normalize_session(app, &session, &session_id, &previous, refresh_kind) {
        Ok(snapshot) => {
            let service = app.state::<SmtcService>();
            let Ok(mut state) = service.inner.lock() else {
                return;
            };
            let Some(active) = state.active.as_mut() else {
                return;
            };
            if active.session_id != session_id || active.refresh_token != token {
                log::info!("[SMTC-DIAG] snapshot_dropped seq={event_sequence} event={} session_id={session_id} token={token} active_session_id={} active_token={} reason=stale_refresh", refresh_kind.diagnostic_name(), active.session_id, active.refresh_token);
                return;
            }
            let new_track_id = snapshot.track.as_ref().map(|track| track.id.clone());
            if active.track_id != new_track_id {
                active.track_generation = active.track_generation.wrapping_add(1);
                active.track_id = new_track_id;
            }
            let previous_position = previous.position_seconds;
            let new_position = snapshot.position_seconds;
            let new_anchor = snapshot.position_updated_at_ms;
            let revision = app.state::<MusicSourceManager>().publish(app, snapshot);
            log::info!("[SMTC-DIAG] snapshot_published seq={event_sequence} event={} source={} session_id={session_id} token={token} track_generation={} revision={revision} previous_position_s={previous_position:.3} new_position_s={new_position:.3} position_anchor_ms={new_anchor} playback_state={}", refresh_kind.diagnostic_name(), display_app_name(&active.app_id).unwrap_or("Unknown application"), active.track_generation, app.state::<MusicSourceManager>().snapshot().map(|value| value.playback_state).unwrap_or_else(|_| "unknown".into()));
        }
        Err(error) => {
            log::info!("[SMTC-DIAG] snapshot_refresh_failed seq={event_sequence} event={} session_id={session_id} token={token} reason={error}", refresh_kind.diagnostic_name());
            log::warn!("Could not refresh Windows media session: {error}");
        }
    }
}

fn normalize_session(
    app: &AppHandle,
    session: &GlobalSystemMediaTransportControlsSession,
    session_id: &str,
    previous: &MusicSnapshot,
    refresh_kind: RefreshKind,
) -> Result<MusicSnapshot, String> {
    let app_id = session
        .SourceAppUserModelId()
        .map_err(|error| error.to_string())?
        .to_string();
    let app_name = display_app_name(&app_id);
    let playback = session
        .GetPlaybackInfo()
        .map_err(|error| error.to_string())?;
    let controls = playback.Controls().map_err(|error| error.to_string())?;
    let state = playback
        .PlaybackStatus()
        .map(|status| match status {
            GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing => "playing",
            GlobalSystemMediaTransportControlsSessionPlaybackStatus::Paused => "paused",
            GlobalSystemMediaTransportControlsSessionPlaybackStatus::Stopped
            | GlobalSystemMediaTransportControlsSessionPlaybackStatus::Closed => "stopped",
            _ => "paused",
        })
        .unwrap_or("stopped");
    let can_seek = controls.IsPlaybackPositionEnabled().unwrap_or(false);
    let properties = session
        .TryGetMediaPropertiesAsync()
        .map_err(|error| error.to_string())?
        .join()
        .map_err(|error| error.to_string())?;
    let title = normalize_text(
        properties
            .Title()
            .map(|value| value.to_string())
            .unwrap_or_default(),
        "Unknown track",
    );
    let artist = normalize_text(
        properties
            .Artist()
            .map(|value| value.to_string())
            .unwrap_or_default(),
        "",
    );
    let album = normalize_text(
        properties
            .AlbumTitle()
            .map(|value| value.to_string())
            .unwrap_or_default(),
        "",
    );
    let artist = if artist.is_empty() {
        normalize_text(
            properties
                .AlbumArtist()
                .map(|value| value.to_string())
                .unwrap_or_default(),
            "",
        )
    } else {
        artist
    };
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    (&app_id, &title, &artist, &album).hash(&mut hasher);
    let track_id = format!("smtc-{:016x}", hasher.finish());
    let same_track = previous.session_id.as_deref() == Some(session_id)
        && previous.track.as_ref().map(|track| track.id.as_str()) == Some(track_id.as_str());
    let timeline_values = match session.GetTimelineProperties() {
        Ok(timeline) => {
            let start_result = timeline.StartTime().map(|value| value.Duration);
            let position_result = timeline.Position().map(|value| value.Duration);
            let end_result = timeline.EndTime().map(|value| value.Duration);
            let min_seek_result = timeline.MinSeekTime().map(|value| value.Duration);
            let max_seek_result = timeline.MaxSeekTime().map(|value| value.Duration);
            let last_updated_result = timeline.LastUpdatedTime().map(|value| value.UniversalTime);
            let start = start_result.as_ref().ok().copied();
            let position_ticks = position_result.as_ref().ok().copied();
            let end = end_result.as_ref().ok().copied();
            let min_seek = min_seek_result.as_ref().ok().copied();
            let max_seek = max_seek_result.as_ref().ok().copied();
            let updated_at_ms = last_updated_result
                .as_ref()
                .ok()
                .and_then(|value| windows_time_to_unix_ms(*value));
            let sample = match (start, position_ticks) {
                (Some(start), Some(position)) if position >= start => Some(TimelineSample {
                    position_seconds: position_from_ticks(position, start),
                    duration_seconds: end.and_then(|end| duration_from_ticks(start, end)),
                    updated_at_ms,
                }),
                _ => None,
            };
            log::info!("[SMTC-DIAG] timeline source={} session_id={session_id} observed_at_ms={} event_kind={} track_id={track_id} playback_state={state} position_ticks={position_ticks:?} position_seconds={:?} last_updated_windows_ticks={:?} last_updated_unix_ms={updated_at_ms:?} start_ticks={start:?} end_ticks={end:?} duration_seconds={:?} min_seek_ticks={min_seek:?} max_seek_ticks={max_seek:?} range_position_valid={} getter_errors={{start:{:?},position:{:?},last_updated:{:?},end:{:?},min_seek:{:?},max_seek:{:?}}}", display_app_name(&app_id).unwrap_or("Unknown application"), now_ms(), refresh_kind.diagnostic_name(), sample.map(|value| value.position_seconds), last_updated_result.as_ref().ok(), sample.and_then(|value| value.duration_seconds), sample.is_some(), start_result.as_ref().err(), position_result.as_ref().err(), last_updated_result.as_ref().err(), end_result.as_ref().err(), min_seek_result.as_ref().err(), max_seek_result.as_ref().err());
            sample
        }
        Err(error) => {
            log::info!("[SMTC-DIAG] timeline_unavailable source={} session_id={session_id} observed_at_ms={} event_kind={} track_id={track_id} reason={error}", display_app_name(&app_id).unwrap_or("Unknown application"), now_ms(), refresh_kind.diagnostic_name());
            None
        }
    };
    let may_update_position = should_update_position(same_track, refresh_kind, state);
    let now = now_ms();
    let freeze_after_playing = same_track
        && refresh_kind == RefreshKind::Playback
        && state != "playing"
        && previous.playback_state == "playing";
    let (position, mut duration, position_updated_at_ms) = resolve_position(
        previous,
        same_track,
        may_update_position,
        freeze_after_playing,
        timeline_values,
        now,
    );
    log::info!("[SMTC-DIAG] position_decision source={} session_id={session_id} observed_at_ms={now} event_kind={} same_track={same_track} may_update={may_update_position} freeze_after_playing={freeze_after_playing} previous_position_s={:.3} previous_anchor_ms={} candidate_position_s={:?} candidate_anchor_ms={:?} resolved_position_s={position:.3} resolved_duration_s={duration:?} resolved_anchor_ms={position_updated_at_ms} playback_state={state}", display_app_name(&app_id).unwrap_or("Unknown application"), refresh_kind.diagnostic_name(), previous.position_seconds, previous.position_updated_at_ms, timeline_values.map(|value| value.position_seconds), timeline_values.and_then(|value| value.updated_at_ms));
    if duration.is_none() && same_track {
        duration = previous.duration_seconds;
    }
    let artwork_url =
        save_thumbnail(app, &properties, session_id, &track_id).unwrap_or_else(|_| {
            if same_track {
                previous
                    .track
                    .as_ref()
                    .map(|track| track.artwork_url.clone())
                    .unwrap_or_default()
            } else {
                String::new()
            }
        });
    let track = MusicTrack {
        id: track_id,
        title,
        artist,
        album,
        artwork_url,
        duration_seconds: duration,
        position_seconds: position,
        playback_state: state.into(),
        source: SOURCE_ID.into(),
        source_name: app_name.map(str::to_owned),
        session_id: Some(session_id.to_string()),
        label_accent_hex: "#C7A36A".into(),
        release_year: 0,
    };
    Ok(MusicSnapshot {
        revision: 0,
        source_id: Some(SOURCE_ID.into()),
        source_name: app_name.map(str::to_owned),
        session_id: Some(session_id.to_string()),
        track: Some(track),
        playback_state: state.into(),
        position_seconds: position,
        position_updated_at_ms,
        duration_seconds: duration,
        capabilities: MusicCommandCapabilities {
            play: controls.IsPlayEnabled().unwrap_or(false),
            pause: controls.IsPauseEnabled().unwrap_or(false),
            next: controls.IsNextEnabled().unwrap_or(false),
            previous: controls.IsPreviousEnabled().unwrap_or(false),
            seek: can_seek,
        },
        error: None,
    })
}

fn save_thumbnail(
    app: &AppHandle,
    properties: &windows::Media::Control::GlobalSystemMediaTransportControlsSessionMediaProperties,
    session_id: &str,
    track_id: &str,
) -> Result<String, String> {
    let reference = properties.Thumbnail().map_err(|error| error.to_string())?;
    let stream = reference
        .OpenReadAsync()
        .map_err(|error| error.to_string())?
        .join()
        .map_err(|error| error.to_string())?;
    let size = stream.Size().map_err(|error| error.to_string())?;
    if size == 0 || size > MAX_ARTWORK_BYTES {
        return Err("SMTC artwork has an invalid size".into());
    }
    let reader = DataReader::CreateDataReader(
        &stream
            .GetInputStreamAt(0)
            .map_err(|error| error.to_string())?,
    )
    .map_err(|error| error.to_string())?;
    reader
        .LoadAsync(size as u32)
        .map_err(|error| error.to_string())?
        .join()
        .map_err(|error| error.to_string())?;
    let mut bytes = vec![0; size as usize];
    reader
        .ReadBytes(&mut bytes)
        .map_err(|error| error.to_string())?;
    let mime = stream
        .ContentType()
        .map(|value| value.to_string())
        .unwrap_or_default();
    let extension = match mime.as_str() {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        _ => return Err("SMTC artwork format is unsupported".into()),
    };
    let root = app
        .path()
        .app_local_data_dir()
        .map_err(|error| error.to_string())?
        .join("media-cache");
    std::fs::create_dir_all(&root).map_err(|error| error.to_string())?;
    let mut version_hasher = std::collections::hash_map::DefaultHasher::new();
    bytes.hash(&mut version_hasher);
    let file_id = stable_file_id(&format!(
        "{session_id}:{track_id}:{:016x}",
        version_hasher.finish()
    ));
    let path = root.join(format!("{file_id}.{extension}"));
    let temporary = root.join(format!("{file_id}.tmp"));
    std::fs::write(&temporary, bytes).map_err(|error| error.to_string())?;
    if path.exists() {
        let _ = std::fs::remove_file(&path);
    }
    std::fs::rename(&temporary, &path).map_err(|error| error.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

fn stable_file_id(value: &str) -> String {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    value.hash(&mut hasher);
    format!("smtc-{:016x}", hasher.finish())
}

fn display_app_name(app_id: &str) -> Option<&'static str> {
    let normalized = app_id.to_ascii_lowercase();
    if normalized == "spotify.exe" || normalized == "spotify" || normalized.ends_with("!spotify") {
        return Some("Spotify");
    }
    if normalized == "308046b0af4a39cb" || normalized.contains("firefox") {
        return Some("Firefox");
    }
    if normalized.contains("microsoftedge") || normalized.contains("msedge") {
        return Some("Microsoft Edge");
    }
    if normalized.contains("chrome") || normalized.contains("chromium") {
        return Some("Browser");
    }
    None
}

fn normalize_text(value: String, fallback: &str) -> String {
    let value = value.trim();
    if value.is_empty() {
        fallback.to_string()
    } else {
        value.to_string()
    }
}

fn position_from_ticks(position: i64, start: i64) -> f64 {
    position.saturating_sub(start).max(0) as f64 / 10_000_000.0
}

fn duration_from_ticks(start: i64, end: i64) -> Option<f64> {
    (end > start).then_some((end - start) as f64 / 10_000_000.0)
}

fn resolve_position(
    previous: &MusicSnapshot,
    same_track: bool,
    may_update_position: bool,
    freeze_after_playing: bool,
    timeline: Option<TimelineSample>,
    now: u64,
) -> (f64, Option<f64>, u64) {
    let is_newer_timeline = timeline.is_some_and(|sample| {
        sample.updated_at_ms.is_none_or(|updated_at| {
            updated_at >= previous.position_updated_at_ms
        })
    });
    if freeze_after_playing && same_track {
        let (position, duration, updated_at) = match timeline {
            Some(sample)
                if sample.position_seconds.is_finite()
                    && sample.position_seconds >= 0.0
                    && is_newer_timeline =>
            {
                (
                    sample.position_seconds,
                    sample.duration_seconds.or(previous.duration_seconds),
                    sample.updated_at_ms.unwrap_or(now),
                )
            }
            Some(sample) => (
                previous.position_seconds,
                sample.duration_seconds.or(previous.duration_seconds),
                previous.position_updated_at_ms,
            ),
            None => (
                previous.position_seconds,
                previous.duration_seconds,
                previous.position_updated_at_ms,
            ),
        };
        let elapsed = now.saturating_sub(updated_at) as f64 / 1_000.0;
        return (position + elapsed, duration, now);
    }
    match (
        may_update_position && (!same_track || is_newer_timeline),
        timeline,
    ) {
        (true, Some(sample))
            if sample.position_seconds.is_finite() && sample.position_seconds >= 0.0 =>
        {
            (
                sample.position_seconds,
                sample.duration_seconds,
                sample.updated_at_ms.unwrap_or(now),
            )
        }
        (_, Some(sample)) if same_track => (
            previous.position_seconds,
            sample.duration_seconds.or(previous.duration_seconds),
            previous.position_updated_at_ms,
        ),
        (_, None) if same_track => (
            previous.position_seconds,
            previous.duration_seconds,
            previous.position_updated_at_ms,
        ),
        (_, Some(sample))
            if sample.position_seconds.is_finite() && sample.position_seconds >= 0.0 =>
        {
            (
                sample.position_seconds,
                sample.duration_seconds,
                sample.updated_at_ms.unwrap_or(now),
            )
        }
        (_, Some(sample)) => (0.0, sample.duration_seconds, now),
        (_, None) => (0.0, None, now),
    }
}

fn windows_time_to_unix_ms(windows_ticks: i64) -> Option<u64> {
    const WINDOWS_TO_UNIX_EPOCH_TICKS: i64 = 116_444_736_000_000_000;
    let unix_ticks = windows_ticks.checked_sub(WINDOWS_TO_UNIX_EPOCH_TICKS)?;
    (unix_ticks >= 0).then_some(unix_ticks as u64 / 10_000)
}

fn should_update_position(
    same_track: bool,
    refresh_kind: RefreshKind,
    playback_state: &str,
) -> bool {
    !same_track
        || matches!(refresh_kind, RefreshKind::Initial | RefreshKind::Timeline)
        || (refresh_kind == RefreshKind::Playback && playback_state != "playing")
}

fn resolve_seek_range(
    start: i64,
    end: Option<i64>,
    min_seek: Option<i64>,
    max_seek: Option<i64>,
) -> Result<SeekRange, String> {
    let valid_end = end.filter(|end| *end > start);
    let min_ticks = min_seek
        .filter(|min| *min >= start && valid_end.is_none_or(|end| *min < end))
        .unwrap_or(start);

    let valid_max = max_seek.filter(|max| {
        *max > 0 && *max > min_ticks && valid_end.is_none_or(|end| *max <= end)
    });
    let max_ticks = valid_max
        .or_else(|| valid_end.filter(|end| *end > min_ticks))
        .ok_or_else(|| "The active media session reported no valid seek range".to_string())?;

    Ok(SeekRange {
        min_ticks,
        max_ticks,
    })
}

fn seek_target_ticks(start: i64, position_seconds: f64, range: SeekRange) -> i64 {
    let offset_ticks = (position_seconds * 10_000_000.0)
        .round()
        .clamp(0.0, i64::MAX as f64) as i64;
    start.saturating_add(offset_ticks).clamp(range.min_ticks, range.max_ticks)
}

fn remove_active_session_events(app: &AppHandle) {
    if let Ok(mut state) = app.state::<SmtcService>().inner.lock() {
        if let Some(active) = state.active.take() {
            if let Some(token) = active.media_changed_token {
                let _ = active.session.RemoveMediaPropertiesChanged(token);
            }
            if let Some(token) = active.playback_changed_token {
                let _ = active.session.RemovePlaybackInfoChanged(token);
            }
            if let Some(token) = active.timeline_changed_token {
                let _ = active.session.RemoveTimelinePropertiesChanged(token);
            }
        }
    }
}

fn clear_active_session(app: &AppHandle) {
    remove_active_session_events(app);
    app.state::<MusicSourceManager>()
        .publish(app, MusicSnapshot::default());
}

fn publish_unavailable(app: &AppHandle, error: String) {
    let mut snapshot = MusicSnapshot::default();
    snapshot.error = Some(error);
    app.state::<MusicSourceManager>().publish(app, snapshot);
}

pub fn execute_command(app: &AppHandle, request: MusicCommandRequest) -> Result<(), String> {
    let service = app.state::<SmtcService>();
    let (session, session_id, app_id) = service
        .inner
        .lock()
        .map_err(|error| error.to_string())?
        .active
        .as_ref()
        .map(|active| (active.session.clone(), active.session_id.clone(), active.app_id.clone()))
        .ok_or_else(|| "No active Windows media session".to_string())?;
    let source_name = display_app_name(&app_id).unwrap_or("Unknown application");
    let controls = session
        .GetPlaybackInfo()
        .map_err(|error| error.to_string())?
        .Controls()
        .map_err(|error| error.to_string())?;
    let accepted = match request.command.as_str() {
        "play" if controls.IsPlayEnabled().unwrap_or(false) => session
            .TryPlayAsync()
            .map_err(|error| error.to_string())?
            .join()
            .map_err(|error| error.to_string())?,
        "pause" if controls.IsPauseEnabled().unwrap_or(false) => session
            .TryPauseAsync()
            .map_err(|error| error.to_string())?
            .join()
            .map_err(|error| error.to_string())?,
        "next" if controls.IsNextEnabled().unwrap_or(false) => session
            .TrySkipNextAsync()
            .map_err(|error| error.to_string())?
            .join()
            .map_err(|error| error.to_string())?,
        "previous" if controls.IsPreviousEnabled().unwrap_or(false) => session
            .TrySkipPreviousAsync()
            .map_err(|error| error.to_string())?
            .join()
            .map_err(|error| error.to_string())?,
        "seek" if controls.IsPlaybackPositionEnabled().unwrap_or(false) => {
            let position = request
                .position_seconds
                .ok_or_else(|| "Seek position is required".to_string())?;
            if !position.is_finite() {
                return Err("Seek position must be a finite number".into());
            }
            let position = position.max(0.0);
            log::info!("[SMTC-DIAG] seek_command_received source={source_name} session_id={session_id} received_at_ms={} requested_position_seconds={position:.3}", now_ms());
            let timeline = session
                .GetTimelineProperties()
                .map_err(|error| error.to_string())?;
            let start_result = timeline.StartTime();
            let end_result = timeline.EndTime();
            let min_result = timeline.MinSeekTime();
            let max_result = timeline.MaxSeekTime();
            let start = start_result.as_ref().map(|value| value.Duration).unwrap_or(0);
            let end = end_result.as_ref().ok().map(|value| value.Duration);
            let min = min_result.as_ref().ok().map(|value| value.Duration);
            let max = max_result.as_ref().ok().map(|value| value.Duration);
            let range = resolve_seek_range(start, end, min, max).map_err(|error| {
                log::info!(
                    "[SMTC-DIAG] seek_range_rejected source={source_name} session_id={session_id} at_ms={} start={start} start_error={:?} end={end:?} min={min:?} max={max:?} requested_seconds={position:.3} reason={error}",
                    now_ms(),
                    start_result.as_ref().err()
                );
                error
            })?;
            let target = start.saturating_add(
                (position * 10_000_000.0)
                    .round()
                    .clamp(0.0, i64::MAX as f64) as i64,
            );
            let ticks = seek_target_ticks(start, position, range);
            log::info!(
                "[SMTC-DIAG] seek_command_details source={source_name} session_id={session_id} at_ms={} start_ticks={start} start_error={:?} end_ticks={end:?} min_seek_ticks={min:?} max_seek_ticks={max:?} requested_seconds={position:.3} target_ticks={target} applied_ticks={ticks} validated_range={}..={}",
                now_ms(),
                start_result.as_ref().err(),
                range.min_ticks,
                range.max_ticks
            );
            let result = session
                .TryChangePlaybackPositionAsync(ticks)
                .map_err(|error| {
                    let message = error.to_string();
                    log::info!("[SMTC-DIAG] seek_command_failed source={source_name} session_id={session_id} stage=TryChangePlaybackPositionAsync requested_seconds={position:.3} applied_ticks={ticks} error={message}");
                    message
                })?
                .join()
                .map_err(|error| {
                    let message = error.to_string();
                    log::info!("[SMTC-DIAG] seek_command_failed source={source_name} session_id={session_id} stage=operation_join requested_seconds={position:.3} applied_ticks={ticks} error={message}");
                    message
                })?;
            log::info!("[SMTC-DIAG] seek_command_result source={source_name} session_id={session_id} completed_at_ms={} TryChangePlaybackPositionAsync={result} requested_seconds={position:.3} applied_ticks={ticks}", now_ms());
            result
        }
        "play" | "pause" | "next" | "previous" | "seek" => {
            return Err("The active media session does not support this command".into());
        }
        _ => return Err("Unsupported music command".into()),
    };
    if !accepted {
        log::info!("[SMTC-DIAG] command_rejected source={source_name} session_id={session_id} at_ms={} command={}", now_ms(), request.command);
        log::debug!("SMTC rejected '{}' command", request.command);
        return Err("The active media session rejected the command".into());
    }
    if request.command == "seek" {
        // Publish a fresh timeline immediately so the frontend interpolation anchor
        // is reset without waiting for the player to pause.
        refresh_session(app, session, session_id, RefreshKind::Timeline);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        display_app_name, duration_from_ticks, normalize_text, position_from_ticks,
        resolve_position, resolve_seek_range, seek_target_ticks, should_update_position,
        windows_time_to_unix_ms, RefreshKind, SeekRange, TimelineSample,
    };
    use crate::music::MusicSnapshot;

    #[test]
    fn fills_missing_title_and_keeps_optional_metadata_empty() {
        assert_eq!(
            normalize_text("  ".into(), "Unknown track"),
            "Unknown track"
        );
        assert_eq!(normalize_text("  Artist  ".into(), ""), "Artist");
        assert_eq!(normalize_text("".into(), ""), "");
    }

    #[test]
    fn normalizes_timeline_and_unknown_duration() {
        assert_eq!(duration_from_ticks(0, 3_000_000_000), Some(300.0));
        assert_eq!(duration_from_ticks(0, 0), None);
        assert_eq!(position_from_ticks(25_000_000, 10_000_000), 1.5);
        assert_eq!(position_from_ticks(5, 10), 0.0);
    }

    #[test]
    fn invalid_zero_or_contradictory_max_seek_time_falls_back_to_end_time() {
        assert_eq!(
            resolve_seek_range(100, Some(500), Some(0), Some(0)),
            Ok(SeekRange {
                min_ticks: 100,
                max_ticks: 500,
            })
        );
        assert_eq!(
            resolve_seek_range(100, Some(500), Some(150), Some(700)),
            Ok(SeekRange {
                min_ticks: 150,
                max_ticks: 500,
            })
        );
    }

    #[test]
    fn seek_range_and_target_respect_nonzero_start_time() {
        let start = 50_000_000;
        let end = 305_000_000;
        let range = resolve_seek_range(start, Some(end), Some(70_000_000), Some(250_000_000))
            .unwrap();

        assert_eq!(range.min_ticks, 70_000_000);
        assert_eq!(range.max_ticks, 250_000_000);
        assert_eq!(seek_target_ticks(start, 10.0, range), 150_000_000);
        assert_eq!(seek_target_ticks(start, 0.0, range), 70_000_000);
    }

    fn anchored_snapshot(position: f64, updated_at: u64) -> MusicSnapshot {
        let mut snapshot = MusicSnapshot::default();
        snapshot.position_seconds = position;
        snapshot.position_updated_at_ms = updated_at;
        snapshot.duration_seconds = Some(240.0);
        snapshot.session_id = Some("session-1".into());
        snapshot
    }

    #[test]
    fn applies_external_seek_and_rejects_later_non_timeline_position() {
        let initial = anchored_snapshot(12.0, 100);
        let seek = resolve_position(
            &initial,
            true,
            true,
            false,
            Some(TimelineSample {
                position_seconds: 86.0,
                duration_seconds: Some(240.0),
                updated_at_ms: Some(200),
            }),
            200,
        );
        assert_eq!(seek, (86.0, Some(240.0), 200));

        // A subsequent PlaybackInfoChanged refresh may carry a stale position,
        // but it must preserve the anchor supplied by TimelinePropertiesChanged.
        let mut after_seek = anchored_snapshot(seek.0, seek.2);
        after_seek.duration_seconds = seek.1;
        let stale_timeline = resolve_position(
            &after_seek,
            true,
            true,
            false,
            Some(TimelineSample {
                position_seconds: 0.0,
                duration_seconds: Some(240.0),
                updated_at_ms: Some(150),
            }),
            250,
        );
        assert_eq!(stale_timeline, seek);

        let stale_playback = resolve_position(
            &after_seek,
            true,
            false,
            false,
            Some(TimelineSample {
                position_seconds: 0.0,
                duration_seconds: Some(240.0),
                updated_at_ms: Some(250),
            }),
            260,
        );
        assert_eq!(stale_playback, seek);
    }

    #[test]
    fn accepts_timeline_position_when_last_updated_time_is_reused() {
        let previous = anchored_snapshot(10.0, 20_000);
        let update = resolve_position(
            &previous,
            true,
            true,
            false,
            Some(TimelineSample {
                position_seconds: 74.0,
                duration_seconds: Some(240.0),
                updated_at_ms: Some(20_000),
            }),
            20_100,
        );
        assert_eq!(update, (74.0, Some(240.0), 20_000));
    }

    #[test]
    fn missing_timeline_preserves_position_and_interpolation_anchor() {
        let previous = anchored_snapshot(54.5, 12_345);
        assert_eq!(
            resolve_position(&previous, true, true, false, None, 50_000),
            (54.5, Some(240.0), 12_345)
        );
        assert_eq!(
            resolve_position(
                &previous,
                true,
                true,
                false,
                Some(TimelineSample {
                    position_seconds: f64::NAN,
                    duration_seconds: None,
                    updated_at_ms: Some(50_000),
                }),
                50_000,
            ),
            (54.5, Some(240.0), 12_345)
        );
    }

    #[test]
    fn pause_refresh_can_capture_the_final_timeline_without_replaying_playing_state() {
        assert!(!should_update_position(
            true,
            RefreshKind::Playback,
            "playing"
        ));
        assert!(should_update_position(
            true,
            RefreshKind::Playback,
            "paused"
        ));
        let mut previous = anchored_snapshot(30.0, 1_000);
        previous.playback_state = "playing".into();
        // Playing refreshes do not override the new seek anchor with stale data.
        let still_playing = resolve_position(
            &previous,
            true,
            false,
            false,
            Some(TimelineSample {
                position_seconds: 0.0,
                duration_seconds: None,
                updated_at_ms: Some(1_100),
            }),
            1_100,
        );
        assert_eq!(still_playing, (30.0, Some(240.0), 1_000));

        // A pause transition can use a valid current position to freeze playback.
        let paused = resolve_position(
            &previous,
            true,
            true,
            true,
            Some(TimelineSample {
                position_seconds: 31.25,
                duration_seconds: Some(240.0),
                updated_at_ms: Some(1_050),
            }),
            1_200,
        );
        assert_eq!(paused, (31.4, Some(240.0), 1_200));
    }

    #[test]
    fn converts_windows_timeline_timestamp_to_unix_milliseconds() {
        assert_eq!(
            windows_time_to_unix_ms(116_444_736_000_000_000 + 1_234_500_000),
            Some(123_450)
        );
        assert_eq!(windows_time_to_unix_ms(0), None);
    }

    #[test]
    fn derives_a_readable_application_name_from_smtc_id() {
        assert_eq!(display_app_name("Spotify.exe"), Some("Spotify"));
        assert_eq!(display_app_name("308046B0AF4A39CB"), Some("Firefox"));
        assert_eq!(
            display_app_name("Mozilla.Firefox_123!Firefox"),
            Some("Firefox")
        );
        assert_eq!(
            display_app_name("Microsoft.MicrosoftEdge_123!MSEDGE"),
            Some("Microsoft Edge")
        );
        assert_eq!(display_app_name("A1B2C3D4E5F60718"), None);
    }
}
