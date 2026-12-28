//! Playback position tracking, independent of Windows APIs.
//!
//! Browsers publish a timeline only when something changes, so between samples the position
//! is extrapolated from an anchor. All calls must come from a single thread, in event order.

/// How close to the metadata change a timeline discontinuity must be to belong to the new track.
const TRACK_BOUNDARY_WINDOW_MS: u64 = 5_000;
/// How long samples captured before a widget seek are ignored.
const SEEK_SETTLE_MS: u64 = 1_500;
const NEAR_START_SECONDS: f64 = 3.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TimelineSample {
    pub position_seconds: f64,
    pub duration_seconds: Option<f64>,
    pub updated_at_ms: Option<u64>,
}

#[derive(Clone, Debug)]
pub struct Progress {
    position: f64,
    anchor_ms: u64,
    duration: Option<f64>,
    playing: bool,
    rate: f64,
    observed_at_ms: u64,
    last_sample: Option<TimelineSample>,
    boundary_at_ms: Option<u64>,
    seek_at_ms: Option<u64>,
}

impl Progress {
    pub fn new(now: u64) -> Self {
        Self {
            position: 0.0,
            anchor_ms: now,
            duration: None,
            playing: false,
            rate: 1.0,
            observed_at_ms: now,
            last_sample: None,
            boundary_at_ms: None,
            seek_at_ms: None,
        }
    }

    pub fn position(&self) -> f64 {
        self.position
    }

    pub fn anchor_ms(&self) -> u64 {
        self.anchor_ms
    }

    pub fn duration(&self) -> Option<f64> {
        self.duration
    }

    pub fn rate(&self) -> f64 {
        self.rate
    }

    pub fn position_at(&self, now: u64) -> f64 {
        let elapsed = if self.playing {
            now.saturating_sub(self.anchor_ms) as f64 / 1_000.0 * self.rate
        } else {
            0.0
        };
        let position = self.position + elapsed;
        self.duration.map_or(position, |duration| position.min(duration))
    }

    /// Applies the player's current state. Safe to call repeatedly with unchanged data.
    pub fn observe(&mut self, sample: Option<TimelineSample>, playing: bool, rate: f64, now: u64) {
        let rate = if rate.is_finite() && rate > 0.0 { rate } else { 1.0 };
        let was_playing = self.playing;
        if was_playing != playing || (self.rate - rate).abs() > f64::EPSILON {
            // Re-anchor so that time spent paused never counts as playback.
            self.position = self.position_at(now);
            self.anchor_ms = now;
            self.playing = playing;
            self.rate = rate;
        }
        if let Some(sample) = sample.filter(|sample| self.is_new(sample, now)) {
            self.apply(sample, was_playing, now);
        }
        self.observed_at_ms = now;
    }

    fn is_new(&self, sample: &TimelineSample, now: u64) -> bool {
        if !sample.position_seconds.is_finite()
            || sample.position_seconds < 0.0
            || self.last_sample.as_ref() == Some(sample)
        {
            return false;
        }
        let predates_seek = self.seek_at_ms.is_some_and(|seek_at| {
            now.saturating_sub(seek_at) < SEEK_SETTLE_MS
                && sample.updated_at_ms.is_some_and(|updated_at| updated_at < seek_at)
        });
        !predates_seek
    }

    fn apply(&mut self, sample: TimelineSample, was_playing: bool, now: u64) {
        let timestamp_reused = self
            .last_sample
            .is_some_and(|last| last.updated_at_ms == sample.updated_at_ms);
        let mut captured_at = sample
            .updated_at_ms
            .filter(|updated_at| *updated_at > 0 && *updated_at <= now && !timestamp_reused)
            .unwrap_or(now);
        if self.playing && !was_playing && self.last_sample.is_some() && captured_at < self.observed_at_ms {
            // Captured while still paused; playback resumed only now.
            captured_at = now;
        }

        let jumped_to_start = sample.position_seconds < NEAR_START_SECONDS
            && self.position_at(now) > sample.position_seconds + NEAR_START_SECONDS;
        let duration_changed = match (self.duration, sample.duration_seconds) {
            (Some(old), Some(new)) => (old - new).abs() > 0.5,
            (old, new) => old.is_some() != new.is_some(),
        };
        if self.last_sample.is_some() && (jumped_to_start || duration_changed) {
            self.boundary_at_ms = Some(now);
        }

        self.position = sample.position_seconds;
        self.duration = sample.duration_seconds;
        self.anchor_ms = captured_at;
        if !self.playing {
            if was_playing {
                self.position += now.saturating_sub(captured_at) as f64 / 1_000.0 * self.rate;
                if let Some(duration) = self.duration {
                    self.position = self.position.min(duration);
                }
            }
            self.anchor_ms = now;
        }
        self.last_sample = Some(sample);
        self.seek_at_ms = None;
    }

    /// The player switched from one known track to another. The timeline may arrive on either
    /// side of the metadata, so keep it only when it has already moved to the new track.
    pub fn track_changed(&mut self, now: u64) {
        let already_moved = self
            .boundary_at_ms
            .take()
            .is_some_and(|at| now.saturating_sub(at) <= TRACK_BOUNDARY_WINDOW_MS);
        self.seek_at_ms = None;
        if !already_moved {
            self.position = 0.0;
            self.anchor_ms = now;
            self.duration = None;
        }
    }

    /// Shows an accepted widget seek at once; the player's own sample then replaces it.
    pub fn seeked(&mut self, position: f64, requested_at: u64, now: u64) {
        let already_confirmed = self.last_sample.is_some_and(|sample| {
            sample.updated_at_ms.is_some_and(|updated_at| updated_at >= requested_at)
        });
        if already_confirmed {
            return;
        }
        self.position = position.max(0.0);
        self.anchor_ms = now;
        self.seek_at_ms = Some(requested_at);
    }
}

#[cfg(test)]
mod tests {
    use super::{Progress, TimelineSample};

    fn sample(position: f64, duration: f64, updated_at: u64) -> Option<TimelineSample> {
        Some(TimelineSample {
            position_seconds: position,
            duration_seconds: (duration > 0.0).then_some(duration),
            updated_at_ms: Some(updated_at),
        })
    }

    fn playing(position: f64, duration: f64, at: u64) -> Progress {
        let mut progress = Progress::new(at);
        progress.observe(sample(position, duration, at), true, 1.0, at);
        progress
    }

    fn assert_close(actual: f64, expected: f64) {
        assert!((actual - expected).abs() < 0.01, "{actual} != {expected}");
    }

    #[test]
    fn repeated_observations_do_not_disturb_playback() {
        let mut progress = playing(10.0, 200.0, 1_000);
        for now in [2_000, 3_000, 9_000] {
            progress.observe(sample(10.0, 200.0, 1_000), true, 1.0, now);
        }
        assert_close(progress.position_at(11_000), 20.0);
        assert_eq!(progress.anchor_ms(), 1_000);
    }

    #[test]
    fn pause_duration_is_not_added_after_resume() {
        let mut progress = playing(10.0, 200.0, 1_000);
        // Only the state changes: the player sends no new timeline.
        progress.observe(sample(10.0, 200.0, 1_000), false, 1.0, 6_000);
        assert_close(progress.position_at(60_000), 15.0);
        progress.observe(sample(10.0, 200.0, 1_000), true, 1.0, 66_000);
        assert_close(progress.position_at(67_000), 16.0);
    }

    #[test]
    fn sample_captured_while_paused_starts_counting_at_resume() {
        let mut progress = playing(10.0, 200.0, 1_000);
        progress.observe(sample(15.0, 200.0, 6_000), false, 1.0, 6_000);
        progress.observe(sample(15.0, 200.0, 6_000), false, 1.0, 30_000);
        progress.observe(sample(80.0, 200.0, 20_000), true, 1.0, 31_000);
        assert_close(progress.position_at(32_000), 81.0);
    }

    #[test]
    fn external_seek_is_applied_in_both_directions() {
        let mut progress = playing(10.0, 200.0, 1_000);
        progress.observe(sample(90.0, 200.0, 5_000), true, 1.0, 5_100);
        assert_close(progress.position_at(6_000), 91.0);
        progress.observe(sample(20.0, 200.0, 7_000), true, 1.0, 7_100);
        assert_close(progress.position_at(8_000), 21.0);
    }

    /// Order recorded from YouTube Music in Firefox when pressing "next".
    #[test]
    fn youtube_music_timeline_reset_before_metadata() {
        let mut progress = playing(63.87, 213.06, 15_483);
        progress.observe(sample(0.0, 0.0, 19_549), true, 1.0, 19_580);
        assert_eq!(progress.duration(), None);
        progress.observe(sample(0.0, 0.0, 19_792), true, 1.0, 19_861);
        progress.track_changed(19_861);
        progress.observe(sample(0.0, 0.0, 20_017), true, 1.0, 20_048);
        progress.observe(sample(0.0, 232.5, 20_082), true, 1.0, 20_142);
        assert_eq!(progress.duration(), Some(232.5));
        assert_close(progress.position_at(27_578), 7.5);
    }

    #[test]
    fn late_metadata_keeps_the_new_tracks_timeline() {
        let mut progress = playing(100.0, 213.0, 1_000);
        progress.observe(sample(0.0, 180.0, 5_000), true, 1.0, 5_000);
        progress.track_changed(6_500);
        assert_eq!(progress.duration(), Some(180.0));
        assert_close(progress.position_at(7_000), 2.0);
    }

    #[test]
    fn early_metadata_never_shows_the_previous_tracks_position() {
        let mut progress = playing(100.0, 213.0, 1_000);
        progress.track_changed(5_000);
        assert_eq!(progress.duration(), None);
        progress.observe(sample(100.0, 213.0, 1_000), true, 1.0, 5_100);
        assert_close(progress.position_at(5_500), 0.5);
        progress.observe(sample(0.2, 180.0, 5_600), true, 1.0, 5_700);
        assert_eq!(progress.duration(), Some(180.0));
        assert_close(progress.position_at(6_600), 1.2);
    }

    #[test]
    fn widget_seek_ignores_older_samples_until_confirmed() {
        let mut progress = playing(10.0, 200.0, 1_000);
        progress.seeked(120.0, 5_000, 5_050);
        progress.observe(sample(13.0, 200.0, 4_900), true, 1.0, 5_100);
        assert_close(progress.position_at(6_050), 121.0);
        progress.observe(sample(120.2, 200.0, 5_300), true, 1.0, 5_400);
        assert_close(progress.position_at(6_300), 121.2);
    }

    #[test]
    fn late_seek_result_does_not_override_the_players_confirmation() {
        let mut progress = playing(10.0, 200.0, 1_000);
        progress.observe(sample(119.0, 200.0, 5_020), true, 1.0, 5_030);
        progress.seeked(120.0, 5_000, 5_050);
        assert_close(progress.position_at(6_020), 120.0);
    }

    #[test]
    fn unusable_timestamps_fall_back_to_the_observation_time() {
        let mut progress = playing(10.0, 200.0, 1_000);
        progress.observe(sample(74.0, 200.0, 1_000), true, 1.0, 9_000);
        assert_close(progress.position_at(10_000), 75.0);
        progress.observe(sample(80.0, 200.0, 99_000), true, 1.0, 12_000);
        assert_close(progress.position_at(13_000), 81.0);
    }

    #[test]
    fn position_respects_duration_and_playback_rate() {
        let mut progress = Progress::new(0);
        progress.observe(sample(10.0, 20.0, 1_000), true, 2.0, 1_000);
        assert_close(progress.position_at(3_000), 14.0);
        assert_close(progress.position_at(60_000), 20.0);
    }

    #[test]
    fn invalid_samples_are_ignored() {
        let mut progress = playing(10.0, 200.0, 1_000);
        progress.observe(sample(f64::NAN, 200.0, 2_000), true, 1.0, 2_000);
        progress.observe(None, true, 1.0, 2_500);
        assert_close(progress.position_at(3_000), 12.0);
    }
}
