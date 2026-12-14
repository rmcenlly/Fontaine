//! The open folder. Opening a workspace starts three things:
//! - a parallel walk (ripgrep's `ignore` crate, so `.gitignore`, `.ignore` and `.git/info/exclude`
//!   are respected) that fills the file index Acquire matches against;
//! - a recursive watcher that keeps the index current and tells the explorer what changed;
//! - lazy directory listing for the explorer (`list_dir`), which marks ignored entries instead of
//!   hiding them, as VS Code does.
//!
//! When the walk finishes, small text files are loaded into `cache` for Inquire (see cache.rs).
//!
//! Index paths are stored relative to the root with `/` separators.

pub mod cache;
pub mod ops;

use crate::jobs::CancelToken;
use cache::ContentCache;
use ignore::gitignore::{Gitignore, GitignoreBuilder};
use ignore::{WalkBuilder, WalkState};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use nucleo_matcher::Utf32String;
use parking_lot::RwLock;
use serde::Serialize;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::mpsc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, State};

/// The file index. `files` is what Acquire scans; `set` gives O(1) membership for watcher updates.
#[derive(Default)]
pub struct Index {
    pub files: Vec<Utf32String>,
    set: HashSet<Box<str>>,
    pub complete: bool,
}

impl Index {
    pub fn contains(&self, rel: &str) -> bool {
        self.set.contains(rel)
    }

    fn add(&mut self, rel: &str) {
        if self.set.insert(rel.into()) {
            self.files.push(Utf32String::from(rel));
        }
    }

    #[cfg(test)]
    pub fn add_for_test(&mut self, rel: &str) {
        self.add(rel);
    }

    /// Removes `rels` and everything below them (a removed folder takes its files with it).
    fn remove_many(&mut self, rels: &HashSet<String>) {
        if rels.is_empty() {
            return;
        }
        let gone = |p: &str| {
            rels.contains(p)
                || rels.iter().any(|r| {
                    p.len() > r.len() && p.starts_with(r.as_str()) && p.as_bytes()[r.len()] == b'/'
                })
        };
        let before = self.files.len();
        self.files.retain(|f| !gone(&f.to_string()));
        if self.files.len() != before {
            self.set.retain(|p| !gone(p));
        }
    }
}

pub struct Ws {
    pub root: PathBuf,
    pub index: Arc<RwLock<Index>>,
    pub cache: Arc<ContentCache>,
    cancel: CancelToken,
    _watcher: Option<RecommendedWatcher>,
}

impl Drop for Ws {
    fn drop(&mut self) {
        self.cancel.cancel();
    }
}

#[derive(Default)]
pub struct Workspace {
    pub current: RwLock<Option<Ws>>,
}

impl Workspace {
    /// Root and index of the open workspace, if any.
    pub fn snapshot(&self) -> Option<(PathBuf, Arc<RwLock<Index>>)> {
        self.current
            .read()
            .as_ref()
            .map(|w| (w.root.clone(), w.index.clone()))
    }

    /// The open workspace's file-content cache, if any.
    pub fn cache(&self) -> Option<Arc<ContentCache>> {
        self.current.read().as_ref().map(|w| w.cache.clone())
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceInfo {
    pub root: String,
    pub name: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct IndexProgress {
    root: String,
    count: usize,
    done: bool,
    elapsed_ms: u64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct WorkspaceChanged {
    root: String,
    /// Relative paths (with `/`) of everything created, removed, renamed or modified.
    paths: Vec<String>,
}

pub fn rel_path(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    let s = rel.to_string_lossy();
    if s.is_empty() {
        return None;
    }
    Some(if cfg!(windows) {
        s.replace('\\', "/")
    } else {
        s.into_owned()
    })
}

fn in_git_dir(rel: &str) -> bool {
    rel == ".git" || rel.starts_with(".git/")
}

/// What the user's settings leave out of the workspace: `.gitignore` rules (`filesUseGitignore`)
/// and their own patterns (`filesExclude`, gitignore syntax, matched from the workspace root).
#[derive(Clone)]
struct Filters {
    gitignore: bool,
    exclude: Vec<String>,
    root: Option<PathBuf>,
}

static FILTERS: RwLock<Filters> = RwLock::new(Filters {
    gitignore: true,
    exclude: Vec::new(),
    root: None,
});

/// Sets the filters for the next walk. The frontend reopens the folder after a change.
#[tauri::command]
pub fn set_workspace_filters(gitignore: bool, exclude: Vec<String>) {
    let mut f = FILTERS.write();
    f.gitignore = gitignore;
    f.exclude = exclude.into_iter().map(|p| p.trim().replace('\\', "/")).filter(|p| !p.is_empty() && !p.starts_with('#')).collect();
}

/// The user's exclude patterns as a matcher rooted at the workspace (or `fallback`).
fn exclude_matcher(f: &Filters, fallback: &Path) -> Gitignore {
    if f.exclude.is_empty() {
        return Gitignore::empty();
    }
    let mut b = GitignoreBuilder::new(f.root.as_deref().unwrap_or(fallback));
    for p in &f.exclude {
        let _ = b.add_line(None, p);
    }
    b.build().unwrap_or_else(|_| Gitignore::empty())
}

/// Walks go top-down and prune excluded folders, so only the entry itself needs matching. A path
/// outside the matcher's root (the `ignore` crate panics on those) is matched by its name alone.
fn excluded(m: &Gitignore, path: &Path, is_dir: bool) -> bool {
    if m.is_empty() {
        return false;
    }
    match path.strip_prefix(m.path()) {
        Ok(rel) => m.matched(rel, is_dir).is_ignore(),
        Err(_) => path.file_name().is_some_and(|n| m.matched(Path::new(n), is_dir).is_ignore()),
    }
}

/// The walker every workspace scan uses, so Acquire, Inquire and the explorer agree on what is
/// ignored. Hidden files are included (VS Code shows dotfiles); `.git` itself is skipped.
pub fn walker(root: &Path) -> WalkBuilder {
    let f = FILTERS.read().clone();
    walker_with(root, &f)
}

fn walker_with(root: &Path, f: &Filters) -> WalkBuilder {
    let gitignore = f.gitignore;
    let ex = exclude_matcher(f, root);
    let mut b = WalkBuilder::new(root);
    b.hidden(false)
        .git_ignore(gitignore)
        .git_global(gitignore)
        .git_exclude(gitignore)
        .ignore(gitignore)
        .parents(true)
        .require_git(false)
        .follow_links(false)
        .filter_entry(move |e| e.file_name() != ".git" && !excluded(&ex, e.path(), e.file_type().is_some_and(|t| t.is_dir())));
    b
}

/// Root-level ignore rules, used to filter live watcher additions without re-walking. Nested
/// `.gitignore` files are not consulted here; the next full walk (reopen) corrects any drift.
/// The user's exclude patterns are added as more lines.
fn root_ignore(root: &Path) -> Gitignore {
    let mut b = GitignoreBuilder::new(root);
    let f = FILTERS.read();
    for p in &f.exclude {
        let _ = b.add_line(None, p);
    }
    if !f.gitignore {
        return b.build().unwrap_or_else(|_| Gitignore::empty());
    }
    b.add(root.join(".gitignore"));
    b.add(root.join(".ignore"));
    b.add(root.join(".git").join("info").join("exclude"));
    b.build().unwrap_or_else(|_| Gitignore::empty())
}

fn index_walk(app: AppHandle, root: PathBuf, index: Arc<RwLock<Index>>, cache: Arc<ContentCache>, cancel: CancelToken) {
    let started = Instant::now();
    let root_s = root.to_string_lossy().into_owned();
    let (tx, rx) = mpsc::channel::<Vec<String>>();
    let walk_root = root.clone();
    let walk_cancel = cancel.clone();
    let walker_thread = std::thread::spawn(move || {
        let threads = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4)
            .min(8);
        walker(&walk_root)
            .threads(threads)
            .build_parallel()
            .run(|| {
                let root = walk_root.clone();
                let cancel = walk_cancel.clone();
                // Each worker sends full batches as it goes; the remainder is flushed when the worker's
                // closure is dropped at the end of the walk.
                struct Batch(mpsc::Sender<Vec<String>>, Vec<String>);
                impl Drop for Batch {
                    fn drop(&mut self) {
                        if !self.1.is_empty() {
                            let _ = self.0.send(std::mem::take(&mut self.1));
                        }
                    }
                }
                let mut batch = Batch(tx.clone(), Vec::with_capacity(256));
                Box::new(move |entry| {
                    if cancel.is_cancelled() {
                        return WalkState::Quit;
                    }
                    let Ok(entry) = entry else {
                        return WalkState::Continue;
                    };
                    if entry.file_type().is_some_and(|t| t.is_file())
                        && let Some(rel) = rel_path(&root, entry.path()) {
                            batch.1.push(rel);
                            if batch.1.len() >= 256 {
                                let full = std::mem::replace(&mut batch.1, Vec::with_capacity(256));
                                let _ = batch.0.send(full);
                            }
                        }
                    WalkState::Continue
                })
            });
    });

    let mut last_emit = Instant::now();
    let mut pending: Vec<String> = Vec::new();
    loop {
        match rx.recv_timeout(Duration::from_millis(50)) {
            Ok(batch) => pending.extend(batch),
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
        if !pending.is_empty()
            && (pending.len() >= 2048 || last_emit.elapsed() >= Duration::from_millis(100))
        {
            let mut idx = index.write();
            for p in pending.drain(..) {
                idx.add(&p);
            }
            let count = idx.files.len();
            drop(idx);
            let _ = app.emit(
                "workspace-index",
                IndexProgress {
                    root: root_s.clone(),
                    count,
                    done: false,
                    elapsed_ms: started.elapsed().as_millis() as u64,
                },
            );
            last_emit = Instant::now();
        }
    }
    let _ = walker_thread.join();
    if cancel.is_cancelled() {
        return;
    }
    let mut idx = index.write();
    for p in pending.drain(..) {
        idx.add(&p);
    }
    idx.complete = true;
    let count = idx.files.len();
    let files: Vec<String> = idx.files.iter().map(|f| f.to_string()).collect();
    drop(idx);
    let _ = app.emit(
        "workspace-index",
        IndexProgress {
            root: root_s,
            count,
            done: true,
            elapsed_ms: started.elapsed().as_millis() as u64,
        },
    );
    // Same thread, after the index is announced: Inquire already works (from disk) meanwhile.
    cache.fill(&root, &files, &cancel);
}

/// Watches the whole tree. Events are coalesced for 75 ms, applied to the index and emitted as
/// one `workspace-changed` message, so a `git checkout` of thousands of files is one update.
fn start_watcher(
    app: AppHandle,
    root: PathBuf,
    index: Arc<RwLock<Index>>,
    cache: Arc<ContentCache>,
    cancel: CancelToken,
) -> Option<RecommendedWatcher> {
    let (tx, rx) = mpsc::channel::<notify::Event>();
    let cb_root = root.clone();
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        // The cache is invalidated here, not after the 75 ms coalescing below, so a search right
        // after a save never sees the old text. An error (such as a buffer overflow) or a rescan
        // request means events were lost: drop everything.
        match res {
            Ok(e) => {
                if e.need_rescan() {
                    cache.clear();
                } else {
                    let rels: Vec<String> = e.paths.iter().filter_map(|p| rel_path(&cb_root, p)).collect();
                    cache.invalidate(rels.iter().map(String::as_str));
                }
                let _ = tx.send(e);
            }
            Err(_) => cache.clear(),
        }
    })
    .ok()?;
    watcher.watch(&root, RecursiveMode::Recursive).ok()?;
    std::thread::spawn(move || {
        let ignore = root_ignore(&root);
        let root_s = root.to_string_lossy().into_owned();
        while let Ok(first) = rx.recv() {
            if cancel.is_cancelled() {
                return;
            }
            let mut paths: Vec<PathBuf> = first.paths;
            let deadline = Instant::now() + Duration::from_millis(75);
            while let Some(left) = deadline.checked_duration_since(Instant::now()) {
                match rx.recv_timeout(left) {
                    Ok(e) => paths.extend(e.paths),
                    Err(_) => break,
                }
            }
            let mut seen = HashSet::new();
            let mut changed = Vec::new();
            let mut removed = HashSet::new();
            let mut added = Vec::new();
            for p in paths {
                let Some(rel) = rel_path(&root, &p) else {
                    continue;
                };
                if !seen.insert(rel.clone()) {
                    continue;
                }
                if in_git_dir(&rel) {
                    // Only HEAD matters (branch switches); it never enters the index.
                    if rel == ".git/HEAD" {
                        changed.push(rel);
                    }
                    continue;
                }
                match std::fs::metadata(&p) {
                    Ok(md) if md.is_file() => {
                        if !ignore.matched_path_or_any_parents(&rel, false).is_ignore() {
                            added.push(rel.clone());
                        }
                    }
                    Ok(md) if md.is_dir() => {
                        // A folder appeared (created, moved in, renamed): index what is inside.
                        if !ignore.matched_path_or_any_parents(&rel, true).is_ignore() {
                            for e in walker(&p).build().flatten() {
                                if e.file_type().is_some_and(|t| t.is_file())
                                    && let Some(r) = rel_path(&root, e.path()) {
                                        added.push(r);
                                    }
                            }
                        }
                    }
                    Ok(_) => {}
                    Err(_) => {
                        removed.insert(rel.clone());
                    }
                }
                changed.push(rel);
            }
            if changed.is_empty() {
                continue;
            }
            {
                let mut idx = index.write();
                idx.remove_many(&removed);
                for a in &added {
                    idx.add(a);
                }
            }
            let _ = app.emit(
                "workspace-changed",
                WorkspaceChanged {
                    root: root_s.clone(),
                    paths: changed,
                },
            );
        }
    });
    Some(watcher)
}

#[tauri::command]
pub fn open_workspace(
    app: AppHandle,
    root: String,
    ws: State<'_, Workspace>,
) -> Result<WorkspaceInfo, String> {
    let root = PathBuf::from(&root);
    let md = std::fs::metadata(&root).map_err(|e| format!("Can't open {}: {e}", root.display()))?;
    if !md.is_dir() {
        return Err(format!("{} is not a folder", root.display()));
    }
    let root = dunce_canonical(&root);
    FILTERS.write().root = Some(root.clone());
    let index = Arc::new(RwLock::new(Index::default()));
    let cache = Arc::new(ContentCache::default());
    let cancel = CancelToken::default();
    let watcher = start_watcher(app.clone(), root.clone(), index.clone(), cache.clone(), cancel.clone());
    // Replacing the old workspace drops it, which cancels its walk and stops its watcher.
    *ws.current.write() = Some(Ws {
        root: root.clone(),
        index: index.clone(),
        cache: cache.clone(),
        cancel: cancel.clone(),
        _watcher: watcher,
    });
    let walk_root = root.clone();
    std::thread::spawn(move || index_walk(app, walk_root, index, cache, cancel));
    let name = root
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| root.to_string_lossy().into_owned());
    Ok(WorkspaceInfo {
        root: root.to_string_lossy().into_owned(),
        name,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexStatus {
    count: usize,
    done: bool,
}

/// Current index state, so the UI can sync even if it missed progress events.
#[tauri::command]
pub fn workspace_status(ws: State<'_, Workspace>) -> Option<IndexStatus> {
    let (_, index) = ws.snapshot()?;
    let idx = index.read();
    Some(IndexStatus {
        count: idx.files.len(),
        done: idx.complete,
    })
}

#[tauri::command]
pub fn close_workspace(ws: State<'_, Workspace>) {
    *ws.current.write() = None;
}

/// Canonical path without the `\\?\` prefix Windows' canonicalize adds.
pub fn dunce_canonical(p: &Path) -> PathBuf {
    let c = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let s = c.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        if !rest.starts_with("UNC\\") {
            return PathBuf::from(rest);
        }
        return PathBuf::from(format!(r"\\{}", &rest[4..]));
    }
    c
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    name: String,
    is_dir: bool,
    /// Matched by `.gitignore` or similar: shown dimmed, not hidden.
    ignored: bool,
}

/// Natural, case-insensitive order, folders first (VS Code's default explorer sort).
fn natural_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    let (mut ai, mut bi) = (a.chars().peekable(), b.chars().peekable());
    loop {
        match (ai.peek().copied(), bi.peek().copied()) {
            (None, None) => return a.cmp(b),
            (None, _) => return std::cmp::Ordering::Less,
            (_, None) => return std::cmp::Ordering::Greater,
            (Some(x), Some(y)) if x.is_ascii_digit() && y.is_ascii_digit() => {
                let mut na = String::new();
                while let Some(c) = ai.peek().copied().filter(char::is_ascii_digit) {
                    na.push(c);
                    ai.next();
                }
                let mut nb = String::new();
                while let Some(c) = bi.peek().copied().filter(char::is_ascii_digit) {
                    nb.push(c);
                    bi.next();
                }
                let (ta, tb) = (na.trim_start_matches('0'), nb.trim_start_matches('0'));
                let ord = ta.len().cmp(&tb.len()).then_with(|| ta.cmp(tb));
                if ord != std::cmp::Ordering::Equal {
                    return ord;
                }
            }
            (Some(x), Some(y)) => {
                let ord = x.to_lowercase().cmp(y.to_lowercase());
                if ord != std::cmp::Ordering::Equal {
                    return ord;
                }
                ai.next();
                bi.next();
            }
        }
    }
}

pub fn list_dir_sync(dir: &Path) -> Result<Vec<DirEntry>, String> {
    let rd = std::fs::read_dir(dir).map_err(|e| format!("Can't read {}: {e}", dir.display()))?;
    // One-level walk with the workspace rules: whatever it doesn't yield is ignored.
    let visible: HashSet<std::ffi::OsString> = walker(dir)
        .max_depth(Some(1))
        .build()
        .flatten()
        .filter(|e| e.depth() == 1)
        .map(|e| e.file_name().to_os_string())
        .collect();
    // Excluded entries are hidden outright; ignored ones are listed, dimmed.
    let ex = exclude_matcher(&FILTERS.read().clone(), dir);
    let mut out: Vec<DirEntry> = rd
        .flatten()
        .filter(|e| e.file_name() != ".git" && !excluded(&ex, &e.path(), e.file_type().is_ok_and(|t| t.is_dir())))
        .map(|e| {
            let is_dir = e.file_type().map(|t| t.is_dir()).unwrap_or(false);
            let name = e.file_name();
            let ignored = !visible.contains(&name);
            DirEntry {
                name: name.to_string_lossy().into_owned(),
                is_dir,
                ignored,
            }
        })
        .collect();
    out.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| natural_cmp(&a.name, &b.name))
    });
    Ok(out)
}

#[tauri::command]
pub async fn list_dir(path: String) -> Result<Vec<DirEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || list_dir_sync(Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

/// Reads `.git/HEAD` directly so the branch shows without spawning git (PLAN.md, Git).
#[tauri::command]
pub fn git_head(root: String) -> Option<String> {
    let mut dir = PathBuf::from(root);
    loop {
        let git = dir.join(".git");
        let head_path = if git.is_dir() {
            git.join("HEAD")
        } else if git.is_file() {
            // Worktrees and submodules: `.git` is a file pointing at the real git dir.
            let text = std::fs::read_to_string(&git).ok()?;
            let target = text.trim().strip_prefix("gitdir:")?.trim();
            let target = if Path::new(target).is_absolute() {
                PathBuf::from(target)
            } else {
                dir.join(target)
            };
            target.join("HEAD")
        } else {
            if !dir.pop() {
                return None;
            }
            continue;
        };
        let head = std::fs::read_to_string(head_path).ok()?;
        let head = head.trim();
        return Some(match head.strip_prefix("ref: refs/heads/") {
            Some(branch) => branch.to_string(),
            None => head.chars().take(7).collect(), // detached: short hash
        });
    }
}

/// Synchronous walk into an index, for tests (the app uses the parallel `index_walk`).
#[cfg(test)]
pub fn walk_into(root: &Path, index: &mut Index) {
    for e in walker(root).build().flatten() {
        if e.file_type().is_some_and(|t| t.is_file())
            && let Some(rel) = rel_path(root, e.path())
        {
            index.add(&rel);
        }
    }
    index.complete = true;
}

#[cfg(test)]
mod tests {
    use super::*;

    pub fn fixture() -> tempdir::TempDir {
        let t = tempdir::TempDir::new();
        let r = t.path();
        std::fs::create_dir_all(r.join("src/inner")).unwrap();
        std::fs::create_dir_all(r.join("node_modules/pkg")).unwrap();
        std::fs::create_dir_all(r.join(".git")).unwrap();
        std::fs::write(r.join(".gitignore"), "node_modules/\n*.log\n").unwrap();
        std::fs::write(r.join("src/main.rs"), "fn main() {}\n").unwrap();
        std::fs::write(r.join("src/inner/lib.rs"), "pub fn x() {}\n").unwrap();
        std::fs::write(r.join("node_modules/pkg/index.js"), "x\n").unwrap();
        std::fs::write(r.join("debug.log"), "x\n").unwrap();
        std::fs::write(r.join("file10.txt"), "").unwrap();
        std::fs::write(r.join("file2.txt"), "").unwrap();
        std::fs::write(r.join(".env"), "").unwrap();
        std::fs::write(r.join(".git/HEAD"), "ref: refs/heads/feature/x\n").unwrap();
        t
    }

    #[test]
    fn walk_respects_gitignore_and_keeps_dotfiles() {
        let t = fixture();
        let mut idx = Index::default();
        walk_into(t.path(), &mut idx);
        let mut files: Vec<String> = idx.files.iter().map(|f| f.to_string()).collect();
        files.sort();
        assert_eq!(
            files,
            vec![
                ".env",
                ".gitignore",
                "file10.txt",
                "file2.txt",
                "src/inner/lib.rs",
                "src/main.rs"
            ]
        );
    }

    #[test]
    fn user_filters_hide_patterns_and_can_ignore_gitignore() {
        let t = fixture();
        let files = |f: &Filters| {
            let mut v: Vec<String> = walker_with(t.path(), f)
                .build()
                .flatten()
                .filter(|e| e.file_type().is_some_and(|ft| ft.is_file()))
                .filter_map(|e| rel_path(t.path(), e.path()))
                .collect();
            v.sort();
            v
        };
        let f = |gitignore: bool, exclude: &[&str]| Filters {
            gitignore,
            exclude: exclude.iter().map(|s| s.to_string()).collect(),
            root: Some(t.path().to_path_buf()),
        };
        // A bare name hides that folder anywhere; a glob hides matching files.
        let hidden = files(&f(true, &["inner", "*.txt"]));
        assert_eq!(hidden, vec![".env", ".gitignore", "src/main.rs"]);
        // Not following .gitignore brings node_modules and debug.log back.
        let all = files(&f(false, &[]));
        assert!(all.contains(&"debug.log".to_string()), "{all:?}");
        assert!(all.iter().any(|p| p.starts_with("node_modules/")), "{all:?}");
    }

    #[test]
    fn list_dir_marks_ignored_and_sorts_naturally() {
        let t = fixture();
        let entries = list_dir_sync(t.path()).unwrap();
        let names: Vec<(&str, bool, bool)> = entries
            .iter()
            .map(|e| (e.name.as_str(), e.is_dir, e.ignored))
            .collect();
        assert_eq!(
            names,
            vec![
                ("node_modules", true, true),
                ("src", true, false),
                (".env", false, false),
                (".gitignore", false, false),
                ("debug.log", false, true),
                ("file2.txt", false, false),
                ("file10.txt", false, false),
            ]
        );
    }

    #[test]
    fn index_removal_takes_children() {
        let mut idx = Index::default();
        for p in ["a/b.txt", "a/c/d.txt", "ab.txt", "z.txt"] {
            idx.add(p);
        }
        idx.remove_many(&HashSet::from(["a".to_string()]));
        let mut left: Vec<String> = idx.files.iter().map(|f| f.to_string()).collect();
        left.sort();
        assert_eq!(left, vec!["ab.txt", "z.txt"]);
        idx.add("a/b.txt");
        assert_eq!(idx.files.len(), 3);
    }

    #[test]
    fn reads_branch_from_head() {
        let t = fixture();
        assert_eq!(
            git_head(t.path().join("src").to_string_lossy().into_owned()).as_deref(),
            Some("feature/x")
        );
    }
}

/// Minimal temp-dir helper for tests (avoids a dev-dependency).
#[cfg(test)]
pub mod tempdir {
    use std::path::{Path, PathBuf};
    pub struct TempDir(PathBuf);
    impl TempDir {
        pub fn new() -> Self {
            let p = std::env::temp_dir().join(format!(
                "fontaine-test-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            std::fs::create_dir_all(&p).unwrap();
            Self(p)
        }
        pub fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
}
