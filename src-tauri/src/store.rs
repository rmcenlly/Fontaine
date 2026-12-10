//! Small named text files in the app data folder, grouped by kind: untitled notes, hot-exit
//! backups of unsaved edits, and sessions. Writes are atomic (temp file + rename), so a crash or
//! power cut mid-write never leaves a truncated note or backup behind.
//!
//! The frontend owns every format; Rust only stores text under `<data>/<kind>/<name>`.

use crate::state::{write_atomic, DataDir};
use std::path::PathBuf;

/// The kinds of store, each its own folder.
const KINDS: &[&str] = &["notes", "backups", "sessions"];

fn path_for(dir: &DataDir, kind: &str, name: &str) -> Result<PathBuf, String> {
    if !KINDS.contains(&kind) {
        return Err(format!("Unknown store '{kind}'"));
    }
    let ok = !name.is_empty()
        && name.len() <= 96
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        && !name.starts_with('.')
        && !name.contains("..");
    if !ok {
        return Err(format!("Invalid name '{name}'"));
    }
    Ok(dir.0.join(kind).join(name))
}

pub fn read(dir: &DataDir, kind: &str, name: &str) -> Result<Option<String>, String> {
    match std::fs::read(path_for(dir, kind, name)?) {
        Ok(bytes) => Ok(Some(String::from_utf8_lossy(&bytes).into_owned())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

pub fn write(dir: &DataDir, kind: &str, name: &str, text: &str) -> Result<(), String> {
    let p = path_for(dir, kind, name)?;
    std::fs::create_dir_all(p.parent().unwrap()).map_err(|e| e.to_string())?;
    write_atomic(&p, text.as_bytes()).map_err(|e| e.to_string())
}

pub fn delete(dir: &DataDir, kind: &str, name: &str) -> Result<(), String> {
    match std::fs::remove_file(path_for(dir, kind, name)?) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// Names in a store, sorted. Temp files from an interrupted write are skipped.
pub fn list(dir: &DataDir, kind: &str) -> Result<Vec<String>, String> {
    path_for(dir, kind, "x")?;
    let mut names: Vec<String> = std::fs::read_dir(dir.0.join(kind))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| !n.ends_with(".tmp"))
        .collect();
    names.sort();
    Ok(names)
}

#[tauri::command]
pub fn store_read(kind: String, name: String, dir: tauri::State<'_, DataDir>) -> Result<Option<String>, String> {
    read(&dir, &kind, &name)
}

#[tauri::command]
pub fn store_write(kind: String, name: String, text: String, dir: tauri::State<'_, DataDir>) -> Result<(), String> {
    write(&dir, &kind, &name, &text)
}

#[tauri::command]
pub fn store_delete(kind: String, name: String, dir: tauri::State<'_, DataDir>) -> Result<(), String> {
    delete(&dir, &kind, &name)
}

#[tauri::command]
pub fn store_list(kind: String, dir: tauri::State<'_, DataDir>) -> Result<Vec<String>, String> {
    list(&dir, &kind)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn data(name: &str) -> DataDir {
        let d = std::env::temp_dir().join(format!("fontaine-store-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        DataDir(d)
    }

    #[test]
    fn round_trips_lists_and_deletes() {
        let d = data("rt");
        assert_eq!(read(&d, "notes", "a.txt").unwrap(), None);
        write(&d, "notes", "b.txt", "two\r\nlines é").unwrap();
        write(&d, "notes", "a.txt", "one").unwrap();
        assert_eq!(read(&d, "notes", "b.txt").unwrap().as_deref(), Some("two\r\nlines é"));
        assert_eq!(list(&d, "notes").unwrap(), vec!["a.txt", "b.txt"]);
        delete(&d, "notes", "a.txt").unwrap();
        delete(&d, "notes", "a.txt").unwrap(); // deleting twice is fine
        assert_eq!(list(&d, "notes").unwrap(), vec!["b.txt"]);
        assert_eq!(list(&d, "sessions").unwrap(), Vec::<String>::new());
    }

    #[test]
    fn rejects_unknown_kinds_and_unsafe_names() {
        let d = data("bad");
        assert!(write(&d, "elsewhere", "a", "x").is_err());
        for name in ["", "../x", "a/b", "a\\b", ".hidden", "a..b", "con:"] {
            assert!(write(&d, "notes", name, "x").is_err(), "{name:?} accepted");
        }
    }
}
