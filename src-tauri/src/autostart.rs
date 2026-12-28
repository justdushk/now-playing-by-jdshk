//! Per-user launch at Windows sign-in. The registry is the only source of truth, so changes
//! made in Task Manager or by the uninstaller are always reflected.

use windows_registry::CURRENT_USER;

const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
/// Task Manager records entries the user switched off here.
const APPROVED_KEY: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
/// The installer's uninstaller removes the value with the product name.
const VALUE_NAME: &str = "Now Playing";

pub fn is_enabled() -> bool {
    let Ok(expected) = command() else {
        return false;
    };
    let registered = CURRENT_USER
        .open(RUN_KEY)
        .and_then(|key| key.get_string(VALUE_NAME))
        .is_ok_and(|value| value.eq_ignore_ascii_case(&expected));
    registered && !disabled_in_task_manager()
}

pub fn set_enabled(enabled: bool) -> Result<(), String> {
    let key = CURRENT_USER.create(RUN_KEY).map_err(|error| error.to_string())?;
    if enabled {
        key.set_string(VALUE_NAME, command()?)
            .map_err(|error| error.to_string())?;
        if disabled_in_task_manager() {
            CURRENT_USER
                .create(APPROVED_KEY)
                .and_then(|key| key.remove_value(VALUE_NAME))
                .map_err(|error| error.to_string())?;
        }
        Ok(())
    } else if key.get_string(VALUE_NAME).is_ok() {
        key.remove_value(VALUE_NAME).map_err(|error| error.to_string())
    } else {
        Ok(())
    }
}

fn command() -> Result<String, String> {
    let path = std::env::current_exe().map_err(|error| error.to_string())?;
    Ok(format!("\"{}\"", path.display()))
}

fn disabled_in_task_manager() -> bool {
    CURRENT_USER
        .open(APPROVED_KEY)
        .and_then(|key| key.get_value(VALUE_NAME))
        .is_ok_and(|value| value.first().is_some_and(|flag| flag & 1 == 1))
}
