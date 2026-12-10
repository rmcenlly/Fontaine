//! Opening Fontaine with paths: the command line of the first launch, and the paths a second launch
//! hands over (Explorer's "Open with Fontaine", `fontaine.exe a.txt` while Fontaine is running).
//!
//! A second launch never opens a second window. `tauri-plugin-single-instance` passes its
//! arguments to the running process, which emits [`LAUNCH_EVENT`] and comes to the front; the
//! second process exits.

use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager};

pub const LAUNCH_EVENT: &str = "fontaine://launch";

/// What a set of arguments asks for: files to open as tabs, and at most one folder (the last).
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct Launch {
    pub files: Vec<String>,
    pub folder: Option<String>,
}

/// Resolves arguments against `cwd`. Flags (`-x`, `--x`) are skipped; so are paths that don't
/// exist as a folder, which are treated as files (a missing file opens and reports itself, as it
/// does for any other open).
pub fn resolve(args: impl IntoIterator<Item = impl AsRef<std::ffi::OsStr>>, cwd: &Path) -> Launch {
    let mut out = Launch::default();
    for a in args {
        let a = a.as_ref();
        let s = a.to_string_lossy();
        if s.is_empty() || s.starts_with('-') {
            continue;
        }
        // Explorer quotes paths, but a stray trailing quote can survive `"C:\dir\"` parsing.
        let p = PathBuf::from(s.trim_end_matches('"'));
        let abs = if p.is_absolute() { p } else { cwd.join(p) };
        let abs = abs.to_string_lossy().into_owned();
        if Path::new(&abs).is_dir() {
            out.folder = Some(abs);
        } else {
            out.files.push(abs);
        }
    }
    out
}

/// The first launch's own command line.
#[tauri::command]
pub fn launch_paths() -> Launch {
    resolve(std::env::args_os().skip(1), &std::env::current_dir().unwrap_or_default())
}

/// Bench, smoke and screenshot runs, and any run with an isolated profile, stay separate
/// processes: otherwise a bench launched while the user has Fontaine open would be swallowed by
/// the user's window. `FONTAINE_SINGLE_INSTANCE=1` turns it back on for an isolated profile, for
/// `scripts/test/shell.ps1`, which first checks no other Fontaine is running.
pub fn wants_single_instance() -> bool {
    if std::env::var_os("FONTAINE_SINGLE_INSTANCE").is_some_and(|v| v == "1") {
        return true;
    }
    std::env::var_os("FONTAINE_BENCH").is_none() && std::env::var_os("FONTAINE_DATA_DIR").is_none()
}

/// Hand-offs that arrive before the frontend is ready for them. Selecting several files in
/// Explorer and choosing "Open with Fontaine" starts one process per file almost at once: the first
/// becomes the window, and the rest hand over while its webview is still loading, before anything
/// listens for [`LAUNCH_EVENT`]. They wait here until the frontend calls [`launch_take_pending`]
/// (after its startup restore); from then on hand-offs are emitted directly.
pub struct PendingLaunches(std::sync::Mutex<Option<Vec<Launch>>>);

impl PendingLaunches {
    pub fn new() -> Self {
        Self(std::sync::Mutex::new(Some(Vec::new())))
    }

    /// Queues `launch` if the frontend isn't ready yet; otherwise hands it back to be emitted.
    fn queue(&self, launch: Launch) -> Option<Launch> {
        match self.0.lock().unwrap().as_mut() {
            Some(q) => {
                q.push(launch);
                None
            }
            None => Some(launch),
        }
    }

    /// Returns everything queued and switches to direct emission.
    fn take(&self) -> Vec<Launch> {
        self.0.lock().unwrap().take().unwrap_or_default()
    }
}

/// Called once by the frontend when it is listening and has restored its state.
#[tauri::command]
pub fn launch_take_pending(pending: tauri::State<'_, PendingLaunches>) -> Vec<Launch> {
    pending.take()
}

/// Called in the running process when a second launch hands over its arguments.
pub fn on_second_instance(app: &AppHandle, argv: Vec<String>, cwd: String) {
    let launch = resolve(argv.into_iter().skip(1), Path::new(&cwd));
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
    if launch == Launch::default() {
        return;
    }
    if let Some(launch) = app.state::<PendingLaunches>().queue(launch) {
        let _ = app.emit(LAUNCH_EVENT, launch);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_files_and_folders_and_skips_flags() {
        let d = std::env::temp_dir().join(format!("fontaine-launch-{}", std::process::id()));
        std::fs::create_dir_all(d.join("proj")).unwrap();
        std::fs::write(d.join("a.txt"), "").unwrap();
        let l = resolve(["--flag", "a.txt", "proj", "missing.md", ""], &d);
        assert_eq!(l.files, vec![d.join("a.txt").to_string_lossy(), d.join("missing.md").to_string_lossy()]);
        assert_eq!(l.folder.as_deref(), Some(d.join("proj").to_string_lossy().as_ref()));
    }

    #[test]
    fn keeps_absolute_paths_and_strips_a_stray_quote() {
        let d = std::env::temp_dir();
        let abs = d.join("x.txt").to_string_lossy().into_owned();
        assert_eq!(resolve([abs.clone()], Path::new("C:\\elsewhere")).files, vec![abs]);
        let dir = d.to_string_lossy().into_owned();
        assert_eq!(resolve([format!("{dir}\"")], Path::new("C:\\")).folder.as_deref(), Some(dir.as_str()));
    }

    #[test]
    fn queues_until_taken_then_passes_through() {
        let p = PendingLaunches::new();
        let l = |f: &str| Launch { files: vec![f.into()], folder: None };
        assert_eq!(p.queue(l("a")), None);
        assert_eq!(p.queue(l("b")), None);
        assert_eq!(p.take(), vec![l("a"), l("b")]);
        assert_eq!(p.queue(l("c")), Some(l("c")));
        assert_eq!(p.take(), vec![]);
    }

    #[test]
    fn the_last_folder_wins() {
        let d = std::env::temp_dir().join(format!("fontaine-launch2-{}", std::process::id()));
        std::fs::create_dir_all(d.join("one")).unwrap();
        std::fs::create_dir_all(d.join("two")).unwrap();
        assert_eq!(resolve(["one", "two"], &d).folder.as_deref(), Some(d.join("two").to_string_lossy().as_ref()));
    }
}
