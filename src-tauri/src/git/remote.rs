//! Push, pull and fetch: the system git, so credential helpers and SSH keys work unchanged.
//! Progress lines (git writes them to stderr, `\r`-separated) stream to the webview; the job can
//! be cancelled, which kills git.

use super::{GitState, error_text, git, spawn_error};
use crate::jobs::Jobs;
use serde::Serialize;
use std::io::Read;
use std::path::Path;
use std::time::{Duration, Instant};
use tauri::ipc::Channel;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    /// What git is doing, e.g. "Receiving objects".
    pub phase: String,
    pub percent: Option<u8>,
}

/// Turns a progress line into a phase and percentage: "Receiving objects:  45% (9/20)".
pub fn parse_progress(line: &str) -> Option<Progress> {
    let line = line.trim().trim_start_matches("remote:").trim();
    let (phase, rest) = line.split_once(':')?;
    if phase.is_empty() || phase.len() > 40 {
        return None;
    }
    let percent = rest.trim().split('%').next().and_then(|n| n.trim().parse::<u8>().ok());
    Some(Progress { phase: phase.to_string(), percent })
}

/// Recognises an authentication failure and says what to do, naming the remote.
pub fn humanise(stderr: &str, remote: &str) -> String {
    let lower = stderr.to_lowercase();
    let auth = [
        "authentication failed",
        "could not read username",
        "could not read password",
        "terminal prompts disabled",
        "permission denied (publickey",
        "invalid username or password",
        "http basic: access denied",
        "returned error: 403",
    ];
    if auth.iter().any(|a| lower.contains(a)) {
        return format!("Authentication failed for {remote}. Check your credential helper or SSH key, then retry.");
    }
    if lower.contains("could not resolve host") || lower.contains("unable to access") && lower.contains("resolve") {
        return format!("Couldn't reach {remote}. Check your network connection, then retry.");
    }
    if lower.contains("non-fast-forward") || lower.contains("fetch first") || lower.contains("[rejected]") {
        return "The remote has commits you don't have. Pull first, then push.".into();
    }
    if lower.contains("divergent branches") {
        return "Your branch and its upstream have diverged. Set pull.rebase (true or false) in git config, or merge from a terminal.".into();
    }
    error_text(stderr.as_bytes(), b"")
}

/// The remote the current branch tracks, from `branch.<name>.remote` and `.merge`. Not `@{u}`:
/// that fails until the remote-tracking ref exists (before the first fetch), and the fetch would
/// then quietly go to another remote.
fn upstream_remote(top: &Path) -> Option<String> {
    let branch = super::run_text(top, &["symbolic-ref", "--short", "-q", "HEAD"]).ok()?;
    let branch = branch.trim();
    let get = |key: &str| super::run_text(top, &["config", "--get", &format!("branch.{branch}.{key}")]).ok().map(|s| s.trim().to_string());
    let remote = get("remote").filter(|r| !r.is_empty() && r != ".")?;
    get("merge").filter(|m| !m.is_empty())?;
    Some(remote)
}

fn first_remote(top: &Path) -> Option<String> {
    let out = super::run_text(top, &["remote"]).ok()?;
    let names: Vec<&str> = out.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    names.iter().find(|n| **n == "origin").or(names.first()).map(|s| s.to_string())
}

/// `op` is "fetch", "pull" or "push". Returns a short summary for the status line.
#[tauri::command]
pub async fn git_remote(
    root: String,
    op: String,
    job_id: u64,
    on_progress: Channel<Progress>,
    state: tauri::State<'_, GitState>,
    jobs: tauri::State<'_, Jobs>,
) -> Result<String, String> {
    let top = std::path::PathBuf::from(state.repo(&root)?.toplevel);
    let token = jobs.start(job_id);
    let upstream = upstream_remote(&top);
    let remote = upstream.clone().or_else(|| first_remote(&top)).ok_or("This repository has no remote. Add one with git remote add, then retry.")?;
    let mut args: Vec<String> = vec![op.clone(), "--progress".into()];
    match op.as_str() {
        "fetch" => args.extend(["--prune".into(), remote.clone()]),
        "pull" => {
            if upstream.is_none() {
                return Err("This branch has no upstream to pull from. Push it first.".into());
            }
        }
        "push" => {
            if upstream.is_none() {
                // First push of a new branch: publish it and track it.
                let branch = super::run_text(&top, &["symbolic-ref", "--short", "-q", "HEAD"])
                    .map_err(|_| "HEAD is detached. Switch to a branch before pushing.".to_string())?;
                args.extend(["--set-upstream".into(), remote.clone(), branch.trim().to_string()]);
            }
        }
        _ => return Err(format!("unknown remote operation {op}")),
    }
    let top2 = top.clone();
    let token2 = token.clone();
    let result = tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let mut child = git(&top2).args(&args).spawn().map_err(spawn_error)?;
        let mut stderr = child.stderr.take().ok_or("git has no stderr")?;
        // Read on a thread so a silent git (waiting on the network) can still be cancelled.
        let reader = std::thread::spawn(move || {
            let mut all = Vec::new();
            let mut line = Vec::new();
            let mut buf = [0u8; 4096];
            let mut last_sent = Instant::now() - Duration::from_secs(1);
            while let Ok(n) = stderr.read(&mut buf) {
                if n == 0 {
                    break;
                }
                all.extend_from_slice(&buf[..n]);
                for &b in &buf[..n] {
                    // CR (git redraws progress in place) and LF both end a line.
                    if b != b'\r' && b != b'\n' {
                        line.push(b);
                        continue;
                    }
                    let progress = parse_progress(&String::from_utf8_lossy(&line));
                    if let Some(p) = progress.filter(|p| last_sent.elapsed() > Duration::from_millis(80) || p.percent == Some(100)) {
                        let _ = on_progress.send(p);
                        last_sent = Instant::now();
                    }
                    line.clear();
                }
            }
            all
        });
        let status = loop {
            if token2.is_cancelled() {
                let _ = child.kill();
                let _ = child.wait();
                let _ = reader.join();
                return Err("cancelled".into());
            }
            if let Some(s) = child.try_wait().map_err(|e| e.to_string())? {
                break s;
            }
            std::thread::sleep(Duration::from_millis(50));
        };
        let all = reader.join().unwrap_or_default();
        if status.success() { Ok(()) } else { Err(String::from_utf8_lossy(&all).into_owned()) }
    })
    .await
    .map_err(|e| e.to_string())?;
    jobs.finish(job_id, &token);
    match result {
        Ok(()) => Ok(match op.as_str() {
            "fetch" => format!("Fetched from {remote}"),
            "pull" => format!("Pulled from {remote}"),
            _ => format!("Pushed to {remote}"),
        }),
        Err(e) if e == "cancelled" => Err("Cancelled.".into()),
        Err(e) => Err(humanise(&e, &remote)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn progress_lines() {
        let p = parse_progress("Receiving objects:  45% (9/20), 1.2 MiB | 3 MiB/s").unwrap();
        assert_eq!((p.phase.as_str(), p.percent), ("Receiving objects", Some(45)));
        let p = parse_progress("remote: Counting objects: 100% (5/5), done.").unwrap();
        assert_eq!((p.phase.as_str(), p.percent), ("Counting objects", Some(100)));
        assert!(parse_progress("To github.com:me/repo.git").is_some_and(|p| p.percent.is_none()));
    }

    #[test]
    fn auth_failures_are_named() {
        let e = humanise("fatal: Authentication failed for 'https://example.com/r.git/'\n", "origin");
        assert_eq!(e, "Authentication failed for origin. Check your credential helper or SSH key, then retry.");
        let e = humanise("fatal: could not read Username for 'https://github.com': terminal prompts disabled\n", "origin");
        assert!(e.starts_with("Authentication failed for origin"));
        let e = humanise("git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.\n", "upstream");
        assert!(e.starts_with("Authentication failed for upstream"));
    }

    #[test]
    fn rejected_push_and_other_errors() {
        let e = humanise(" ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs\n", "origin");
        assert_eq!(e, "The remote has commits you don't have. Pull first, then push.");
        let e = humanise("fatal: 'nowhere' does not appear to be a git repository\n", "nowhere");
        assert_eq!(e, "'nowhere' does not appear to be a git repository");
    }
}
