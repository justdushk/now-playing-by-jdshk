use serde::Deserialize;
use std::{
    collections::HashMap,
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Wry};

const TRAY_ACTION_EVENT: &str = "tray:action";

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraySettings {
    mode: String,
    cover_mode: String,
    custom_cover_id: Option<String>,
    vinyl_texture_mode: String,
    custom_vinyl_id: Option<String>,
    widget_size: String,
    widget_scale: f64,
    vinyl_protrusion: f64,
    vinyl_position: String,
    vinyl_color: String,
    background_mode: String,
    custom_background_id: Option<String>,
    background_gradient_direction: String,
    show_inline_controls: bool,
    always_on_top: bool,
    click_through: bool,
    labels: HashMap<String, String>,
}

/// The show/hide menu item together with the action its current text promises.
struct ToggleItem {
    item: MenuItem<Wry>,
    hides: bool,
}

#[derive(Default)]
pub struct TrayMenuState {
    tray: Mutex<Option<TrayIcon<Wry>>>,
    settings: Mutex<Option<TraySettings>>,
    toggle: Mutex<Option<ToggleItem>>,
    emergency_shortcut_available: AtomicBool,
}

impl TrayMenuState {
    pub fn set_emergency_shortcut_available(&self, available: bool) {
        self.emergency_shortcut_available
            .store(available, Ordering::Release);
    }

    pub fn emergency_shortcut_available(&self) -> bool {
        self.emergency_shortcut_available.load(Ordering::Acquire)
    }
}

pub fn initialize(
    app: &AppHandle,
    state: &TrayMenuState,
    settings: TraySettings,
) -> Result<(), String> {
    *state.settings.lock().map_err(menu_error)? = Some(settings.clone());
    let mut tray = state.tray.lock().map_err(menu_error)?;
    if tray.is_none() {
        let visible = widget_on_screen(app);
        let menu = build_menu(
            app,
            &settings,
            visible,
            state.emergency_shortcut_available(),
        )?;
        let icon = app.default_window_icon().cloned().ok_or_else(|| {
            "The application icon is unavailable for the system tray.".to_string()
        })?;
        *tray = Some(TrayIconBuilder::with_id("now-playing-tray")
      .icon(icon)
      .menu(&menu)
      .tooltip(label(&settings, "Now Playing"))
      .show_menu_on_left_click(true)
      .on_tray_icon_event(|tray, event| {
        // Hovering always precedes opening the menu, so the item is current by then.
        if let TrayIconEvent::Enter { .. } = event {
          if let Err(error) = refresh_toggle_item(tray.app_handle()) {
            log::error!("Could not update the widget visibility menu item: {error}");
          }
        }
      })
      .on_menu_event(|app, event| {
        let id = event.id().as_ref();
        if id == "exit" {
          app.exit(0);
        } else if id == "toggle-widget" {
          toggle_widget_visibility(app);
        } else if id == "click-through-toggle"
          && !app.state::<TrayMenuState>().emergency_shortcut_available()
        {
          log::warn!("Click-through was not enabled because the emergency shortcut is unavailable.");
        } else if id == "settings" {
          if let Err(error) = app.emit_to("main", TRAY_ACTION_EVENT, "settings") {
            log::error!("Could not send tray Settings action to the widget: {error}");
          }
        } else if let Err(error) = app.emit_to("main", TRAY_ACTION_EVENT, id) {
          log::error!("Could not send tray action '{id}' to the widget: {error}");
        }
      })
      .build(app)
      .map_err(menu_error)?);
    }
    if let Some(icon) = tray.as_ref() {
        let visible = widget_on_screen(app);
        icon.set_menu(Some(build_menu(
            app,
            &settings,
            visible,
            state.emergency_shortcut_available(),
        )?))
        .map_err(menu_error)?;
        icon.set_tooltip(Some(label(&settings, "Now Playing")))
            .map_err(menu_error)?;
    }
    Ok(())
}

pub fn sync_menu(state: &TrayMenuState, settings: &TraySettings) -> Result<(), String> {
    *state.settings.lock().map_err(menu_error)? = Some(settings.clone());
    let tray = state.tray.lock().map_err(menu_error)?;
    if let Some(icon) = tray.as_ref() {
        let visible = widget_on_screen(icon.app_handle());
        icon.set_menu(Some(build_menu(
            icon.app_handle(),
            settings,
            visible,
            state.emergency_shortcut_available(),
        )?))
        .map_err(menu_error)?;
        icon.set_tooltip(Some(label(settings, "Now Playing")))
            .map_err(menu_error)?;
    }
    Ok(())
}

pub fn refresh_visibility_menu(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<TrayMenuState>();
    let settings = state.settings.lock().map_err(menu_error)?.clone();
    if let Some(settings) = settings {
        sync_menu(&state, &settings)?;
    }
    Ok(())
}

/// Whether the user can currently see the widget: shown and not behind other windows.
fn widget_on_screen(app: &AppHandle) -> bool {
    let Some(window) = app.get_webview_window("main") else {
        return true;
    };
    if !window.is_visible().unwrap_or(true) {
        return false;
    }
    #[cfg(windows)]
    if let Ok(handle) = window.hwnd() {
        return !crate::occlusion::is_mostly_covered(handle.0);
    }
    true
}

/// Updates only the show/hide item, so it is safe while the menu is about to open.
fn refresh_toggle_item(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<TrayMenuState>();
    let on_screen = widget_on_screen(app);
    let settings = state.settings.lock().map_err(menu_error)?.clone();
    let mut toggle = state.toggle.lock().map_err(menu_error)?;
    if let (Some(settings), Some(toggle)) = (settings, toggle.as_mut()) {
        if toggle.hides != on_screen {
            toggle
                .item
                .set_text(label(&settings, toggle_label(on_screen)))
                .map_err(menu_error)?;
            toggle.hides = on_screen;
        }
    }
    Ok(())
}

fn toggle_label(widget_on_screen: bool) -> &'static str {
    if widget_on_screen {
        "Hide Widget"
    } else {
        "Show Widget"
    }
}

fn toggle_widget_visibility(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    // Do what the menu item said, even if windows moved since the menu was opened.
    let hide = app
        .state::<TrayMenuState>()
        .toggle
        .lock()
        .ok()
        .and_then(|toggle| toggle.as_ref().map(|toggle| toggle.hides))
        .unwrap_or_else(|| widget_on_screen(app));
    if hide {
        if let Err(error) = window.hide() {
            log::error!("Could not hide the widget window: {error}");
        }
        if let Err(error) = refresh_visibility_menu(app) {
            log::error!("Could not update the widget visibility menu item: {error}");
        }
    } else {
        show_widget(app);
    }
}

/// Shows the widget in front of other windows.
pub fn show_widget(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if let Err(error) = window.show() {
        log::error!("Could not show the widget window: {error}");
    }
    if let Err(error) = window.set_focus() {
        log::error!("Could not focus the widget window: {error}");
    }
    if let Err(error) = refresh_visibility_menu(app) {
        log::error!("Could not update the widget visibility menu item: {error}");
    }
}

fn build_menu(
    app: &AppHandle,
    settings: &TraySettings,
    widget_visible: bool,
    emergency_shortcut_available: bool,
) -> Result<Menu<Wry>, String> {
    let persistent = check(
        app,
        settings,
        "mode-persistent",
        "Persistent",
        settings.mode == "persistent",
    )?;
    let notification = check(
        app,
        settings,
        "mode-notification",
        "Notification",
        settings.mode == "notification",
    )?;
    let display = Submenu::with_items(
        app,
        label(settings, "Display"),
        true,
        &[&persistent, &notification],
    )
    .map_err(menu_error)?;

    let track_cover = check(
        app,
        settings,
        "cover-track",
        "Track Cover",
        settings.cover_mode == "track",
    )?;
    let custom_cover = check_enabled(
        app,
        settings,
        "cover-custom",
        "Custom Cover",
        settings.cover_mode == "custom",
        settings.custom_cover_id.is_some(),
    )?;
    let cover = Submenu::with_items(
        app,
        label(settings, "Cover"),
        true,
        &[&track_cover, &custom_cover],
    )
    .map_err(menu_error)?;
    let default_vinyl = check(
        app,
        settings,
        "vinyl-texture-default",
        "Default Vinyl",
        settings.vinyl_texture_mode == "default",
    )?;
    let custom_vinyl = check_enabled(
        app,
        settings,
        "vinyl-texture-custom",
        "Custom Vinyl Texture",
        settings.vinyl_texture_mode == "custom",
        settings.custom_vinyl_id.is_some(),
    )?;
    let vinyl_texture = Submenu::with_items(
        app,
        label(settings, "Vinyl Texture"),
        true,
        &[&default_vinyl, &custom_vinyl],
    )
    .map_err(menu_error)?;

    let compact = check(
        app,
        settings,
        "size-compact",
        "Compact",
        settings.widget_size == "compact",
    )?;
    let standard = check(
        app,
        settings,
        "size-standard",
        "Standard",
        settings.widget_size == "standard",
    )?;
    let large = check(
        app,
        settings,
        "size-large",
        "Large",
        settings.widget_size == "large",
    )?;
    let size = Submenu::with_items(
        app,
        label(settings, "Widget Size"),
        true,
        &[&compact, &standard, &large],
    )
    .map_err(menu_error)?;
    let scales: Vec<_> = [75, 85, 100, 110, 125]
        .into_iter()
        .map(|n| {
            check(
                app,
                settings,
                &format!("scale-{n}"),
                &format!("{n}%"),
                (settings.widget_scale * 100.0).round() as i32 == n,
            )
        })
        .collect::<Result<_, _>>()?;
    let scale_refs: Vec<&dyn tauri::menu::IsMenuItem<Wry>> = scales
        .iter()
        .map(|item| item as &dyn tauri::menu::IsMenuItem<Wry>)
        .collect();
    let scale_down = MenuItem::with_id(
        app,
        "scale-decrease",
        label(settings, "Decrease"),
        true,
        None::<&str>,
    )
    .map_err(menu_error)?;
    let scale_up = MenuItem::with_id(
        app,
        "scale-increase",
        label(settings, "Increase"),
        true,
        None::<&str>,
    )
    .map_err(menu_error)?;
    let mut scale_items = scale_refs;
    scale_items.push(&scale_down);
    scale_items.push(&scale_up);
    let scale = Submenu::with_items(app, label(settings, "Widget Scale"), true, &scale_items)
        .map_err(menu_error)?;

    let protrusions: Vec<_> = [25, 40, 55, 70, 80]
        .into_iter()
        .map(|n| {
            check(
                app,
                settings,
                &format!("protrusion-{n}"),
                &format!("{n}%"),
                (settings.vinyl_protrusion * 100.0).round() as i32 == n,
            )
        })
        .collect::<Result<_, _>>()?;
    let protrusion_refs: Vec<&dyn tauri::menu::IsMenuItem<Wry>> = protrusions
        .iter()
        .map(|item| item as &dyn tauri::menu::IsMenuItem<Wry>)
        .collect();
    let protrusion_down = MenuItem::with_id(
        app,
        "protrusion-decrease",
        label(settings, "Decrease"),
        true,
        None::<&str>,
    )
    .map_err(menu_error)?;
    let protrusion_up = MenuItem::with_id(
        app,
        "protrusion-increase",
        label(settings, "Increase"),
        true,
        None::<&str>,
    )
    .map_err(menu_error)?;
    let mut protrusion_items = protrusion_refs;
    protrusion_items.push(&protrusion_down);
    protrusion_items.push(&protrusion_up);
    let protrusion = Submenu::with_items(
        app,
        label(settings, "Vinyl Protrusion"),
        true,
        &protrusion_items,
    )
    .map_err(menu_error)?;

    let left = check(
        app,
        settings,
        "vinyl-left",
        "Left of Cover",
        settings.vinyl_position == "left",
    )?;
    let right = check(
        app,
        settings,
        "vinyl-right",
        "Right of Cover",
        settings.vinyl_position == "right",
    )?;
    let position = Submenu::with_items(
        app,
        label(settings, "Vinyl Position"),
        true,
        &[&left, &right],
    )
    .map_err(menu_error)?;
    let color_defs = [
        "classic-black",
        "obsidian-smoke",
        "midnight-slate",
        "warm-amber",
        "crimson-wax",
        "bone-ivory",
    ];
    let color_labels = [
        "Classic Black",
        "Obsidian Smoke",
        "Midnight Blue",
        "Amber Wax",
        "Oxblood Red",
        "Bone Ivory",
    ];
    let colors: Vec<_> = color_defs
        .iter()
        .zip(color_labels.iter())
        .map(|(id, text)| {
            check(
                app,
                settings,
                &format!("vinyl-color-{id}"),
                text,
                settings.vinyl_color == *id,
            )
        })
        .collect::<Result<_, _>>()?;
    let color_refs: Vec<&dyn tauri::menu::IsMenuItem<Wry>> = colors
        .iter()
        .map(|item| item as &dyn tauri::menu::IsMenuItem<Wry>)
        .collect();
    let color = Submenu::with_items(app, label(settings, "Vinyl Color"), true, &color_refs)
        .map_err(menu_error)?;

    let bg_defs = [
        ("background-default", "Default", "default"),
        ("background-solid", "Solid Color", "solid"),
        ("background-gradient", "Gradient", "gradient"),
    ];
    let backgrounds: Vec<_> = bg_defs
        .iter()
        .map(|(id, text, value)| check(app, settings, id, text, settings.background_mode == *value))
        .collect::<Result<_, _>>()?;
    let background_image = check_enabled(
        app,
        settings,
        "background-image",
        "Custom Image",
        settings.background_mode == "image",
        settings.custom_background_id.is_some(),
    )?;
    let mut background_refs: Vec<&dyn tauri::menu::IsMenuItem<Wry>> = backgrounds
        .iter()
        .map(|item| item as &dyn tauri::menu::IsMenuItem<Wry>)
        .collect();
    background_refs.push(&background_image);
    let background =
        Submenu::with_items(app, label(settings, "Background"), true, &background_refs)
            .map_err(menu_error)?;
    let gradients: Vec<_> = [
        ("gradient-left-to-right", "Left to Right", "left-to-right"),
        ("gradient-top-to-bottom", "Top to Bottom", "top-to-bottom"),
        ("gradient-diagonal", "Diagonal", "diagonal"),
    ]
    .into_iter()
    .map(|(id, text, value)| {
        check(
            app,
            settings,
            id,
            text,
            settings.background_gradient_direction == value,
        )
    })
    .collect::<Result<_, _>>()?;
    let gradient_refs: Vec<&dyn tauri::menu::IsMenuItem<Wry>> = gradients
        .iter()
        .map(|item| item as &dyn tauri::menu::IsMenuItem<Wry>)
        .collect();
    let gradient = Submenu::with_items(
        app,
        label(settings, "Gradient Direction"),
        true,
        &gradient_refs,
    )
    .map_err(menu_error)?;
    let inline_controls = CheckMenuItem::with_id(
        app,
        "inline-controls",
        label(settings, "Inline Playback Controls"),
        true,
        settings.show_inline_controls,
        None::<&str>,
    )
    .map_err(menu_error)?;
    let appearance = Submenu::with_items(
        app,
        label(settings, "Appearance"),
        true,
        &[
            &cover,
            &vinyl_texture,
            &size,
            &scale,
            &protrusion,
            &position,
            &color,
            &background,
            &gradient,
            &inline_controls,
        ],
    )
    .map_err(menu_error)?;
    let separator = PredefinedMenuItem::separator(app).map_err(menu_error)?;
    let show = MenuItem::with_id(
        app,
        "toggle-widget",
        label(settings, toggle_label(widget_visible)),
        true,
        None::<&str>,
    )
    .map_err(menu_error)?;
    *app.state::<TrayMenuState>().toggle.lock().map_err(menu_error)? = Some(ToggleItem {
        item: show.clone(),
        hides: widget_visible,
    });
    let always_on_top = CheckMenuItem::with_id(
        app,
        "always-on-top-toggle",
        label(settings, "Always on Top"),
        true,
        settings.always_on_top,
        None::<&str>,
    )
    .map_err(menu_error)?;
    let click_through = CheckMenuItem::with_id(
        app,
        "click-through-toggle",
        label(settings, "Click-through"),
        emergency_shortcut_available,
        settings.click_through && emergency_shortcut_available,
        None::<&str>,
    )
    .map_err(menu_error)?;
    let settings_item = MenuItem::with_id(
        app,
        "settings",
        label(settings, "Settings…"),
        true,
        None::<&str>,
    )
    .map_err(menu_error)?;
    let exit = MenuItem::with_id(app, "exit", label(settings, "Exit"), true, None::<&str>)
        .map_err(menu_error)?;
    Menu::with_items(
        app,
        &[
            &display,
            &show,
            &always_on_top,
            &click_through,
            &appearance,
            &separator,
            &settings_item,
            &exit,
        ],
    )
    .map_err(menu_error)
}

fn check(
    app: &AppHandle,
    settings: &TraySettings,
    id: &str,
    text: &str,
    checked: bool,
) -> Result<CheckMenuItem<Wry>, String> {
    check_enabled(app, settings, id, text, checked, true)
}
fn check_enabled(
    app: &AppHandle,
    settings: &TraySettings,
    id: &str,
    text: &str,
    checked: bool,
    enabled: bool,
) -> Result<CheckMenuItem<Wry>, String> {
    CheckMenuItem::with_id(
        app,
        id,
        label(settings, text),
        enabled,
        checked,
        None::<&str>,
    )
    .map_err(menu_error)
}
fn label<'a>(settings: &'a TraySettings, key: &'a str) -> &'a str {
    settings.labels.get(key).map(String::as_str).unwrap_or(key)
}
fn menu_error(error: impl std::fmt::Display) -> String {
    error.to_string()
}
