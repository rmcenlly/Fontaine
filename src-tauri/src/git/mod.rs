//! Git through the system `git` CLI (PLAN.md, Git): reads and writes alike, so the user's config,
//! hooks, credential helpers, fsmonitor and `safe.directory` all behave exactly as in a terminal.
//!
//! Every spawn is windowless, has prompts off (`GIT_TERMINAL_PROMPT=0`) and English messages
//! (`LC_ALL=C`, so auth failures can be recognised). Paths crossing IPC are relative to the
//! repository's top level, with forward slashes.

pub mod remote;
pub mod status;

use parking_lot::Mutex;
use serde::Serialize;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Output, Stdio};

/// Entries beyond this are dropped from a status result (`truncated` is set).
const STATUS_LIMIT: usize = 5000;
/// Base texts larger than this aren't read for the gutter or diff.
const BLOB_LIMIT: u64 = 8 * 1024 * 1024;

pub fn git(cwd: &Path) -> Command {
    let mut c = Command::new("git");
    c.current_dir(cwd)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C")
        .env("LANGUAGE", "C")
        .args(["-c", "core.quotepath=false", "-c", "color.ui=false"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        c.creation_flags(CREATE_NO_WINDOW);
    }
    c
}

/// Runs git to completion; a non-zero exit becomes the readable part of stderr.
pub fn run(cwd: &Path, args: &[&str]) -> Result<Output, String> {
    let out = git(cwd).args(args).output().map_err(spawn_error)?;
    if out.status.success() {
        Ok(out)
    } else {
        Err(error_text(&out.stderr, &out.stdout))
    }
}

fn run_text(cwd: &Path, args: &[&str]) -> Result<String, String> {
    run(cwd, args).map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
}

/// Runs git with `input` on stdin.
fn run_input(cwd: &Path, args: &[&str], input: &[u8]) -> Result<Output, String> {
    let mut child = git(cwd).args(args).stdin(Stdio::piped()).spawn().map_err(spawn_error)?;
    child.stdin.take().map(|mut s| s.write_all(input)).transpose().map_err(|e| e.to_string())?;
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(out)
    } else {
        Err(error_text(&out.stderr, &out.stdout))
    }
}

fn spawn_error(e: std::io::Error) -> String {
    if e.kind() == std::io::ErrorKind::NotFound {
        "Git isn't installed or isn't on PATH. Install Git for Windows, then reopen the folder.".into()
    } else {
        format!("Couldn't run git: {e}")
    }
}

/// The lines of git's output worth showing: `fatal:`/`error:` lines when there are any, otherwise
/// everything (hooks print plain text), trimmed of progress noise.
pub fn error_text(stderr: &[u8], stdout: &[u8]) -> String {
    let err = String::from_utf8_lossy(stderr);
    let text = if err.trim().is_empty() { String::from_utf8_lossy(stdout).into_owned() } else { err.into_owned() };
    let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    let key: Vec<&str> = lines
        .iter()
        .copied()
        .filter(|l| l.starts_with("fatal:") || l.starts_with("error:"))
        .map(|l| l.trim_start_matches("fatal:").trim_start_matches("error:").trim())
        .collect();
    let picked = if key.is_empty() { lines } else { key };
    let joined = picked.join("\n");
    if joined.is_empty() { "git failed without saying why.".into() } else { joined }
}

/* ---------- Repository discovery ---------- */

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Repo {
    /// Absolute top level, native separators.
    pub toplevel: String,
    pub git_dir: String,
}

/// The top level is derived from `root` as given, not taken from git: git prints the long form of
/// the path, while the folder (and every tab path under it) may use an 8.3 short form such as
/// `C:\Users\RILEY~1.MCE`, and the two would never compare equal. `--show-prefix` says how deep
/// `root` sits inside the repository, so the top level is `root` with that many parts removed.
fn discover(root: &Path) -> Option<Repo> {
    let out = run_text(root, &["rev-parse", "--show-prefix", "--absolute-git-dir"]).ok()?;
    let mut lines = out.lines();
    let prefix = lines.next()?.trim().to_string();
    let dir = PathBuf::from(lines.next()?.trim());
    let mut top = root.to_path_buf();
    for _ in prefix.split('/').filter(|p| !p.is_empty()) {
        if !top.pop() {
            return None;
        }
    }
    let top = top.to_string_lossy().replace('/', "\\");
    Some(Repo { toplevel: top.trim_end_matches('\\').to_string(), git_dir: dir.to_string_lossy().replace('/', "\\") })
}

/// Per-workspace state: the discovered repository and a `cat-file --batch` for base texts.
#[derive(Default)]
pub struct GitState {
    repos: Mutex<HashMap<PathBuf, Option<Repo>>>,
    batch: Mutex<Option<Batch>>,
}

impl GitState {
    fn repo(&self, root: &str) -> Result<Repo, String> {
        let key = PathBuf::from(root);
        if let Some(r) = self.repos.lock().get(&key) {
            return r.clone().ok_or_else(|| "This folder isn't in a git repository.".into());
        }
        let found = discover(&key);
        self.repos.lock().insert(key, found.clone());
        found.ok_or_else(|| "This folder isn't in a git repository.".into())
    }
}

fn top(state: &GitState, root: &str) -> Result<PathBuf, String> {
    state.repo(root).map(|r| PathBuf::from(r.toplevel))
}

/// The repository containing `root`, or None. `fresh` drops the cached answer (after `git init`).
#[tauri::command]
pub async fn git_repo(root: String, fresh: Option<bool>, state: tauri::State<'_, GitState>) -> Result<Option<Repo>, String> {
    if fresh.unwrap_or(false) {
        state.repos.lock().remove(&PathBuf::from(&root));
    }
    Ok(state.repo(&root).ok())
}

#[tauri::command]
pub async fn git_status(root: String, state: tauri::State<'_, GitState>) -> Result<status::Status, String> {
    let top = top(&state, &root)?;
    let out = run(
        &top,
        &["--no-optional-locks", "status", "--porcelain=v2", "-z", "--branch", "--show-stash", "--untracked-files=all"],
    )?;
    Ok(status::parse(&out.stdout, STATUS_LIMIT))
}

/* ---------- Base texts: HEAD and index blobs ---------- */

/// A long-lived `git cat-file --batch`. cat-file reads the index once when it starts, so the
/// process is replaced whenever the index file or HEAD changes (the `key`).
struct Batch {
    key: (PathBuf, Option<std::time::SystemTime>, String),
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
}

impl Drop for Batch {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn batch_key(repo: &Repo) -> (PathBuf, Option<std::time::SystemTime>, String) {
    let dir = PathBuf::from(&repo.git_dir);
    let mtime = std::fs::metadata(dir.join("index")).and_then(|m| m.modified()).ok();
    let head = std::fs::read_to_string(dir.join("HEAD")).unwrap_or_default();
    // A ref's own file changes on commit; include its mtime through the resolved path.
    let ref_time = head
        .trim()
        .strip_prefix("ref: ")
        .and_then(|r| std::fs::metadata(dir.join(r)).and_then(|m| m.modified()).ok())
        .map(|t| format!("{t:?}"))
        .unwrap_or_default();
    (PathBuf::from(&repo.toplevel), mtime, format!("{head}{ref_time}"))
}

fn read_blob(state: &GitState, repo: &Repo, spec: &str) -> Result<Option<Vec<u8>>, String> {
    let key = batch_key(repo);
    let mut guard = state.batch.lock();
    if guard.as_ref().is_none_or(|b| b.key != key) {
        *guard = None;
        let mut child = git(Path::new(&repo.toplevel))
            .args(["cat-file", "--batch"])
            .stdin(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(spawn_error)?;
        let stdin = child.stdin.take().ok_or("cat-file has no stdin")?;
        let stdout = BufReader::new(child.stdout.take().ok_or("cat-file has no stdout")?);
        *guard = Some(Batch { key, child, stdin, stdout });
    }
    let b = guard.as_mut().unwrap();
    let result = (|| -> std::io::Result<Option<Vec<u8>>> {
        b.stdin.write_all(spec.as_bytes())?;
        b.stdin.write_all(b"\n")?;
        b.stdin.flush()?;
        let mut header = String::new();
        b.stdout.read_line(&mut header)?;
        let mut parts = header.trim_end().rsplitn(3, ' ');
        let size = parts.next().unwrap_or("");
        let kind = parts.next().unwrap_or("");
        if kind != "blob" {
            return Ok(None); // "<spec> missing" / "ambiguous", or a tree
        }
        let size: u64 = size.parse().map_err(|_| std::io::Error::other("bad cat-file header"))?;
        let mut data = vec![0; size as usize];
        b.stdout.read_exact(&mut data)?;
        let mut nl = [0u8; 1];
        b.stdout.read_exact(&mut nl)?;
        Ok(Some(data))
    })();
    match result {
        Ok(v) => Ok(v),
        Err(e) => {
            *guard = None; // a broken pipe: start a fresh process next time
            Err(format!("Couldn't read from git: {e}"))
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Blob {
    /// UTF-8 text without a BOM; empty when `binary` or `tooLarge`.
    pub text: String,
    pub bom: bool,
    /// The blob isn't valid UTF-8: shown lossily, so hunk staging is off for it.
    pub lossy: bool,
    pub binary: bool,
    pub too_large: bool,
}

/// The file's text at `rev`: "HEAD", "index" (stage 0) or a commit-ish. None when the path
/// doesn't exist there (an added or untracked file).
#[tauri::command]
pub async fn git_show(root: String, path: String, rev: String, state: tauri::State<'_, GitState>) -> Result<Option<Blob>, String> {
    let repo = state.repo(&root)?;
    if path.contains('\n') {
        return Ok(None);
    }
    let spec = if rev == "index" { format!(":0:{path}") } else { format!("{rev}:{path}") };
    let Some(bytes) = read_blob(&state, &repo, &spec)? else { return Ok(None) };
    if bytes.len() as u64 > BLOB_LIMIT {
        return Ok(Some(Blob { text: String::new(), bom: false, lossy: false, binary: false, too_large: true }));
    }
    if bytes.iter().take(8000).any(|&b| b == 0) {
        return Ok(Some(Blob { text: String::new(), bom: false, lossy: false, binary: true, too_large: false }));
    }
    let (body, bom) = match bytes.strip_prefix(b"\xEF\xBB\xBF") {
        Some(rest) => (rest, true),
        None => (&bytes[..], false),
    };
    let (text, lossy) = match std::str::from_utf8(body) {
        Ok(s) => (s.to_string(), false),
        Err(_) => (String::from_utf8_lossy(body).into_owned(), true),
    };
    Ok(Some(Blob { text, bom, lossy, binary: false, too_large: false }))
}

/* ---------- Writes ---------- */

fn with_paths<'a>(mut args: Vec<&'a str>, paths: &'a [String]) -> Vec<&'a str> {
    args.push("--");
    args.extend(paths.iter().map(String::as_str));
    args
}

fn has_head(top: &Path) -> bool {
    run(top, &["rev-parse", "--verify", "-q", "HEAD"]).is_ok()
}

#[tauri::command]
pub async fn git_stage(root: String, paths: Vec<String>, state: tauri::State<'_, GitState>) -> Result<(), String> {
    let top = top(&state, &root)?;
    // `-A` so deletions stage too.
    run(&top, &with_paths(vec!["add", "-A"], &paths)).map(|_| ())
}

#[tauri::command]
pub async fn git_unstage(root: String, paths: Vec<String>, state: tauri::State<'_, GitState>) -> Result<(), String> {
    let top = top(&state, &root)?;
    if has_head(&top) {
        run(&top, &with_paths(vec!["reset", "-q", "HEAD"], &paths)).map(|_| ())
    } else {
        run(&top, &with_paths(vec!["rm", "--cached", "-r", "-q"], &paths)).map(|_| ())
    }
}

/// Throws away working-tree changes: tracked files go back to the index version; `untracked`
/// files go to the Recycle Bin.
#[tauri::command]
pub async fn git_discard(root: String, paths: Vec<String>, untracked: Vec<String>, state: tauri::State<'_, GitState>) -> Result<(), String> {
    let top = top(&state, &root)?;
    if !paths.is_empty() {
        run(&top, &with_paths(vec!["checkout", "-q"], &paths))?;
    }
    if !untracked.is_empty() {
        let abs: Vec<PathBuf> = untracked.iter().map(|p| top.join(p)).collect();
        crate::workspace::ops::delete_sync(&abs, false)?;
    }
    Ok(())
}

/// Replaces the staged content of one file (hunk staging and unstaging). The frontend builds the
/// new content from the index text and the chosen hunks, in the index's own line endings, so the
/// blob is written as-is (`--no-filters`). The file's mode is kept.
#[tauri::command]
pub async fn git_set_index(root: String, path: String, text: String, bom: bool, state: tauri::State<'_, GitState>) -> Result<(), String> {
    let top = top(&state, &root)?;
    let mut bytes = Vec::with_capacity(text.len() + 3);
    if bom {
        bytes.extend_from_slice(b"\xEF\xBB\xBF");
    }
    bytes.extend_from_slice(text.as_bytes());
    let oid = run_input(&top, &["hash-object", "-w", "--no-filters", "--stdin"], &bytes)?;
    let oid = String::from_utf8_lossy(&oid.stdout).trim().to_string();
    let staged = run_text(&top, &["ls-files", "-s", "--", &path])?;
    let mode = staged.split(' ').next().filter(|m| m.len() == 6).unwrap_or("100644").to_string();
    run(&top, &["update-index", "--add", "--cacheinfo", &format!("{mode},{oid},{path}")]).map(|_| ())
}

#[tauri::command]
pub async fn git_commit(root: String, message: String, amend: bool, state: tauri::State<'_, GitState>) -> Result<String, String> {
    let top = top(&state, &root)?;
    let mut args = vec!["commit", "-q", "--cleanup=strip", "-F", "-"];
    if amend {
        args.push("--amend");
    }
    run_input(&top, &args, message.as_bytes())?;
    run_text(&top, &["log", "-1", "--format=%h"]).map(|s| s.trim().to_string())
}

/// The last commit's message (to edit when amending).
#[tauri::command]
pub async fn git_last_message(root: String, state: tauri::State<'_, GitState>) -> Result<String, String> {
    let top = top(&state, &root)?;
    run_text(&top, &["log", "-1", "--format=%B"]).map(|s| s.trim_end().to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchRef {
    pub name: String,
    pub remote: bool,
    pub current: bool,
    pub upstream: Option<String>,
    pub subject: String,
    pub when: String,
}

#[tauri::command]
pub async fn git_branches(root: String, state: tauri::State<'_, GitState>) -> Result<Vec<BranchRef>, String> {
    let top = top(&state, &root)?;
    let out = run_text(
        &top,
        &[
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(refname)%00%(HEAD)%00%(upstream:short)%00%(subject)%00%(committerdate:relative)",
            "refs/heads",
            "refs/remotes",
        ],
    )?;
    Ok(out
        .lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.split('\0').collect();
            let full = *f.first()?;
            let (name, remote) = if let Some(n) = full.strip_prefix("refs/heads/") {
                (n, false)
            } else {
                (full.strip_prefix("refs/remotes/")?, true)
            };
            if remote && name.ends_with("/HEAD") {
                return None;
            }
            Some(BranchRef {
                name: name.to_string(),
                remote,
                current: f.get(1) == Some(&"*"),
                upstream: f.get(2).filter(|u| !u.is_empty()).map(|u| u.to_string()),
                subject: f.get(3).unwrap_or(&"").to_string(),
                when: f.get(4).unwrap_or(&"").to_string(),
            })
        })
        .collect())
}

/// Switches branch. `create` makes `name` first (from `from`, or HEAD). A remote branch name
/// (`origin/x`) switches to a local `x` tracking it.
#[tauri::command]
pub async fn git_switch(root: String, name: String, create: bool, from: Option<String>, state: tauri::State<'_, GitState>) -> Result<(), String> {
    let top = top(&state, &root)?;
    if create {
        let mut args = vec!["switch", "-q", "-c", name.as_str()];
        if let Some(f) = from.as_deref() {
            args.push(f);
        }
        run(&top, &args).map(|_| ())
    } else {
        run(&top, &["switch", "-q", &name]).map(|_| ())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stash {
    pub index: u32,
    pub message: String,
    pub when: String,
}

#[tauri::command]
pub async fn git_stash_list(root: String, state: tauri::State<'_, GitState>) -> Result<Vec<Stash>, String> {
    let top = top(&state, &root)?;
    let out = run_text(&top, &["stash", "list", "--format=%gd%x00%gs%x00%cr"])?;
    Ok(out
        .lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.split('\0').collect();
            let index = f.first()?.strip_prefix("stash@{")?.strip_suffix('}')?.parse().ok()?;
            Some(Stash { index, message: f.get(1).unwrap_or(&"").to_string(), when: f.get(2).unwrap_or(&"").to_string() })
        })
        .collect())
}

/// `op`: "push" (with `message`, `untracked`), "apply", "pop" or "drop" (with `index`).
#[tauri::command]
pub async fn git_stash(
    root: String,
    op: String,
    index: Option<u32>,
    message: Option<String>,
    untracked: Option<bool>,
    state: tauri::State<'_, GitState>,
) -> Result<(), String> {
    let top = top(&state, &root)?;
    let r = format!("stash@{{{}}}", index.unwrap_or(0));
    match op.as_str() {
        "push" => {
            let mut args = vec!["stash", "push", "-q"];
            if untracked.unwrap_or(false) {
                args.push("--include-untracked");
            }
            let msg = message.unwrap_or_default();
            if !msg.trim().is_empty() {
                args.extend(["-m", msg.trim()]);
            }
            let out = run(&top, &args)?;
            // "No local changes to save" exits 0.
            let said = String::from_utf8_lossy(&out.stdout);
            if said.contains("No local changes") { Err("There are no changes to stash.".into()) } else { Ok(()) }
        }
        "apply" | "pop" => run(&top, &["stash", op.as_str(), "-q", "--index", &r]).map(|_| ()).or_else(|e| {
            // --index fails when the staged part no longer applies; fall back to plain apply.
            if e.contains("index") { run(&top, &["stash", op.as_str(), "-q", &r]).map(|_| ()) } else { Err(e) }
        }),
        "drop" => run(&top, &["stash", "drop", "-q", &r]).map(|_| ()),
        _ => Err(format!("unknown stash operation {op}")),
    }
}

/// A stash as one patch, untracked files included where git supports it.
#[tauri::command]
pub async fn git_stash_show(root: String, index: u32, state: tauri::State<'_, GitState>) -> Result<String, String> {
    let top = top(&state, &root)?;
    let r = format!("stash@{{{index}}}");
    run_text(&top, &["stash", "show", "-p", "--include-untracked", "--no-ext-diff", &r])
        .or_else(|_| run_text(&top, &["stash", "show", "-p", "--no-ext-diff", &r]))
}

#[tauri::command]
pub async fn git_init(root: String, state: tauri::State<'_, GitState>) -> Result<(), String> {
    run(Path::new(&root), &["init", "-q"])?;
    state.repos.lock().remove(&PathBuf::from(&root));
    Ok(())
}

/// Keeps the reader alive for tests that compare text read through it.
#[cfg(test)]
pub(crate) fn read_for_test(state: &GitState, root: &str, spec: &str) -> Option<Vec<u8>> {
    let repo = state.repo(root).ok()?;
    read_blob(state, &repo, spec).ok().flatten()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::tempdir::TempDir;

    fn sh(dir: &Path, args: &[&str]) {
        let out = git(dir).args(args).output().unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    }

    fn repo() -> TempDir {
        let t = TempDir::new();
        sh(t.path(), &["init", "-q", "-b", "main"]);
        sh(t.path(), &["config", "user.email", "t@example.com"]);
        sh(t.path(), &["config", "user.name", "T"]);
        sh(t.path(), &["config", "core.autocrlf", "false"]);
        std::fs::write(t.path().join("a.txt"), "one\ntwo\nthree\n").unwrap();
        sh(t.path(), &["add", "."]);
        sh(t.path(), &["commit", "-q", "-m", "first"]);
        t
    }

    #[test]
    fn error_text_prefers_fatal_lines() {
        let e = error_text(b"hint: something\nfatal: not a git repository\n", b"");
        assert_eq!(e, "not a git repository");
        let e = error_text(b"", b"pre-commit hook says no\n");
        assert_eq!(e, "pre-commit hook says no");
    }

    #[test]
    fn status_and_blobs_follow_the_index() {
        let t = repo();
        let root = t.path().to_string_lossy().into_owned();
        let st = GitState::default();
        assert_eq!(read_for_test(&st, &root, "HEAD:a.txt").unwrap(), b"one\ntwo\nthree\n");
        std::fs::write(t.path().join("a.txt"), "one\nTWO\nthree\n").unwrap();
        sh(t.path(), &["add", "a.txt"]);
        // The index changed: the reader must not serve the old staged text.
        assert_eq!(read_for_test(&st, &root, ":0:a.txt").unwrap(), b"one\nTWO\nthree\n");
        assert!(read_for_test(&st, &root, "HEAD:missing.txt").is_none());
    }

    #[test]
    fn set_index_stages_exact_content() {
        let t = repo();
        let root = t.path().to_string_lossy().into_owned();
        let top = PathBuf::from(&root);
        std::fs::write(t.path().join("a.txt"), "one\nTWO\nthree\nfour\n").unwrap();
        // Stage only the first change, as hunk staging would.
        let mut bytes = Vec::new();
        bytes.extend_from_slice(b"one\nTWO\nthree\n");
        let oid = run_input(&top, &["hash-object", "-w", "--no-filters", "--stdin"], &bytes).unwrap();
        let oid = String::from_utf8_lossy(&oid.stdout).trim().to_string();
        run(&top, &["update-index", "--add", "--cacheinfo", &format!("100644,{oid},a.txt")]).unwrap();
        let staged = run_text(&top, &["diff", "--cached", "--name-only"]).unwrap();
        assert_eq!(staged.trim(), "a.txt");
        let left = run_text(&top, &["diff", "--", "a.txt"]).unwrap();
        assert!(left.contains("+four") && !left.contains("+TWO"), "{left}");
        let st = status::parse(&run(&top, &["status", "--porcelain=v2", "-z", "--branch"]).unwrap().stdout, 100);
        assert_eq!((st.entries[0].index, st.entries[0].worktree), ('M', 'M'));
        assert_eq!(st.branch.head.as_deref(), Some("main"));
    }

    #[test]
    fn toplevel_keeps_the_form_of_the_root_given() {
        let t = repo();
        std::fs::create_dir_all(t.path().join("sub").join("deep")).unwrap();
        let root = t.path().to_string_lossy().into_owned();
        let sub = format!("{root}\\sub\\deep");
        let r = discover(Path::new(&sub)).unwrap();
        assert_eq!(r.toplevel, root.trim_end_matches('\\'));
        let r = discover(Path::new(&root)).unwrap();
        assert_eq!(r.toplevel, root.trim_end_matches('\\'));
    }
}
