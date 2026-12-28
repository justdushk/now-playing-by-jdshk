//! Carries data over from builds that used Tauri's placeholder identifier.

use std::{fs, io, path::Path};

const OLD_IDENTIFIER: &str = "com.tauri.dev";
/// Settings live in the web view's local storage, imported images in `covers`.
const DATA: [&str; 2] = ["covers", "EBWebView/Default/Local Storage"];

/// Must run before the web view starts. The old folder is left untouched.
pub fn run(identifier: &str) {
    let Some(root) = std::env::var_os("LOCALAPPDATA") else {
        return;
    };
    if let Err(error) = migrate(Path::new(&root), identifier) {
        eprintln!("Could not carry over data from the previous version: {error}");
    }
}

fn migrate(root: &Path, identifier: &str) -> io::Result<()> {
    let (old, new) = (root.join(OLD_IDENTIFIER), root.join(identifier));
    // Other apps in development share the placeholder; `covers` marks this one.
    if new.exists() || !old.join("covers").is_dir() {
        return Ok(());
    }
    // Rename at the end, so an interrupted copy is never mistaken for a finished one.
    let staging = root.join(format!("{identifier}.migrating"));
    if staging.exists() {
        fs::remove_dir_all(&staging)?;
    }
    for item in DATA {
        if old.join(item).is_dir() {
            copy_dir(&old.join(item), &staging.join(item))?;
        }
    }
    fs::rename(staging, new)
}

fn copy_dir(from: &Path, to: &Path) -> io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else if entry.file_name() != "LOCK" {
            // LOCK is an empty marker, held open while the old version runs.
            fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{OLD_IDENTIFIER, migrate};
    use std::fs;

    #[test]
    fn copies_settings_and_images_once_and_keeps_the_original() {
        let root = std::env::temp_dir().join(format!("now-playing-test-{}", std::process::id()));
        let old = root.join(OLD_IDENTIFIER);
        let storage = "EBWebView/Default/Local Storage/leveldb";
        fs::create_dir_all(old.join("covers")).unwrap();
        fs::create_dir_all(old.join(storage)).unwrap();
        fs::write(old.join("covers/a.png"), "image").unwrap();
        fs::write(old.join(storage).join("1.log"), "settings").unwrap();
        fs::write(old.join(storage).join("LOCK"), "").unwrap();

        migrate(&root, "new.app").unwrap();
        let new = root.join("new.app");
        assert_eq!(fs::read(new.join("covers/a.png")).unwrap(), b"image");
        assert_eq!(fs::read(new.join(storage).join("1.log")).unwrap(), b"settings");
        assert!(!new.join(storage).join("LOCK").exists());
        assert!(old.join("covers/a.png").exists());

        fs::write(new.join("covers/a.png"), "changed").unwrap();
        migrate(&root, "new.app").unwrap();
        assert_eq!(fs::read(new.join("covers/a.png")).unwrap(), b"changed");
        fs::remove_dir_all(root).unwrap();
    }
}
