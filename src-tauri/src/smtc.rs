use crate::music::{
    now_ms, MusicCommandCapabilities, MusicSnapshot, MusicSourceManager, MusicTrack,
};
use crate::progress::{Progress, TimelineSample};
use std::{
    hash::{Hash, Hasher},
    sync::{
        mpsc::{self, Receiver, RecvTimeoutError, Sender},
        Mutex,
    },
    time::Duration,
};
use tauri::{AppHandle, Manager};
use windows::{
    Foundation::TypedEventHandler,
    Media::Control::{
        GlobalSystemMediaTransportControlsSession as Session,
        GlobalSystemMediaTransportControlsSessionManager as SessionManager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as PlaybackStatus,
    },
    Storage::Streams::DataReader,
};

const SOURCE_ID: &str = "windows-smtc";
const MAX_ARTWORK_BYTES: u64 = 12 * 1024 * 1024;
const MAX_CACHED_COVERS: usize = 30;
/// Safety net for players that change their timeline without raising an event.
const POLL_INTERVAL: Duration = Duration::from_secs(1);

/// Everything that can change the snapshot goes through one queue, so events are handled in
/// order and none is lost while slow metadata or artwork is loading.
enum Message {
    SessionsChanged,
    PlaybackChanged { session_id: String },
    MediaChanged { session_id: String },
    MetadataLoaded { request: u64, metadata: Metadata },
    ArtworkLoaded { request: u64, path: Option<String> },
    Seeked { session_id: String, position: f64, requested_at_ms: u64 },
}

#[derive(Default)]
pub struct SmtcService {
    inner: Mutex<ServiceState>,
}

/// The part of the worker's state that commands need.
#[derive(Default)]
struct ServiceState {
    sender: Option<Sender<Message>>,
    session: Option<(Session, String)>,
}

#[derive(Clone, Debug, PartialEq)]
struct Metadata {
    title: String,
    artist: String,
    album: String,
}

struct ActiveSession {
    session: Session,
    session_id: String,
    app_id: String,
    media_token: Option<i64>,
    playback_token: Option<i64>,
    timeline_token: Option<i64>,
    progress: Progress,
    metadata: Option<Metadata>,
    artwork_path: String,
    /// The artwork still shown belongs to the previous track.
    artwork_stale: bool,
    track_number: u64,
    metadata_request: u64,
}

struct Worker {
    app: AppHandle,
    manager: SessionManager,
    sender: Sender<Message>,
    active: Option<ActiveSession>,
    next_request: u64,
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
    let (sender, receiver) = mpsc::channel();
    {
        let service = app.state::<SmtcService>();
        let Ok(mut state) = service.inner.lock() else {
            return;
        };
        if state.sender.is_some() {
            return;
        }
        state.sender = Some(sender.clone());
    }
    std::thread::spawn(move || {
        if let Err(error) = run_worker(&app, sender, receiver) {
            log::error!("Windows media sessions are unavailable: {error}");
            let mut snapshot = MusicSnapshot::default();
            snapshot.error = Some(format!("Windows media sessions are unavailable: {error}"));
            app.state::<MusicSourceManager>().publish(&app, snapshot);
        }
    });
}

fn run_worker(
    app: &AppHandle,
    sender: Sender<Message>,
    receiver: Receiver<Message>,
) -> windows::core::Result<()> {
    initialize_apartment()?;
    let manager = SessionManager::RequestAsync()?.join()?;
    let current_sender = sender.clone();
    manager.CurrentSessionChanged(&TypedEventHandler::new(move |_, _| {
        let _ = current_sender.send(Message::SessionsChanged);
        Ok(())
    }))?;
    let sessions_sender = sender.clone();
    manager.SessionsChanged(&TypedEventHandler::new(move |_, _| {
        let _ = sessions_sender.send(Message::SessionsChanged);
        Ok(())
    }))?;

    let mut worker = Worker {
        app: app.clone(),
        manager,
        sender,
        active: None,
        next_request: 0,
    };
    worker.select_session();
    loop {
        match receiver.recv_timeout(POLL_INTERVAL) {
            Ok(message) => worker.handle(message),
            Err(RecvTimeoutError::Timeout) => worker.refresh_playback(),
            Err(RecvTimeoutError::Disconnected) => return Ok(()),
        }
    }
}

fn initialize_apartment() -> windows::core::Result<()> {
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
    unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok() }
}

impl Worker {
    fn handle(&mut self, message: Message) {
        match message {
            Message::SessionsChanged => self.select_session(),
            Message::PlaybackChanged { session_id } => {
                if self.is_active(&session_id) {
                    self.refresh_playback();
                }
            }
            Message::MediaChanged { session_id } => {
                if self.is_active(&session_id) {
                    self.refresh_playback();
                    self.request_metadata();
                }
            }
            Message::MetadataLoaded { request, metadata } => {
                // Pick up a timeline that moved together with the metadata first.
                self.refresh_playback();
                if let Some(active) = self.requested(request) {
                    active.set_metadata(metadata, now_ms());
                    self.publish();
                }
            }
            Message::ArtworkLoaded { request, path } => {
                if let Some(active) = self.requested(request) {
                    match path {
                        Some(path) => active.artwork_path = path,
                        None if active.artwork_stale => active.artwork_path.clear(),
                        None => {}
                    }
                    active.artwork_stale = false;
                    self.publish();
                }
            }
            Message::Seeked { session_id, position, requested_at_ms } => {
                if self.is_active(&session_id) {
                    self.refresh_playback();
                    if let Some(active) = self.active.as_mut() {
                        active.progress.seeked(position, requested_at_ms, now_ms());
                    }
                    self.publish();
                }
            }
        }
    }

    fn is_active(&self, session_id: &str) -> bool {
        self.active
            .as_ref()
            .is_some_and(|active| active.session_id == session_id)
    }

    fn requested(&mut self, request: u64) -> Option<&mut ActiveSession> {
        self.active
            .as_mut()
            .filter(|active| active.metadata_request == request)
    }

    fn select_session(&mut self) {
        let Ok(session) = self.manager.GetCurrentSession() else {
            self.replace_active(None);
            self.publish();
            return;
        };
        if self.active.as_ref().is_some_and(|active| active.session == session) {
            self.refresh_playback();
            return;
        }
        let app_id = session
            .SourceAppUserModelId()
            .map(|id| id.to_string())
            .unwrap_or_default();
        let generation = self.app.state::<MusicSourceManager>().next_session_id();
        let session_id = format!("{app_id}:{generation}");

        let (sender, id) = (self.sender.clone(), session_id.clone());
        let media_token = session
            .MediaPropertiesChanged(&TypedEventHandler::new(move |_, _| {
                let _ = sender.send(Message::MediaChanged { session_id: id.clone() });
                Ok(())
            }))
            .ok();
        let (sender, id) = (self.sender.clone(), session_id.clone());
        let playback_token = session
            .PlaybackInfoChanged(&TypedEventHandler::new(move |_, _| {
                let _ = sender.send(Message::PlaybackChanged { session_id: id.clone() });
                Ok(())
            }))
            .ok();
        let (sender, id) = (self.sender.clone(), session_id.clone());
        let timeline_token = session
            .TimelinePropertiesChanged(&TypedEventHandler::new(move |_, _| {
                let _ = sender.send(Message::PlaybackChanged { session_id: id.clone() });
                Ok(())
            }))
            .ok();

        self.replace_active(Some(ActiveSession {
            session,
            session_id,
            app_id,
            media_token,
            playback_token,
            timeline_token,
            progress: Progress::new(now_ms()),
            metadata: None,
            artwork_path: String::new(),
            artwork_stale: false,
            track_number: 0,
            metadata_request: 0,
        }));
        self.refresh_playback();
        self.request_metadata();
    }

    fn replace_active(&mut self, next: Option<ActiveSession>) {
        if let Some(previous) = self.active.take() {
            previous.unsubscribe();
        }
        if let Ok(mut state) = self.app.state::<SmtcService>().inner.lock() {
            state.session = next
                .as_ref()
                .map(|active| (active.session.clone(), active.session_id.clone()));
        }
        self.active = next;
    }

    fn refresh_playback(&mut self) {
        let Some(active) = self.active.as_mut() else {
            return;
        };
        let (state, rate) = playback_state(&active.session);
        let sample = read_timeline(&active.session);
        active
            .progress
            .observe(sample, state == "playing", rate, now_ms());
        self.publish();
    }

    /// Loads metadata away from the queue: a slow player must not delay the timeline.
    fn request_metadata(&mut self) {
        let Some(active) = self.active.as_mut() else {
            return;
        };
        self.next_request += 1;
        let request = self.next_request;
        active.metadata_request = request;
        let (app, sender, session) = (self.app.clone(), self.sender.clone(), active.session.clone());
        std::thread::spawn(move || {
            if let Err(error) = load_metadata(&app, &session, request, &sender) {
                log::warn!("Could not read media metadata: {error}");
            }
        });
    }

    fn publish(&self) {
        let snapshot = self
            .active
            .as_ref()
            .and_then(ActiveSession::snapshot)
            .unwrap_or_default();
        self.app
            .state::<MusicSourceManager>()
            .publish_if_changed(&self.app, snapshot);
    }
}

impl ActiveSession {
    fn unsubscribe(&self) {
        if let Some(token) = self.media_token {
            let _ = self.session.RemoveMediaPropertiesChanged(token);
        }
        if let Some(token) = self.playback_token {
            let _ = self.session.RemovePlaybackInfoChanged(token);
        }
        if let Some(token) = self.timeline_token {
            let _ = self.session.RemoveTimelinePropertiesChanged(token);
        }
    }

    fn set_metadata(&mut self, metadata: Metadata, now: u64) {
        let same_track = self
            .metadata
            .as_ref()
            .is_some_and(|previous| is_same_track(previous, &metadata));
        if !same_track {
            if self.metadata.is_some() {
                self.progress.track_changed(now);
            }
            self.track_number += 1;
            self.artwork_stale = true;
        }
        self.metadata = Some(metadata);
    }

    fn snapshot(&self) -> Option<MusicSnapshot> {
        let metadata = self.metadata.as_ref()?;
        let app_name = display_app_name(&self.app_id).map(str::to_owned);
        let (state, _) = playback_state(&self.session);
        let duration = self.progress.duration();
        let position = self.progress.position();
        Some(MusicSnapshot {
            revision: 0,
            source_id: Some(SOURCE_ID.into()),
            source_name: app_name.clone(),
            session_id: Some(self.session_id.clone()),
            track: Some(MusicTrack {
                id: format!("{}:{}", self.session_id, self.track_number),
                title: metadata.title.clone(),
                artist: metadata.artist.clone(),
                album: metadata.album.clone(),
                artwork_url: self.artwork_path.clone(),
                duration_seconds: duration,
                position_seconds: position,
                playback_state: state.into(),
                source: SOURCE_ID.into(),
                source_name: app_name,
                session_id: Some(self.session_id.clone()),
                label_accent_hex: "#C7A36A".into(),
                release_year: 0,
            }),
            playback_state: state.into(),
            playback_rate: self.progress.rate(),
            position_seconds: position,
            position_updated_at_ms: self.progress.anchor_ms(),
            duration_seconds: duration,
            capabilities: capabilities(&self.session),
            error: None,
        })
    }
}

fn is_same_track(previous: &Metadata, next: &Metadata) -> bool {
    // Artist and album may arrive after the title.
    previous.title == next.title && (previous.artist == next.artist || previous.artist.is_empty())
}

fn playback_state(session: &Session) -> (&'static str, f64) {
    let Ok(playback) = session.GetPlaybackInfo() else {
        return ("stopped", 1.0);
    };
    let state = match playback.PlaybackStatus() {
        Ok(PlaybackStatus::Playing) => "playing",
        Ok(PlaybackStatus::Stopped | PlaybackStatus::Closed) | Err(_) => "stopped",
        Ok(_) => "paused",
    };
    let rate = playback
        .PlaybackRate()
        .and_then(|rate| rate.Value())
        .unwrap_or(1.0);
    // Browsers report 0 while paused, which says nothing about the speed.
    (state, if rate > 0.0 { rate } else { 1.0 })
}

fn capabilities(session: &Session) -> MusicCommandCapabilities {
    let Ok(controls) = session.GetPlaybackInfo().and_then(|info| info.Controls()) else {
        return MusicCommandCapabilities::default();
    };
    MusicCommandCapabilities {
        play: controls.IsPlayEnabled().unwrap_or(false),
        pause: controls.IsPauseEnabled().unwrap_or(false),
        next: controls.IsNextEnabled().unwrap_or(false),
        previous: controls.IsPreviousEnabled().unwrap_or(false),
        seek: controls.IsPlaybackPositionEnabled().unwrap_or(false),
    }
}

fn read_timeline(session: &Session) -> Option<TimelineSample> {
    let timeline = session.GetTimelineProperties().ok()?;
    let start = timeline.StartTime().ok()?.Duration;
    let position = timeline.Position().ok()?.Duration;
    if position < start {
        return None;
    }
    Some(TimelineSample {
        position_seconds: position_from_ticks(position, start),
        duration_seconds: timeline
            .EndTime()
            .ok()
            .and_then(|end| duration_from_ticks(start, end.Duration)),
        updated_at_ms: timeline
            .LastUpdatedTime()
            .ok()
            .and_then(|value| windows_time_to_unix_ms(value.UniversalTime)),
    })
}

fn load_metadata(
    app: &AppHandle,
    session: &Session,
    request: u64,
    sender: &Sender<Message>,
) -> windows::core::Result<()> {
    initialize_apartment()?;
    let properties = session.TryGetMediaPropertiesAsync()?.join()?;
    let text = |value: windows::core::Result<windows::core::HSTRING>| {
        normalize_text(value.map(|value| value.to_string()).unwrap_or_default(), "")
    };
    let mut artist = text(properties.Artist());
    if artist.is_empty() {
        artist = text(properties.AlbumArtist());
    }
    let metadata = Metadata {
        title: normalize_text(text(properties.Title()), "Unknown track"),
        artist,
        album: text(properties.AlbumTitle()),
    };
    let _ = sender.send(Message::MetadataLoaded { request, metadata });
    let path = save_thumbnail(app, &properties).ok();
    let _ = sender.send(Message::ArtworkLoaded { request, path });
    Ok(())
}

fn save_thumbnail(
    app: &AppHandle,
    properties: &windows::Media::Control::GlobalSystemMediaTransportControlsSessionMediaProperties,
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
    // Content-addressed: repeated events for the same cover do not touch the disk.
    let path = root.join(format!("smtc-{:016x}.{extension}", version_hasher.finish()));
    if !path.exists() {
        let temporary = path.with_extension("tmp");
        std::fs::write(&temporary, bytes).map_err(|error| error.to_string())?;
        std::fs::rename(&temporary, &path).map_err(|error| error.to_string())?;
        if let Err(error) = remove_old_covers(&root, MAX_CACHED_COVERS) {
            log::warn!("Could not clean the artwork cache: {error}");
        }
    }
    Ok(path.to_string_lossy().into_owned())
}

/// Keeps the most recently saved covers. A removed one is simply saved again when needed.
fn remove_old_covers(directory: &std::path::Path, keep: usize) -> std::io::Result<()> {
    let mut covers = Vec::new();
    for entry in std::fs::read_dir(directory)? {
        let entry = entry?;
        let metadata = entry.metadata()?;
        if metadata.is_file() && entry.file_name().to_string_lossy().starts_with("smtc-") {
            covers.push((metadata.modified()?, entry.path()));
        }
    }
    covers.sort_unstable_by(|a, b| b.cmp(a));
    for (_, path) in covers.into_iter().skip(keep) {
        std::fs::remove_file(path)?;
    }
    Ok(())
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

fn windows_time_to_unix_ms(windows_ticks: i64) -> Option<u64> {
    const WINDOWS_TO_UNIX_EPOCH_TICKS: i64 = 116_444_736_000_000_000;
    let unix_ticks = windows_ticks.checked_sub(WINDOWS_TO_UNIX_EPOCH_TICKS)?;
    (unix_ticks >= 0).then_some(unix_ticks as u64 / 10_000)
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

pub fn execute_command(app: &AppHandle, request: MusicCommandRequest) -> Result<(), String> {
    let (session, session_id, sender) = {
        let service = app.state::<SmtcService>();
        let state = service.inner.lock().map_err(|error| error.to_string())?;
        let (session, session_id) = state
            .session
            .clone()
            .ok_or_else(|| "No active Windows media session".to_string())?;
        (session, session_id, state.sender.clone())
    };
    let supported = capabilities(&session);
    let requested_at_ms = now_ms();
    let mut seek_position = None;
    let operation = match request.command.as_str() {
        "play" if supported.play => session.TryPlayAsync(),
        "pause" if supported.pause => session.TryPauseAsync(),
        "next" if supported.next => session.TrySkipNextAsync(),
        "previous" if supported.previous => session.TrySkipPreviousAsync(),
        "seek" if supported.seek => {
            let position = request
                .position_seconds
                .filter(|position| position.is_finite())
                .ok_or_else(|| "Seek position must be a finite number".to_string())?
                .max(0.0);
            let timeline = session
                .GetTimelineProperties()
                .map_err(|error| error.to_string())?;
            let ticks = |value: windows::core::Result<windows::Foundation::TimeSpan>| {
                value.ok().map(|value| value.Duration)
            };
            let start = ticks(timeline.StartTime()).unwrap_or(0);
            let range = resolve_seek_range(
                start,
                ticks(timeline.EndTime()),
                ticks(timeline.MinSeekTime()),
                ticks(timeline.MaxSeekTime()),
            )?;
            let target = seek_target_ticks(start, position, range);
            seek_position = Some(position_from_ticks(target, start));
            session.TryChangePlaybackPositionAsync(target)
        }
        "play" | "pause" | "next" | "previous" | "seek" => {
            return Err("The active media session does not support this command".into());
        }
        _ => return Err("Unsupported music command".into()),
    };
    let accepted = operation
        .and_then(|operation| operation.join())
        .map_err(|error| error.to_string())?;
    if !accepted {
        return Err("The active media session rejected the command".into());
    }
    if let (Some(position), Some(sender)) = (seek_position, sender) {
        let _ = sender.send(Message::Seeked { session_id, position, requested_at_ms });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        display_app_name, duration_from_ticks, is_same_track, normalize_text, remove_old_covers,
        position_from_ticks, resolve_seek_range, seek_target_ticks, windows_time_to_unix_ms,
        Metadata, SeekRange,
    };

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

    #[test]
    fn artwork_cache_keeps_only_the_newest_covers() {
        let root = std::env::temp_dir().join(format!("now-playing-covers-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("unrelated.txt"), "").unwrap();
        let start = std::time::SystemTime::now() - std::time::Duration::from_secs(1_000);
        for index in 0..5_u64 {
            let file = std::fs::File::create(root.join(format!("smtc-{index}.png"))).unwrap();
            file.set_modified(start + std::time::Duration::from_secs(index)).unwrap();
        }
        remove_old_covers(&root, 2).unwrap();
        let mut left: Vec<_> = std::fs::read_dir(&root)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        left.sort();
        assert_eq!(left, ["smtc-3.png", "smtc-4.png", "unrelated.txt"]);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn metadata_arriving_in_parts_is_still_the_same_track() {
        let meta = |title: &str, artist: &str, album: &str| Metadata {
            title: title.into(),
            artist: artist.into(),
            album: album.into(),
        };
        assert!(is_same_track(&meta("Song", "", ""), &meta("Song", "Artist", "")));
        assert!(is_same_track(&meta("Song", "Artist", ""), &meta("Song", "Artist", "Album")));
        assert!(!is_same_track(&meta("Song", "Artist", ""), &meta("Song", "Other", "")));
        assert!(!is_same_track(&meta("Song", "Artist", ""), &meta("Next", "Artist", "")));
    }
}
