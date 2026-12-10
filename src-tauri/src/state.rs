//! App state persistence: a JSON document in the app data folder, written atomically.
//! The frontend owns the schema; Rust only stores it. Sessions (M4) will live beside it.

use std::path::PathBuf;
use tauri::{AppHandle, Manager};

pub struct DataDir(pub PathBuf);

impl DataDir {
    /// `FONTAINE_DATA_DIR` overrides the location (benchmarks and tests use an isolated profile).
    pub fn resolve(app: &AppHandle) -> Self {
        let dir = std::env::var_os("FONTAINE_DATA_DIR")
            .map(PathBuf::from)
            .or_else(|| app.path().app_data_dir().ok())
            .unwrap_or_else(|| std::env::temp_dir().join("fontaine"));
        let _ = std::fs::create_dir_all(&dir);
        Self(dir)
    }

    fn file(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}

/// Writes via a temp file + rename so a crash mid-write never leaves a truncated state file.
pub fn write_atomic(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, bytes)?;
    std::fs::rename(&tmp, path)
}

fn valid_name(name: &str) -> Result<(), String> {
    let ok = !name.is_empty()
        && name.len() <= 64
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        && !name.contains("..");
    if ok {
        Ok(())
    } else {
        Err(format!("Invalid state name '{name}'"))
    }
}

/// Loads `<name>.json` (e.g. "state", "settings", "colors"). Returns `null` when absent.
#[tauri::command]
pub fn load_json(
    name: String,
    dir: tauri::State<'_, DataDir>,
) -> Result<serde_json::Value, String> {
    valid_name(&name)?;
    match std::fs::read(dir.file(&format!("{name}.json"))) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null)),
        Err(_) => Ok(serde_json::Value::Null),
    }
}

#[tauri::command]
pub fn save_json(
    name: String,
    value: serde_json::Value,
    dir: tauri::State<'_, DataDir>,
) -> Result<(), String> {
    valid_name(&name)?;
    let bytes = serde_json::to_vec_pretty(&value).map_err(|e| e.to_string())?;
    write_atomic(&dir.file(&format!("{name}.json")), &bytes).map_err(|e| e.to_string())
}

/// Path of a data file, so the UI can open `colors.json` / `settings.json` in a tab for editing.
#[tauri::command]
pub fn data_file_path(name: String, dir: tauri::State<'_, DataDir>) -> Result<String, String> {
    valid_name(&name)?;
    Ok(dir.file(&name).to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_restricted() {
        assert!(valid_name("state").is_ok());
        assert!(valid_name("colors.json").is_ok());
        assert!(valid_name("../evil").is_err());
        assert!(valid_name("a/b").is_err());
        assert!(valid_name("").is_err());
    }

    #[test]
    fn atomic_write_replaces() {
        let p = std::env::temp_dir().join(format!("fontaine-state-{}.json", std::process::id()));
        write_atomic(&p, b"1").unwrap();
        write_atomic(&p, b"2").unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), b"2");
        std::fs::remove_file(&p).ok();
    }
}
