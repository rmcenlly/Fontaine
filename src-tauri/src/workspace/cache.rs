//! In-memory copies of the workspace's small text files, so Inquire doesn't have to open them.
//!
//! On Windows, opening and reading a small file costs about 40 µs however many threads share the
//! work (measured on 50k files: ~2 s for any thread count; antivirus filters sit on every open). A
//! query whose nearest match is thousands of files away therefore can't show its first result in
//! the 150 ms budget from disk. Small files are loaded once in the background after the index walk,
//! kept fresh by the watcher, and searched from memory.
//!
//! Correctness rules:
//! - The watcher drops a path's entry on any event for it (or below it); a watcher error or
//!   overflow clears everything.
//! - A background read that overlaps any invalidation is discarded (the `epoch` check), so a
//!   change can never be overwritten by an older read.
//! - Content is stored as `search_path` would see it: a UTF-8 BOM is stripped (the searcher's BOM
//!   sniffing does the same) and UTF-16 files aren't cached, since only the reader path transcodes.

use crate::jobs::CancelToken;
use parking_lot::RwLock;
use std::collections::HashMap;
use std::io::Read;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};

/// Files larger than this are always searched from disk.
pub const MAX_FILE: u64 = 256 * 1024;
/// Total bytes held. Past this, the remaining files are searched from disk.
pub const MAX_TOTAL: usize = 64 * 1024 * 1024;
/// Few on purpose, and at background priority: the fill runs right after a folder opens, when you're
/// likely typing into Acquire (in isolated bench runs it added ~1.5 ms to the p95 keystroke). Disk
/// reads, not threads, set the pace, so two finish 50k files in a few seconds.
const FILL_THREADS: usize = 2;

#[derive(Clone)]
pub enum Cached {
    /// The bytes to search (BOM removed).
    Text(Arc<[u8]>),
    /// Contains a NUL byte: Inquire skips binary files.
    Binary,
}

#[derive(Default)]
pub struct ContentCache {
    map: RwLock<HashMap<Box<str>, Cached>>,
    bytes: AtomicUsize,
    /// Bumped on every invalidation; a read started in an older epoch isn't stored.
    epoch: AtomicU64,
}

/// What a file on disk turns into, or None when it must stay on disk.
fn classify(mut data: Vec<u8>) -> Option<Cached> {
    if data.starts_with(&[0xFF, 0xFE]) || data.starts_with(&[0xFE, 0xFF]) {
        return None;
    }
    if data.starts_with(&[0xEF, 0xBB, 0xBF]) {
        data.drain(..3);
    }
    if data.contains(&0) {
        return Some(Cached::Binary);
    }
    Some(Cached::Text(data.into()))
}

fn read_small(path: &Path) -> Option<Vec<u8>> {
    let mut f = std::fs::File::open(path).ok()?;
    let len = f.metadata().ok()?.len();
    if len > MAX_FILE {
        return None;
    }
    let mut data = Vec::with_capacity(len as usize);
    f.by_ref().take(MAX_FILE + 1).read_to_end(&mut data).ok()?;
    (data.len() as u64 <= MAX_FILE).then_some(data)
}

impl ContentCache {
    pub fn get(&self, rel: &str) -> Option<Cached> {
        self.map.read().get(rel).cloned()
    }

    #[cfg(test)]
    pub fn bytes(&self) -> usize {
        self.bytes.load(Ordering::Relaxed)
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.map.read().len()
    }

    /// Drops `rels` and everything below them.
    pub fn invalidate<'a>(&self, rels: impl IntoIterator<Item = &'a str>) {
        self.epoch.fetch_add(1, Ordering::AcqRel);
        let rels: Vec<&str> = rels.into_iter().collect();
        if rels.is_empty() {
            return;
        }
        let mut map = self.map.write();
        let mut freed = 0usize;
        let under = |p: &str, r: &str| p.len() > r.len() && p.starts_with(r) && p.as_bytes()[r.len()] == b'/';
        // A few exact paths is the common case (a save); a folder event scans the map.
        for r in &rels {
            if let Some(Cached::Text(d)) = map.remove(*r) {
                freed += d.len() + r.len();
            }
        }
        if rels.iter().any(|r| map.keys().any(|p| under(p, r))) {
            map.retain(|p, v| {
                let gone = rels.iter().any(|r| under(p, r));
                if gone && let Cached::Text(d) = v {
                    freed += d.len() + p.len();
                }
                !gone
            });
        }
        self.bytes.fetch_sub(freed, Ordering::Relaxed);
    }

    pub fn clear(&self) {
        self.epoch.fetch_add(1, Ordering::AcqRel);
        self.map.write().clear();
        self.bytes.store(0, Ordering::Relaxed);
    }

    /// Stores `rel` if no invalidation happened since `epoch` and the cap allows it.
    fn store(&self, rel: &str, value: Cached, epoch: u64) -> bool {
        let size = match &value {
            Cached::Text(d) => d.len() + rel.len(),
            Cached::Binary => rel.len(),
        };
        if self.bytes.load(Ordering::Relaxed) + size > MAX_TOTAL {
            return false;
        }
        let mut map = self.map.write();
        // Checked under the write lock: `invalidate` bumps the epoch before taking it.
        if self.epoch.load(Ordering::Acquire) != epoch {
            return true; // stale read; skip it but keep filling
        }
        if map.insert(rel.into(), value).is_none() {
            self.bytes.fetch_add(size, Ordering::Relaxed);
        }
        true
    }

    /// Reads one uncached file for a search, keeping it if the cap allows. None means search it
    /// from disk (too large, UTF-16, or unreadable).
    pub fn load(&self, root: &Path, rel: &str) -> Option<Cached> {
        let epoch = self.epoch.load(Ordering::Acquire);
        let v = read_small(&root.join(rel)).and_then(classify)?;
        self.store(rel, v.clone(), epoch);
        Some(v)
    }

    /// Loads `files` in order on a few threads until the cap is reached or `cancel` fires.
    pub fn fill(&self, root: &Path, files: &[String], cancel: &CancelToken) {
        let next = AtomicUsize::new(0);
        let full = std::sync::atomic::AtomicBool::new(false);
        std::thread::scope(|s| {
            for _ in 0..FILL_THREADS {
                s.spawn(|| {
                    background_priority();
                    loop {
                        if cancel.is_cancelled() || full.load(Ordering::Relaxed) {
                            break;
                        }
                        let i = next.fetch_add(1, Ordering::Relaxed);
                        let Some(rel) = files.get(i) else { break };
                        if self.map.read().contains_key(rel.as_str()) {
                            continue;
                        }
                        let epoch = self.epoch.load(Ordering::Acquire);
                        let Some(v) = read_small(&root.join(rel)).and_then(classify) else { continue };
                        if !self.store(rel, v, epoch) {
                            full.store(true, Ordering::Relaxed);
                        }
                    }
                });
            }
        });
    }
}

/// Lowers the calling thread's CPU and I/O priority for the rest of its life (fill threads exit
/// when done), so the fill yields to the UI and to Acquire's keystrokes.
#[cfg(windows)]
fn background_priority() {
    const THREAD_MODE_BACKGROUND_BEGIN: i32 = 0x0001_0000;
    unsafe extern "system" {
        fn GetCurrentThread() -> isize;
        fn SetThreadPriority(thread: isize, priority: i32) -> i32;
    }
    // SAFETY: the pseudo-handle from GetCurrentThread is always valid for the calling thread.
    unsafe {
        SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_BEGIN);
    }
}

#[cfg(not(windows))]
fn background_priority() {}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::tempdir::TempDir;

    fn text(c: &ContentCache, rel: &str) -> Option<String> {
        match c.get(rel)? {
            Cached::Text(d) => Some(String::from_utf8_lossy(&d).into_owned()),
            Cached::Binary => Some("<binary>".into()),
        }
    }

    #[test]
    fn fills_classifies_and_invalidates() {
        let t = TempDir::new();
        let r = t.path();
        std::fs::create_dir_all(r.join("src/deep")).unwrap();
        std::fs::write(r.join("a.txt"), "alpha\n").unwrap();
        std::fs::write(r.join("bom.txt"), b"\xEF\xBB\xBFwith bom\n").unwrap();
        std::fs::write(r.join("u16.txt"), b"\xFF\xFEh\x00i\x00").unwrap();
        std::fs::write(r.join("bin.dat"), b"ab\x00cd").unwrap();
        std::fs::write(r.join("big.txt"), vec![b'x'; MAX_FILE as usize + 1]).unwrap();
        std::fs::write(r.join("src/deep/b.rs"), "fn b() {}\n").unwrap();
        let files: Vec<String> = ["a.txt", "bom.txt", "u16.txt", "bin.dat", "big.txt", "src/deep/b.rs", "missing.txt"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let c = ContentCache::default();
        c.fill(r, &files, &CancelToken::default());
        assert_eq!(text(&c, "a.txt").as_deref(), Some("alpha\n"));
        assert_eq!(text(&c, "bom.txt").as_deref(), Some("with bom\n"));
        assert_eq!(text(&c, "bin.dat").as_deref(), Some("<binary>"));
        assert!(c.get("u16.txt").is_none() && c.get("big.txt").is_none() && c.get("missing.txt").is_none());
        let before = c.bytes();
        c.invalidate(["src"]);
        assert!(c.get("src/deep/b.rs").is_none());
        assert_eq!(c.bytes(), before - "fn b() {}\n".len() - "src/deep/b.rs".len());
        c.invalidate(["a.txt"]);
        assert!(c.get("a.txt").is_none() && c.get("bom.txt").is_some());
        c.clear();
        assert_eq!((c.len(), c.bytes()), (0, 0));
    }

    #[test]
    fn a_read_overlapping_an_invalidation_is_not_stored() {
        let c = ContentCache::default();
        let epoch = c.epoch.load(Ordering::Acquire);
        c.invalidate(["a.txt"]); // the file changed while it was being read
        c.store("a.txt", Cached::Text(b"old".to_vec().into()), epoch);
        assert!(c.get("a.txt").is_none());
        let epoch = c.epoch.load(Ordering::Acquire);
        c.store("a.txt", Cached::Text(b"new".to_vec().into()), epoch);
        assert_eq!(text(&c, "a.txt").as_deref(), Some("new"));
    }
}
