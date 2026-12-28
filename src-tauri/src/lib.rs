#[cfg(windows)]
mod autostart;
mod migration;
mod music;
#[cfg(windows)]
mod occlusion;
#[cfg(windows)]
mod progress;
#[cfg(windows)]
mod smtc;
mod placement;
mod tray;
use tauri::{Emitter, Manager};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

const EMERGENCY_CLICK_THROUGH_ACTION: &str = "click-through-disable";
const TRAY_ACTION_EVENT: &str = "tray:action";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let emergency_shortcut = Shortcut::new(
        Some(Modifiers::CONTROL | Modifiers::ALT | Modifiers::SHIFT),
        Code::KeyI,
    );
    let handler_shortcut = emergency_shortcut.clone();
    let setup_shortcut = emergency_shortcut.clone();
    let exit_shortcut = emergency_shortcut.clone();

    let context = tauri::generate_context!();
    migration::run(&context.config().identifier);

    let app = tauri::Builder::default()
    // Must be the first plugin: a second copy only brings the running widget forward.
    .plugin(tauri_plugin_single_instance::init(|app, _, _| tray::show_widget(app)))
    .manage(tray::TrayMenuState::default())
    .manage(music::MusicSourceManager::default())
    .manage(smtc_service())
    .plugin(tauri_plugin_dialog::init())
    .plugin(
      tauri_plugin_global_shortcut::Builder::new()
        .with_handler(move |app, shortcut, event| {
          if shortcut == &handler_shortcut && event.state() == ShortcutState::Pressed {
            if let Some(widget) = app.get_webview_window("main") {
              if let Err(error) = widget.set_ignore_cursor_events(false) {
                log::error!("Emergency shortcut could not restore widget input: {error}");
              }
            }
            if let Err(error) = app.emit_to("main", TRAY_ACTION_EVENT, EMERGENCY_CLICK_THROUGH_ACTION) {
              log::error!("Emergency shortcut could not synchronize click-through state: {error}");
            }
          }
        })
        .build(),
    )
    .invoke_handler(tauri::generate_handler![
      import_custom_image,
      resolve_custom_image,
      delete_custom_image,
      initialize_tray,
      sync_tray_menu,
      apply_widget_window_options,
      get_click_through_status,
      get_music_snapshot,
      music_source_command,
      get_autostart,
      set_autostart
    ])
    .on_window_event(|window, event| {
      if window.label() == "main" {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
          api.prevent_close();
          if let Err(error) = window.hide() {
            log::error!("Could not hide the widget window: {error}");
          }
          if let Err(error) = tray::refresh_visibility_menu(window.app_handle()) {
            log::error!("Could not update the widget visibility menu item: {error}");
          }
        } else if let tauri::WindowEvent::Moved(position) = event {
          placement::moved(window.app_handle(), *position);
        } else if matches!(event, tauri::WindowEvent::Focused(true)) {
          if let Err(error) = tray::refresh_visibility_menu(window.app_handle()) {
            log::error!("Could not update the widget visibility menu item: {error}");
          }
        }
      }
    })
    .setup(move |app| {
      let registration = app.global_shortcut().register(setup_shortcut.clone());
      app.state::<tray::TrayMenuState>()
        .set_emergency_shortcut_available(registration.is_ok());
      if let Err(error) = registration {
        log::error!("Could not register Ctrl+Alt+Shift+I. Click-through will stay disabled: {error}");
      }
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .level_for("app_lib", log::LevelFilter::Debug)
            .build(),
        )?;
      }
      if let Some(widget) = app.get_webview_window("main") {
        placement::initialize(&widget);
        widget.show()?;
      }
      music::initialize(app.handle());
      Ok(())
    })
    .build(context)
    .expect("error while building tauri application");

    app.run(move |app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            placement::save_now(app_handle);
            if let Err(error) = app_handle
                .global_shortcut()
                .unregister(exit_shortcut.clone())
            {
                log::error!("Could not unregister Ctrl+Alt+Shift+I on exit: {error}");
            }
        }
    });
}

#[cfg(windows)]
fn smtc_service() -> smtc::SmtcService {
    smtc::SmtcService::default()
}
#[cfg(not(windows))]
fn smtc_service() -> NonWindowsSmtcService {
    NonWindowsSmtcService
}
#[cfg(not(windows))]
struct NonWindowsSmtcService;

#[tauri::command]
fn get_music_snapshot(
    manager: tauri::State<'_, music::MusicSourceManager>,
) -> Result<music::MusicSnapshot, String> {
    music::get_snapshot(manager)
}

#[tauri::command]
async fn music_source_command(
    app: tauri::AppHandle,
    command: String,
    position_seconds: Option<f64>,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || {
            smtc::execute_command(
                &app,
                smtc::MusicCommandRequest {
                    command,
                    position_seconds,
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = (app, command, position_seconds);
        Err("Windows SMTC is only available on Windows".into())
    }
}

#[tauri::command]
fn get_autostart() -> bool {
    #[cfg(windows)]
    return autostart::is_enabled();
    #[cfg(not(windows))]
    false
}

/// Returns the state actually in effect.
#[tauri::command]
fn set_autostart(enabled: bool) -> Result<bool, String> {
    #[cfg(windows)]
    {
        autostart::set_enabled(enabled)?;
        Ok(autostart::is_enabled())
    }
    #[cfg(not(windows))]
    {
        let _ = enabled;
        Err("Launch at startup is only available on Windows".into())
    }
}

#[tauri::command]
fn initialize_tray(
    app: tauri::AppHandle,
    state: tauri::State<'_, tray::TrayMenuState>,
    settings: tray::TraySettings,
) -> Result<(), String> {
    tray::initialize(&app, state.inner(), settings)
}

#[tauri::command]
fn sync_tray_menu(
    state: tauri::State<'_, tray::TrayMenuState>,
    settings: tray::TraySettings,
) -> Result<(), String> {
    tray::sync_menu(state.inner(), &settings)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ClickThroughStatus {
    emergency_shortcut_available: bool,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct AppliedWindowOptions {
    click_through_active: bool,
    emergency_shortcut_available: bool,
}

#[tauri::command]
fn get_click_through_status(state: tauri::State<'_, tray::TrayMenuState>) -> ClickThroughStatus {
    ClickThroughStatus {
        emergency_shortcut_available: state.emergency_shortcut_available(),
    }
}

#[tauri::command]
fn apply_widget_window_options(
    app: tauri::AppHandle,
    state: tauri::State<'_, tray::TrayMenuState>,
    always_on_top: bool,
    click_through: bool,
    pass_through: bool,
) -> Result<AppliedWindowOptions, String> {
    let widget = app
        .get_webview_window("main")
        .ok_or_else(|| "Widget window is unavailable.".to_string())?;
    let shortcut_available = state.emergency_shortcut_available();
    let effective_click_through = click_through && shortcut_available;
    widget
        .set_always_on_top(always_on_top)
        .map_err(|error| error.to_string())?;
    widget
        .set_ignore_cursor_events(effective_click_through || pass_through)
        .map_err(|error| error.to_string())?;
    Ok(AppliedWindowOptions {
        click_through_active: effective_click_through,
        emergency_shortcut_available: shortcut_available,
    })
}

const MAX_COVER_BYTES: u64 = 100 * 1024 * 1024;
const MAX_IMAGE_DIMENSION: u32 = 16_384;
const MAX_IMAGE_PIXELS: u64 = 100_000_000;
const MAX_DECODER_ALLOCATION: u64 = 512 * 1024 * 1024;
const MAX_GIF_BYTES: u64 = 20 * 1024 * 1024;
const MAX_GIF_DIMENSION: u32 = 1_200;
const MAX_GIF_FRAMES: u32 = 120;
const MAX_GIF_FRAME_PIXELS: u64 = 40_000_000;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct StoredImage {
    id: String,
    mime_type: String,
}

fn covers_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    use tauri::Manager;
    let directory = app
        .path()
        .app_local_data_dir()
        .map_err(|error| format!("Could not locate app data directory: {error}"))?
        .join("covers");
    std::fs::create_dir_all(&directory)
        .map_err(|error| format!("Could not prepare cover storage: {error}"))?;
    Ok(directory)
}

fn validated_image(
    bytes: &[u8],
) -> Result<(image::ImageFormat, &'static str, &'static str), String> {
    let format = image::guess_format(bytes)
        .map_err(|_| "The selected file is not a supported image.".to_string())?;
    let (mime, extension) = match format {
        image::ImageFormat::Png => ("image/png", "png"),
        image::ImageFormat::Jpeg => ("image/jpeg", "jpg"),
        image::ImageFormat::WebP => ("image/webp", "webp"),
        image::ImageFormat::Gif => {
            validate_gif(bytes)?;
            ("image/gif", "gif")
        }
        _ => return Err("Choose a PNG, JPG/JPEG, WebP, or GIF image.".to_string()),
    };

    if format == image::ImageFormat::Gif {
        return Ok((format, mime, extension));
    }

    let dimensions = image::ImageReader::with_format(std::io::Cursor::new(bytes), format)
        .into_dimensions()
        .map_err(|_| "The selected image is damaged or cannot be decoded.".to_string())?;
    if dimensions.0 > MAX_IMAGE_DIMENSION
        || dimensions.1 > MAX_IMAGE_DIMENSION
        || u64::from(dimensions.0) * u64::from(dimensions.1) > MAX_IMAGE_PIXELS
    {
        return Err("Image dimensions are too large (maximum 100 megapixels).".to_string());
    }

    let mut limits = image::Limits::default();
    limits.max_image_width = Some(MAX_IMAGE_DIMENSION);
    limits.max_image_height = Some(MAX_IMAGE_DIMENSION);
    limits.max_alloc = Some(MAX_DECODER_ALLOCATION);
    let mut reader = image::ImageReader::with_format(std::io::Cursor::new(bytes), format);
    reader.limits(limits);
    reader
        .decode()
        .map_err(|_| "The selected image is damaged or cannot be decoded.".to_string())?;

    Ok((format, mime, extension))
}

fn validate_gif(bytes: &[u8]) -> Result<(), String> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| validate_gif_frames(bytes)))
        .unwrap_or_else(|_| Err("The selected GIF is damaged or cannot be decoded.".to_string()))
}

fn validate_gif_frames(bytes: &[u8]) -> Result<(), String> {
    use image::{AnimationDecoder, ImageDecoder};
    use std::io::{BufReader, Cursor};

    if bytes.len() as u64 > MAX_GIF_BYTES {
        return Err("GIF files must not exceed 20 MB.".to_string());
    }

    let mut decoder = image::codecs::gif::GifDecoder::new(BufReader::new(Cursor::new(bytes)))
        .map_err(|_| "The selected GIF is damaged or cannot be decoded.".to_string())?;
    let (width, height) = decoder.dimensions();
    if width == 0 || height == 0 || width > MAX_GIF_DIMENSION || height > MAX_GIF_DIMENSION {
        return Err("GIF dimensions must not exceed 1,200 × 1,200 pixels.".to_string());
    }

    let mut limits = image::Limits::default();
    limits.max_image_width = Some(MAX_GIF_DIMENSION);
    limits.max_image_height = Some(MAX_GIF_DIMENSION);
    limits.max_alloc = Some(64 * 1024 * 1024);
    decoder
        .set_limits(limits)
        .map_err(|_| "GIF dimensions exceed the decoder's safe limits.".to_string())?;

    let pixels_per_frame = u64::from(width) * u64::from(height);
    let mut frame_count = 0_u32;
    let mut total_frame_pixels = 0_u64;
    for frame in decoder.into_frames() {
        let frame = frame.map_err(|_| "The selected GIF contains a damaged frame.".to_string())?;
        frame_count += 1;
        if frame_count > MAX_GIF_FRAMES {
            return Err("GIFs can contain no more than 120 frames.".to_string());
        }
        total_frame_pixels += pixels_per_frame;
        if total_frame_pixels > MAX_GIF_FRAME_PIXELS {
            return Err("GIF animation exceeds the 40 million decoded-pixel limit.".to_string());
        }
        if frame.buffer().width() > MAX_GIF_DIMENSION || frame.buffer().height() > MAX_GIF_DIMENSION
        {
            return Err("GIF frame dimensions must not exceed 1,200 × 1,200 pixels.".to_string());
        }
    }

    if frame_count == 0 {
        return Err("The selected GIF does not contain any image frames.".to_string());
    }
    Ok(())
}

fn validate_image_id(id: &str) -> bool {
    let Some((kind, filename)) = id.split_once('-') else {
        return false;
    };
    if kind != "cover" && kind != "vinyl" && kind != "background" {
        return false;
    }
    let Some((numeric_id, extension)) = filename.rsplit_once('.') else {
        return false;
    };
    id.len() < 100
        && numeric_id.split('-').count() == 3
        && numeric_id
            .split('-')
            .all(|part| !part.is_empty() && part.chars().all(|digit| digit.is_ascii_digit()))
        && ["png", "jpg", "webp", "gif"].contains(&extension)
}

#[tauri::command]
fn import_custom_image(
    app: tauri::AppHandle,
    source_path: String,
    kind: String,
) -> Result<StoredImage, String> {
    use std::io::Read;

    if kind != "cover" && kind != "vinyl" && kind != "background" {
        return Err("Invalid custom image type.".to_string());
    }

    let source = std::path::PathBuf::from(source_path);
    let metadata =
        std::fs::metadata(&source).map_err(|_| "Could not read the selected file.".to_string())?;
    if !metadata.is_file() || metadata.len() == 0 || metadata.len() > MAX_COVER_BYTES {
        return Err("Image files must be between 1 byte and 100 MB.".to_string());
    }

    let file = std::fs::File::open(&source)
        .map_err(|_| "Could not open the selected file.".to_string())?;
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    file.take(MAX_COVER_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Could not read the selected file.".to_string())?;
    if bytes.len() as u64 > MAX_COVER_BYTES {
        return Err("Image files must not exceed 100 MB.".to_string());
    }

    let (_, mime_type, extension) = validated_image(&bytes)?;
    static NEXT_COVER_ID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let unique = NEXT_COVER_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let timestamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| "System clock is unavailable.".to_string())?
        .as_nanos();
    let id = format!(
        "{kind}-{timestamp}-{}-{unique}.{extension}",
        std::process::id()
    );
    let destination = covers_dir(&app)?.join(&id);
    let mut output = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&destination)
        .map_err(|_| "Could not save the image in app storage.".to_string())?;
    if let Err(error) = std::io::Write::write_all(&mut output, &bytes) {
        let _ = std::fs::remove_file(&destination);
        return Err(format!("Could not save the image: {error}"));
    }

    Ok(StoredImage {
        id,
        mime_type: mime_type.to_string(),
    })
}

#[tauri::command]
fn resolve_custom_image(app: tauri::AppHandle, id: String) -> Result<Option<String>, String> {
    use std::io::Read;

    if !validate_image_id(&id) {
        return Ok(None);
    }
    let path = covers_dir(&app)?.join(&id);
    let storage = path
        .parent()
        .and_then(|directory| std::fs::canonicalize(directory).ok())
        .ok_or_else(|| "Cover storage is unavailable.".to_string())?;
    let canonical = match std::fs::canonicalize(&path) {
        Ok(canonical) if canonical.parent() == Some(storage.as_path()) => canonical,
        _ => return Ok(None),
    };
    let file_metadata = match std::fs::metadata(&canonical) {
        Ok(metadata) if metadata.is_file() && metadata.len() <= MAX_COVER_BYTES => metadata,
        _ => {
            let _ = std::fs::remove_file(&canonical);
            return Ok(None);
        }
    };
    let file = std::fs::File::open(&canonical)
        .map_err(|_| "Could not open the stored cover.".to_string())?;
    let mut bytes = Vec::with_capacity(file_metadata.len() as usize);
    file.take(MAX_COVER_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Could not read the stored cover.".to_string())?;
    if bytes.len() as u64 > MAX_COVER_BYTES {
        let _ = std::fs::remove_file(&canonical);
        return Ok(None);
    }
    if validated_image(&bytes).is_err() {
        let _ = std::fs::remove_file(&canonical);
        return Ok(None);
    }
    Ok(Some(canonical.to_string_lossy().into_owned()))
}

#[tauri::command]
fn delete_custom_image(app: tauri::AppHandle, id: String) -> Result<(), String> {
    if !validate_image_id(&id) {
        return Err("Invalid custom image identifier.".to_string());
    }
    let path = covers_dir(&app)?.join(id);
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("Could not remove the stored image: {error}")),
    }
}

#[cfg(test)]
mod image_validation_tests {
    use super::{MAX_GIF_BYTES, validate_gif, validated_image};
    use image::{Delay, Frame, ImageBuffer, ImageFormat, Rgb, Rgba};
    use std::io::Cursor;

    fn encode_gif(width: u32, height: u32, frame_count: usize) -> Vec<u8> {
        let frames = (0..frame_count).map(|index| {
            let pixels = ImageBuffer::from_pixel(width, height, Rgba([index as u8, 30, 80, 255]));
            Frame::from_parts(pixels, 0, 0, Delay::from_numer_denom_ms(40, 1))
        });
        let mut output = Cursor::new(Vec::new());
        image::codecs::gif::GifEncoder::new(&mut output)
            .encode_frames(frames)
            .expect("fixture GIF should encode");
        output.into_inner()
    }

    #[test]
    fn accepts_small_animated_gif_and_rejects_truncated_gif() {
        let gif = encode_gif(16, 12, 3);
        assert_eq!(validate_gif(&gif), Ok(()));

        let mut damaged = gif;
        damaged.pop();
        assert!(validate_gif(&damaged).is_err());
    }

    #[test]
    fn enforces_all_gif_resource_limits() {
        assert!(
            validate_gif(&vec![0; (MAX_GIF_BYTES + 1) as usize])
                .unwrap_err()
                .contains("20 MB")
        );
        assert!(
            validate_gif(&encode_gif(1_201, 1, 1))
                .unwrap_err()
                .contains("1,200")
        );
        assert!(
            validate_gif(&encode_gif(1, 1, 121))
                .unwrap_err()
                .contains("120 frames")
        );
        assert!(
            validate_gif(&encode_gif(1_200, 1_200, 28))
                .unwrap_err()
                .contains("40 million")
        );
    }

    #[test]
    fn accepts_existing_static_image_formats() {
        for (format, expected_mime) in [
            (ImageFormat::Png, "image/png"),
            (ImageFormat::Jpeg, "image/jpeg"),
            (ImageFormat::WebP, "image/webp"),
        ] {
            let image =
                image::DynamicImage::ImageRgb8(ImageBuffer::from_pixel(2, 2, Rgb([20, 40, 60])));
            let mut encoded = Cursor::new(Vec::new());
            image
                .write_to(&mut encoded, format)
                .expect("fixture image should encode");
            let (_, mime, _) = validated_image(encoded.get_ref())
                .expect("existing format should remain supported");
            assert_eq!(mime, expected_mime);
        }
    }
}
