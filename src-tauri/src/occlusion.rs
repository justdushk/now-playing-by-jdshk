//! Detects whether ordinary windows cover the widget when it is not always on top.

use windows::Win32::{
    Foundation::{HWND, RECT},
    Graphics::Dwm::{DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS, DwmGetWindowAttribute},
    UI::WindowsAndMessaging::{
        GW_HWNDPREV, GWL_EXSTYLE, GetWindow, GetWindowLongPtrW, GetWindowRect, IsIconic,
        IsWindowVisible, WS_EX_TOPMOST, WS_EX_TRANSPARENT,
    },
};

const COLUMNS: i32 = 12;
const ROWS: i32 = 6;
/// Guards against the z-order changing during the walk.
const MAX_WINDOWS: usize = 2_000;

/// True when at least half of the window is behind other windows.
///
/// Topmost windows (taskbar, menus, overlays) are ignored: raising the widget would not
/// bring it above them.
pub fn is_mostly_covered(window: *mut std::ffi::c_void) -> bool {
    let window = HWND(window);
    let mut bounds = RECT::default();
    if unsafe { GetWindowRect(window, &mut bounds) }.is_err() {
        return false;
    }
    let mut covering = Vec::new();
    let mut current = window;
    for _ in 0..MAX_WINDOWS {
        let Ok(above) = (unsafe { GetWindow(current, GW_HWNDPREV) }) else {
            break;
        };
        current = above;
        covering.extend(covering_bounds(above));
    }
    covered_share(&bounds, &covering) >= 0.5
}

fn covering_bounds(window: HWND) -> Option<RECT> {
    unsafe {
        if !IsWindowVisible(window).as_bool() || IsIconic(window).as_bool() {
            return None;
        }
        let style = GetWindowLongPtrW(window, GWL_EXSTYLE) as u32;
        if style & (WS_EX_TOPMOST.0 | WS_EX_TRANSPARENT.0) != 0 {
            return None;
        }
        // Suspended apps and windows on other virtual desktops are "visible" but cloaked.
        let mut cloaked = 0_u32;
        let _ = DwmGetWindowAttribute(
            window,
            DWMWA_CLOAKED,
            (&raw mut cloaked).cast(),
            size_of::<u32>() as u32,
        );
        if cloaked != 0 {
            return None;
        }
        let mut bounds = RECT::default();
        DwmGetWindowAttribute(
            window,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            (&raw mut bounds).cast(),
            size_of::<RECT>() as u32,
        )
        .ok()?;
        Some(bounds)
    }
}

fn covered_share(target: &RECT, covering: &[RECT]) -> f64 {
    let (width, height) = (target.right - target.left, target.bottom - target.top);
    if width <= 0 || height <= 0 {
        return 0.0;
    }
    let mut covered = 0;
    for row in 0..ROWS {
        for column in 0..COLUMNS {
            let x = target.left + width * (2 * column + 1) / (2 * COLUMNS);
            let y = target.top + height * (2 * row + 1) / (2 * ROWS);
            if covering
                .iter()
                .any(|r| x >= r.left && x < r.right && y >= r.top && y < r.bottom)
            {
                covered += 1;
            }
        }
    }
    f64::from(covered) / f64::from(ROWS * COLUMNS)
}

#[cfg(test)]
mod tests {
    use super::covered_share;
    use windows::Win32::Foundation::RECT;

    fn rect(left: i32, top: i32, right: i32, bottom: i32) -> RECT {
        RECT { left, top, right, bottom }
    }

    #[test]
    fn measures_the_covered_part_without_counting_overlaps_twice() {
        let widget = rect(100, 100, 700, 300);
        assert_eq!(covered_share(&widget, &[]), 0.0);
        assert_eq!(covered_share(&widget, &[rect(0, 0, 100, 1000)]), 0.0);
        assert_eq!(covered_share(&widget, &[rect(0, 0, 1000, 1000)]), 1.0);
        let left_half = rect(0, 0, 400, 1000);
        assert_eq!(covered_share(&widget, &[left_half, left_half]), 0.5);
        assert_eq!(covered_share(&widget, &[left_half, rect(400, 0, 900, 900)]), 1.0);
    }
}
