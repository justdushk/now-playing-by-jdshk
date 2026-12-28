//! Remembers where the user left the widget.

use serde::{Deserialize, Serialize};
use std::{
    path::PathBuf,
    sync::mpsc::{self, Sender},
    time::Duration,
};
use tauri::{AppHandle, Manager, PhysicalPosition, WebviewWindow};

const FILE_NAME: &str = "widget-position.json";
/// Dragging reports every step; only the resting place is written.
const SAVE_DELAY: Duration = Duration::from_millis(500);
/// The part of the widget that must be on a screen for it to be draggable.
const MIN_REACHABLE: (i32, i32) = (80, 40);

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
struct Placement {
    x: i32,
    y: i32,
}

struct Area {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

struct PlacementSaver(Sender<Placement>);

/// Restores the saved position, then starts recording changes.
pub fn initialize(window: &WebviewWindow) {
    let app = window.app_handle();
    if let Some(placement) = load(app).filter(|placement| is_reachable(window, *placement)) {
        if let Err(error) = window.set_position(PhysicalPosition::new(placement.x, placement.y)) {
            log::error!("Could not restore the widget position: {error}");
        }
    }
    let (sender, receiver) = mpsc::channel::<Placement>();
    let app_for_saving = app.clone();
    std::thread::spawn(move || {
        while let Ok(mut placement) = receiver.recv() {
            while let Ok(newer) = receiver.recv_timeout(SAVE_DELAY) {
                placement = newer;
            }
            save(&app_for_saving, placement);
        }
    });
    app.manage(PlacementSaver(sender));
}

pub fn moved(app: &AppHandle, position: PhysicalPosition<i32>) {
    if let Some(saver) = app.try_state::<PlacementSaver>() {
        let _ = saver.0.send(Placement { x: position.x, y: position.y });
    }
}

/// Covers quitting right after a drag, before the delayed save.
pub fn save_now(app: &AppHandle) {
    if let Some(position) = app
        .get_webview_window("main")
        .and_then(|window| window.outer_position().ok())
    {
        save(app, Placement { x: position.x, y: position.y });
    }
}

fn path(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_local_data_dir().ok()?.join(FILE_NAME))
}

fn load(app: &AppHandle) -> Option<Placement> {
    serde_json::from_slice(&std::fs::read(path(app)?).ok()?).ok()
}

fn save(app: &AppHandle, placement: Placement) {
    let Some(path) = path(app) else {
        return;
    };
    let result = serde_json::to_vec(&placement)
        .map_err(std::io::Error::from)
        .and_then(|bytes| std::fs::write(path, bytes));
    if let Err(error) = result {
        log::error!("Could not save the widget position: {error}");
    }
}

fn is_reachable(window: &WebviewWindow, placement: Placement) -> bool {
    let (Ok(size), Ok(monitors)) = (window.outer_size(), window.available_monitors()) else {
        return false;
    };
    let widget = Area {
        x: placement.x,
        y: placement.y,
        width: size.width as i32,
        height: size.height as i32,
    };
    monitors.iter().any(|monitor| {
        let area = monitor.work_area();
        overlaps_enough(
            &widget,
            &Area {
                x: area.position.x,
                y: area.position.y,
                width: area.size.width as i32,
                height: area.size.height as i32,
            },
        )
    })
}

fn overlaps_enough(widget: &Area, screen: &Area) -> bool {
    let width = (widget.x + widget.width).min(screen.x + screen.width) - widget.x.max(screen.x);
    let height = (widget.y + widget.height).min(screen.y + screen.height) - widget.y.max(screen.y);
    width >= MIN_REACHABLE.0 && height >= MIN_REACHABLE.1
}

#[cfg(test)]
mod tests {
    use super::{Area, overlaps_enough};

    #[test]
    fn position_is_restored_only_where_the_widget_can_be_reached() {
        let screen = Area { x: 0, y: 0, width: 1920, height: 1040 };
        let left_screen = Area { x: -1280, y: 0, width: 1280, height: 1024 };
        let widget = |x, y| Area { x, y, width: 530, height: 200 };
        assert!(overlaps_enough(&widget(1390, 840), &screen));
        assert!(overlaps_enough(&widget(-100, -50), &screen));
        assert!(!overlaps_enough(&widget(1900, 500), &screen));
        assert!(!overlaps_enough(&widget(500, 1030), &screen));
        // On a second monitor that is no longer connected.
        assert!(overlaps_enough(&widget(-900, 300), &left_screen));
        assert!(!overlaps_enough(&widget(-900, 300), &screen));
    }
}
