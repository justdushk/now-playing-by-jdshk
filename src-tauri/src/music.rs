use serde::Serialize;
use std::sync::{
    Mutex,
    atomic::{AtomicU64, Ordering},
};
#[cfg(not(windows))]
use tauri::Manager;
use tauri::{AppHandle, Emitter};

pub const SNAPSHOT_EVENT: &str = "music:snapshot";

#[derive(Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MusicCommandCapabilities {
    pub play: bool,
    pub pause: bool,
    pub next: bool,
    pub previous: bool,
    pub seek: bool,
}

#[derive(Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MusicTrack {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub artwork_url: String,
    pub duration_seconds: Option<f64>,
    pub position_seconds: f64,
    pub playback_state: String,
    pub source: String,
    pub source_name: Option<String>,
    pub session_id: Option<String>,
    pub label_accent_hex: String,
    pub release_year: i32,
}

#[derive(Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MusicSnapshot {
    pub revision: u64,
    pub source_id: Option<String>,
    pub source_name: Option<String>,
    pub session_id: Option<String>,
    pub track: Option<MusicTrack>,
    pub playback_state: String,
    pub playback_rate: f64,
    pub position_seconds: f64,
    pub position_updated_at_ms: u64,
    pub duration_seconds: Option<f64>,
    pub capabilities: MusicCommandCapabilities,
    pub error: Option<String>,
}

impl Default for MusicSnapshot {
    fn default() -> Self {
        Self {
            revision: 0,
            source_id: None,
            source_name: None,
            session_id: None,
            track: None,
            playback_state: "stopped".into(),
            playback_rate: 1.0,
            position_seconds: 0.0,
            position_updated_at_ms: now_ms(),
            duration_seconds: None,
            capabilities: MusicCommandCapabilities::default(),
            error: None,
        }
    }
}

/// App-wide source manager. Adapters publish provider-neutral snapshots here;
/// the frontend subscribes to snapshots and sends commands back by source ID.
pub struct MusicSourceManager {
    snapshot: Mutex<MusicSnapshot>,
    next_session_id: AtomicU64,
}

impl Default for MusicSourceManager {
    fn default() -> Self {
        Self {
            snapshot: Mutex::new(MusicSnapshot::default()),
            next_session_id: AtomicU64::new(1),
        }
    }
}

impl MusicSourceManager {
    pub fn snapshot(&self) -> Result<MusicSnapshot, String> {
        self.snapshot
            .lock()
            .map(|snapshot| snapshot.clone())
            .map_err(|error| error.to_string())
    }

    pub fn next_session_id(&self) -> u64 {
        self.next_session_id.fetch_add(1, Ordering::Relaxed)
    }

    #[cfg(windows)]
    pub fn publish_if_changed(&self, app: &AppHandle, mut snapshot: MusicSnapshot) {
        let Ok(current) = self.snapshot() else {
            return;
        };
        snapshot.revision = current.revision;
        if snapshot.track.is_none() && current.track.is_none() {
            // An empty snapshot is stamped with the current time; that is not a change.
            snapshot.position_updated_at_ms = current.position_updated_at_ms;
        }
        if snapshot == current {
            return;
        }
        log::debug!(
            "Media snapshot: {} position={:.2} anchor={} duration={:?} track={:?}",
            snapshot.playback_state,
            snapshot.position_seconds,
            snapshot.position_updated_at_ms,
            snapshot.duration_seconds,
            snapshot.track.as_ref().map(|track| &track.title),
        );
        self.publish(app, snapshot);
    }

    pub fn publish(&self, app: &AppHandle, mut snapshot: MusicSnapshot) -> u64 {
        if let Ok(mut current) = self.snapshot.lock() {
            snapshot.revision = current.revision.saturating_add(1);
            *current = snapshot.clone();
        }
        let revision = snapshot.revision;
        if let Err(error) = app.emit(SNAPSHOT_EVENT, snapshot) {
            log::error!("Could not publish the music source snapshot: {error}");
        }
        revision
    }
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|value| value.as_millis().min(u64::MAX as u128) as u64)
        .unwrap_or_default()
}

pub fn get_snapshot(
    manager: tauri::State<'_, MusicSourceManager>,
) -> Result<MusicSnapshot, String> {
    manager.snapshot()
}

pub fn initialize(app: &AppHandle) {
    #[cfg(windows)]
    crate::smtc::initialize(app.clone());
    #[cfg(not(windows))]
    app.state::<MusicSourceManager>()
        .publish(app, MusicSnapshot::default());
}

#[cfg(test)]
mod tests {
    use super::MusicSnapshot;

    #[test]
    fn empty_source_snapshot_has_no_false_track_or_capabilities() {
        let snapshot = MusicSnapshot::default();
        assert!(snapshot.track.is_none());
        assert!(snapshot.source_id.is_none());
        assert!(snapshot.duration_seconds.is_none());
        assert!(!snapshot.capabilities.play);
        assert!(!snapshot.capabilities.seek);
    }
}
