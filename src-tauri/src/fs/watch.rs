//! Watches the files behind open tabs. Parent folders are watched non-recursively (one OS watch per
//! folder, reference counted) and events are filtered to the files we care about, then emitted to
//! the webview as `file-changed`. The workspace-wide watcher arrives in M2.

use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use parking_lot::Mutex;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};

#[derive(Default)]
struct Inner {
    files: HashSet<PathBuf>,
    dirs: HashMap<PathBuf, usize>,
}

pub struct FileWatcher {
    inner: Arc<Mutex<Inner>>,
    watcher: Mutex<Option<RecommendedWatcher>>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Changed {
    path: String,
    removed: bool,
}

/// Case-insensitive key on Windows so `C:\A.txt` and `c:\a.txt` match.
fn key(p: &Path) -> PathBuf {
    if cfg!(windows) {
        PathBuf::from(p.to_string_lossy().to_lowercase())
    } else {
        p.to_path_buf()
    }
}

impl FileWatcher {
    pub fn new(app: AppHandle) -> Self {
        let inner = Arc::new(Mutex::new(Inner::default()));
        let filter = inner.clone();
        let watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            let Ok(event) = res else { return };
            let removed = matches!(event.kind, EventKind::Remove(_));
            if !(removed || matches!(event.kind, EventKind::Modify(_) | EventKind::Create(_))) {
                return;
            }
            let files = &filter.lock().files;
            for path in event.paths {
                if files.contains(&key(&path)) {
                    let _ = app.emit(
                        "file-changed",
                        Changed {
                            path: path.to_string_lossy().into_owned(),
                            removed,
                        },
                    );
                }
            }
        })
        .ok();
        Self {
            inner,
            watcher: Mutex::new(watcher),
        }
    }

    pub fn watch(&self, path: &Path) {
        let Some(dir) = path.parent() else { return };
        let mut inner = self.inner.lock();
        if !inner.files.insert(key(path)) {
            return;
        }
        let count = inner.dirs.entry(key(dir)).or_insert(0);
        *count += 1;
        if *count == 1
            && let Some(w) = self.watcher.lock().as_mut() {
                let _ = w.watch(dir, RecursiveMode::NonRecursive);
            }
    }

    pub fn unwatch(&self, path: &Path) {
        let Some(dir) = path.parent() else { return };
        let mut inner = self.inner.lock();
        if !inner.files.remove(&key(path)) {
            return;
        }
        let dk = key(dir);
        if let Some(count) = inner.dirs.get_mut(&dk) {
            *count -= 1;
            if *count == 0 {
                inner.dirs.remove(&dk);
                if let Some(w) = self.watcher.lock().as_mut() {
                    let _ = w.unwatch(dir);
                }
            }
        }
    }
}

#[tauri::command]
pub fn watch_file(path: String, watcher: State<'_, FileWatcher>) {
    watcher.watch(Path::new(&path));
}

#[tauri::command]
pub fn unwatch_file(path: String, watcher: State<'_, FileWatcher>) {
    watcher.unwatch(Path::new(&path));
}
