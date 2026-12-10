//! Explorer file operations. Deletes go to the Recycle Bin by default; nothing here overwrites an
//! existing path unless it is a case-only rename of the same entry on Windows.

use std::path::{Path, PathBuf};

fn err(p: &Path, e: std::io::Error) -> String {
    format!("{}: {e}", p.display())
}

fn same_entry(a: &Path, b: &Path) -> bool {
    if cfg!(windows) {
        a.to_string_lossy().to_lowercase() == b.to_string_lossy().to_lowercase()
    } else {
        a == b
    }
}

pub fn create_file_sync(path: &Path) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| err(parent, e))?;
    }
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map(|_| ())
        .map_err(|e| err(path, e))
}

pub fn create_dir_sync(path: &Path) -> Result<(), String> {
    if path.exists() {
        return Err(format!("{} already exists", path.display()));
    }
    std::fs::create_dir_all(path).map_err(|e| err(path, e))
}

/// Rename or move. Refuses to replace an existing entry (except a case-only rename on Windows).
pub fn rename_sync(from: &Path, to: &Path) -> Result<(), String> {
    if !from.exists() {
        return Err(format!("{} no longer exists", from.display()));
    }
    if to.exists() && !same_entry(from, to) {
        return Err(format!("{} already exists", to.display()));
    }
    if to.starts_with(from) && !same_entry(from, to) {
        return Err("Can't move a folder into itself".into());
    }
    if let Some(parent) = to.parent() {
        std::fs::create_dir_all(parent).map_err(|e| err(parent, e))?;
    }
    std::fs::rename(from, to).map_err(|e| err(from, e))
}

pub fn delete_sync(paths: &[PathBuf], permanent: bool) -> Result<(), String> {
    if permanent {
        for p in paths {
            let r = if p.is_dir() {
                std::fs::remove_dir_all(p)
            } else {
                std::fs::remove_file(p)
            };
            r.map_err(|e| err(p, e))?;
        }
        Ok(())
    } else {
        trash::delete_all(paths).map_err(|e| format!("Couldn't move to the Recycle Bin: {e}"))
    }
}

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn create_file(path: String) -> Result<(), String> {
    blocking(move || create_file_sync(Path::new(&path))).await
}

#[tauri::command]
pub async fn create_dir(path: String) -> Result<(), String> {
    blocking(move || create_dir_sync(Path::new(&path))).await
}

#[tauri::command]
pub async fn rename_path(from: String, to: String) -> Result<(), String> {
    blocking(move || rename_sync(Path::new(&from), Path::new(&to))).await
}

#[tauri::command]
pub async fn delete_paths(paths: Vec<String>, permanent: bool) -> Result<(), String> {
    blocking(move || {
        delete_sync(
            &paths.into_iter().map(PathBuf::from).collect::<Vec<_>>(),
            permanent,
        )
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::tempdir::TempDir;

    #[test]
    fn create_rename_delete() {
        let t = TempDir::new();
        let a = t.path().join("dir/a.txt");
        create_file_sync(&a).unwrap();
        assert!(create_file_sync(&a).is_err(), "create must not overwrite");
        let b = t.path().join("dir/b.txt");
        std::fs::write(&b, "keep").unwrap();
        assert!(rename_sync(&a, &b).is_err(), "rename must not overwrite");
        assert_eq!(std::fs::read_to_string(&b).unwrap(), "keep");
        let moved = t.path().join("other/a.txt");
        rename_sync(&a, &moved).unwrap();
        assert!(moved.exists() && !a.exists());
        assert!(rename_sync(&t.path().join("dir"), &t.path().join("dir/sub")).is_err());
        delete_sync(&[t.path().join("other")], true).unwrap();
        assert!(!t.path().join("other").exists());
    }

    #[cfg(windows)]
    #[test]
    fn case_only_rename_is_allowed() {
        let t = TempDir::new();
        let a = t.path().join("readme.md");
        create_file_sync(&a).unwrap();
        rename_sync(&a, &t.path().join("README.md")).unwrap();
        let names: Vec<String> = std::fs::read_dir(t.path())
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec!["README.md"]);
    }
}
