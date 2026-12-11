//! Inquire: workspace search and replace on ripgrep's crates.
//!
//! Search walks the workspace in parallel with the same ignore rules as the index, runs
//! `grep-searcher` per file, and streams file results to the webview over a Tauri `Channel`,
//! flushed every 16 ms so the first hits paint as soon as they exist. Every search is a cancellable
//! job. Replace re-reads each chosen file, decodes it with its detected encoding, applies the same
//! regex, and writes it back in the same encoding, BOM and line endings.

use crate::fs::encoding;
use crate::jobs::{CancelToken, Jobs};
use crate::workspace::cache::{Cached, ContentCache};
use crate::workspace::{Index, Workspace, rel_path, walker};
use grep_matcher::Matcher as _;
use grep_regex::{RegexMatcher, RegexMatcherBuilder};
use grep_searcher::{BinaryDetection, Searcher, SearcherBuilder, Sink, SinkMatch};
use ignore::WalkState;
use ignore::overrides::{Override, OverrideBuilder};
use parking_lot::{Mutex, RwLock};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use std::time::{Duration, Instant};
use tauri::State;
use tauri::ipc::Channel;

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Query {
    pub pattern: String,
    pub regex: bool,
    pub match_case: bool,
    pub whole_word: bool,
    /// Comma-separated globs, e.g. `src, *.ts`.
    pub include: String,
    pub exclude: String,
    pub max_matches: Option<usize>,
    /// Relative paths to search first (open files), so their results arrive first.
    #[serde(default)]
    pub priority: Vec<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LineHit {
    /// 1-based line number.
    pub line: u64,
    /// UTF-16 column of the first match in the full line (for jumping the editor there).
    pub col: u32,
    /// The line (or a window of it, for very long lines), without its line ending.
    pub preview: String,
    /// Match ranges within `preview`, in UTF-16 code units.
    pub ranges: Vec<[u32; 2]>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FileHits {
    pub path: String,
    pub hits: Vec<LineHit>,
}

#[derive(Serialize, Clone)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "kind"
)]
pub enum InquireEvent {
    /// `at_ms`: time since the command arrived, for the bench.
    Files {
        files: Vec<FileHits>,
        at_ms: u64,
    },
    Done {
        files: usize,
        matches: usize,
        limit_hit: bool,
        cancelled: bool,
        elapsed_ms: u64,
    },
    Error {
        message: String,
    },
}

const PREVIEW_CHARS: usize = 240;
const PREVIEW_LEAD: usize = 40;

/// Error message suitable for the panel (invalid regex, bad glob).
fn build_matcher(q: &Query) -> Result<RegexMatcher, String> {
    RegexMatcherBuilder::new()
        .case_insensitive(!q.match_case)
        .word(q.whole_word)
        .fixed_strings(!q.regex)
        .crlf(true)
        .line_terminator(Some(b'\n'))
        .build(&q.pattern)
        .map_err(|e| format!("Invalid search: {e}"))
}

/// Same semantics as `build_matcher`, for replace (whole-text, per-line anchors).
fn build_regex(q: &Query) -> Result<regex::Regex, String> {
    let core = if q.regex {
        q.pattern.clone()
    } else {
        regex::escape(&q.pattern)
    };
    let pat = if q.whole_word {
        format!(r"\b(?:{core})\b")
    } else {
        core
    };
    regex::RegexBuilder::new(&pat)
        .case_insensitive(!q.match_case)
        .multi_line(true)
        .crlf(true)
        .build()
        .map_err(|e| format!("Invalid search: {e}"))
}

/// Turns the include/exclude boxes into overrides. A bare name (`src`, `node_modules`) means that
/// folder or file anywhere; anything with glob characters or a slash is used as written.
fn globs(root: &Path, include: &str, exclude: &str) -> Result<Override, String> {
    let mut b = OverrideBuilder::new(root);
    let expand = |g: &str| -> Vec<String> {
        let g = g.trim().trim_start_matches("./").replace('\\', "/");
        if g.is_empty() {
            return vec![];
        }
        if g.contains(['*', '?', '[', '{']) {
            return vec![g.clone(), format!("{}/**", g.trim_end_matches('/'))];
        }
        let g = g.trim_end_matches('/');
        if g.contains('/') {
            vec![g.to_string(), format!("{g}/**")]
        } else {
            vec![format!("**/{g}"), format!("**/{g}/**")]
        }
    };
    for g in include.split(',').flat_map(expand) {
        b.add(&g).map_err(|e| format!("Bad include glob: {e}"))?;
    }
    for g in exclude.split(',').flat_map(expand) {
        b.add(&format!("!{g}"))
            .map_err(|e| format!("Bad exclude glob: {e}"))?;
    }
    b.build().map_err(|e| format!("Bad glob: {e}"))
}

fn utf16_len(s: &str) -> u32 {
    s.encode_utf16().count() as u32
}

/// Builds the preview for one matching line: the whole line, or a window around the first match
/// when the line is long (minified files). Ranges are converted to UTF-16 for the webview.
fn line_hit(line_no: u64, raw: &[u8], byte_ranges: &[(usize, usize)]) -> LineHit {
    let line = String::from_utf8_lossy(raw);
    let line = line.trim_end_matches(['\n', '\r']);
    let first = byte_ranges
        .first()
        .map(|r| r.0.min(line.len()))
        .unwrap_or(0);
    let floor = |i: usize| {
        (0..=i.min(line.len()))
            .rev()
            .find(|&j| line.is_char_boundary(j))
            .unwrap_or(0)
    };
    let col = utf16_len(&line[..floor(first)]);
    let (start, end) = if line.chars().count() <= PREVIEW_CHARS {
        (0, line.len())
    } else {
        let lead_start = line[..floor(first)]
            .char_indices()
            .rev()
            .nth(PREVIEW_LEAD - 1)
            .map(|(i, _)| i)
            .unwrap_or(0);
        let end = line[lead_start..]
            .char_indices()
            .nth(PREVIEW_CHARS)
            .map(|(i, _)| lead_start + i)
            .unwrap_or(line.len());
        (lead_start, end)
    };
    let preview = &line[start..end];
    let ranges = byte_ranges
        .iter()
        .filter(|(s, e)| *s >= start && *e <= end && s < e)
        .map(|(s, e)| {
            [
                utf16_len(&line[start..floor(*s)]),
                utf16_len(&line[start..floor(*e)]),
            ]
        })
        .collect();
    LineHit {
        line: line_no,
        col,
        preview: preview.to_string(),
        ranges,
    }
}

struct FileSink<'a> {
    matcher: &'a RegexMatcher,
    hits: Vec<LineHit>,
    matches: usize,
    budget: &'a AtomicUsize,
    cancel: &'a CancelToken,
}

impl Sink for FileSink<'_> {
    type Error = std::io::Error;

    fn matched(&mut self, _s: &Searcher, m: &SinkMatch<'_>) -> Result<bool, Self::Error> {
        let bytes = m.bytes();
        let mut ranges = Vec::new();
        let _ = self.matcher.find_iter(bytes, |mm| {
            ranges.push((mm.start(), mm.end()));
            true
        });
        if ranges.is_empty() {
            ranges.push((0, 0));
        }
        let n = ranges.len();
        self.matches += n;
        self.hits
            .push(line_hit(m.line_number().unwrap_or(0), bytes, &ranges));
        let before = self
            .budget
            .try_update(Ordering::Relaxed, Ordering::Relaxed, |b| {
                Some(b.saturating_sub(n))
            })
            .unwrap_or(0);
        Ok(before > n && !self.cancel.is_cancelled())
    }
}

pub struct SearchOutcome {
    pub files: usize,
    pub matches: usize,
    pub limit_hit: bool,
    pub cancelled: bool,
}

/// Which files a search reads.
pub enum Files {
    /// Walk the folder, applying ignore rules (used before the index is complete).
    Walk,
    /// Paths relative to the root, already filtered by ignore rules (the workspace index), in the
    /// order to search them.
    #[cfg(test)]
    List(Vec<String>),
    /// The live workspace index, with some paths (open files) searched first. Workers read
    /// paths straight from the index, so nothing is copied up front.
    Index {
        index: Arc<RwLock<Index>>,
        first: Vec<String>,
        /// Small files already in memory are searched there (see workspace/cache.rs).
        cache: Option<Arc<ContentCache>>,
    },
}

/// Threads for searching an index list. Opening a file is mostly waiting (antivirus scans each
/// open on Windows), so this goes past the core count.
const LIST_THREADS: usize = 32;

/// Runs a search over the walked folder, calling `emit` with batches of file results.
#[cfg(test)]
pub fn search(
    root: &Path,
    q: &Query,
    cancel: &CancelToken,
    emit: impl FnMut(Vec<FileHits>) + Send,
) -> Result<SearchOutcome, String> {
    search_in(root, q, Files::Walk, cancel, emit)
}

/// Runs a search over `files`, calling `emit` with batches of file results. Shared by the
/// command and tests.
pub fn search_in(
    root: &Path,
    q: &Query,
    files: Files,
    cancel: &CancelToken,
    mut emit: impl FnMut(Vec<FileHits>) + Send,
) -> Result<SearchOutcome, String> {
    if q.pattern.is_empty() {
        return Ok(SearchOutcome {
            files: 0,
            matches: 0,
            limit_hit: false,
            cancelled: false,
        });
    }
    let matcher = build_matcher(q)?;
    let overrides = globs(root, &q.include, &q.exclude)?;
    let max = q.max_matches.unwrap_or(20_000);
    let budget = AtomicUsize::new(max);
    let total_matches = AtomicUsize::new(0);
    let total_files = AtomicUsize::new(0);
    let pending: Mutex<Vec<FileHits>> = Mutex::new(Vec::new());
    let done = std::sync::atomic::AtomicBool::new(false);

    let new_searcher = || {
        SearcherBuilder::new()
            .binary_detection(BinaryDetection::quit(b'\x00'))
            .line_number(true)
            .bom_sniffing(true)
            .build()
    };
    let stop = || cancel.is_cancelled() || budget.load(Ordering::Relaxed) == 0;
    // Searches one file (from `bytes` when given); queues its hits when it has any.
    let search_one = |searcher: &mut Searcher, abs: &Path, rel: Option<&str>, bytes: Option<&[u8]>| {
        let mut sink = FileSink {
            matcher: &matcher,
            hits: Vec::new(),
            matches: 0,
            budget: &budget,
            cancel,
        };
        let ok = match bytes {
            Some(b) => searcher.search_slice(&matcher, b, &mut sink).is_ok(),
            None => searcher.search_path(&matcher, abs, &mut sink).is_ok(),
        };
        if ok && !sink.hits.is_empty() {
            let rel = match rel {
                Some(r) => Some(r.to_string()),
                None => rel_path(root, abs),
            };
            if let Some(path) = rel {
                total_matches.fetch_add(sink.matches, Ordering::Relaxed);
                total_files.fetch_add(1, Ordering::Relaxed);
                pending.lock().push(FileHits {
                    path,
                    hits: sink.hits,
                });
            }
        }
    };

    std::thread::scope(|scope| {
        // Flusher: hands batches to `emit`, polling quickly until the first batch goes out (so
        // first results aren't held for a full tick), then every 16 ms, and once more at the end.
        let flusher = scope.spawn(|| {
            let mut sent = false;
            loop {
                let finished = done.load(Ordering::Acquire);
                let batch = std::mem::take(&mut *pending.lock());
                if !batch.is_empty() {
                    emit(batch);
                    sent = true;
                }
                if finished {
                    break;
                }
                std::thread::sleep(Duration::from_millis(if sent { 16 } else { 2 }));
            }
        });

        match &files {
            Files::Walk => {
                let threads = std::thread::available_parallelism()
                    .map(|n| n.get())
                    .unwrap_or(4)
                    .min(12);
                walker(root)
                    .overrides(overrides.clone())
                    .threads(threads)
                    .build_parallel()
                    .run(|| {
                        let (search_one, stop) = (&search_one, &stop);
                        let mut searcher = new_searcher();
                        Box::new(move |entry| {
                            if stop() {
                                return WalkState::Quit;
                            }
                            let Ok(entry) = entry else {
                                return WalkState::Continue;
                            };
                            if entry.file_type().is_some_and(|t| t.is_file()) {
                                search_one(&mut searcher, entry.path(), None, None);
                            }
                            WalkState::Continue
                        })
                    });
            }
            Files::Index { index, first, cache } => {
                let next = AtomicUsize::new(0);
                let skip: std::collections::HashSet<&str> =
                    first.iter().map(|s| s.as_str()).collect();
                let count = first.len() + index.read().files.len();
                std::thread::scope(|workers| {
                    for _ in 0..LIST_THREADS.min(count.max(1)) {
                        workers.spawn(|| {
                            let mut searcher = new_searcher();
                            loop {
                                let i = next.fetch_add(1, Ordering::Relaxed);
                                if stop() {
                                    break;
                                }
                                let rel = if i < first.len() {
                                    first[i].clone()
                                } else {
                                    // The index can shrink while we search; the watcher reruns the search.
                                    match index.read().files.get(i - first.len()) {
                                        Some(f) => f.to_string(),
                                        None => break,
                                    }
                                };
                                if i >= first.len() && skip.contains(rel.as_str()) {
                                    continue;
                                }
                                let abs = root.join(&rel);
                                if overrides.matched(&abs, false).is_ignore() {
                                    continue;
                                }
                                // In memory, or read now and kept (not loaded yet, or changed since).
                                match cache.as_ref().and_then(|c| c.get(&rel).or_else(|| c.load(root, &rel))) {
                                    Some(Cached::Text(bytes)) => search_one(&mut searcher, &abs, Some(&rel), Some(&bytes)),
                                    Some(Cached::Binary) => {}
                                    None => search_one(&mut searcher, &abs, Some(&rel), None),
                                }
                            }
                        });
                    }
                });
            }
            #[cfg(test)]
            Files::List(list) => {
                let next = AtomicUsize::new(0);
                std::thread::scope(|workers| {
                    for _ in 0..LIST_THREADS.min(list.len().max(1)) {
                        workers.spawn(|| {
                            let mut searcher = new_searcher();
                            loop {
                                let i = next.fetch_add(1, Ordering::Relaxed);
                                if i >= list.len() || stop() {
                                    break;
                                }
                                let rel = list[i].as_str();
                                let abs = root.join(rel);
                                if overrides.matched(&abs, false).is_ignore() {
                                    continue;
                                }
                                search_one(&mut searcher, &abs, Some(rel), None);
                            }
                        });
                    }
                });
            }
        }
        done.store(true, Ordering::Release);
        let _ = flusher.join();
    });

    let matches = total_matches.load(Ordering::Relaxed);
    Ok(SearchOutcome {
        files: total_files.load(Ordering::Relaxed),
        matches,
        limit_hit: matches >= max,
        cancelled: cancel.is_cancelled(),
    })
}

#[tauri::command]
pub fn inquire_search(
    app: tauri::AppHandle,
    job_id: u64,
    query: Query,
    on_event: Channel<InquireEvent>,
    ws: State<'_, Workspace>,
    jobs: State<'_, Jobs>,
) -> Result<(), String> {
    let arrived = Instant::now();
    let (root, index) = ws.snapshot().ok_or("Open a folder to search it")?;
    let cache = ws.cache();
    // Validate up front so a bad regex is a direct error, not a stream event.
    build_matcher(&query)?;
    globs(&root, &query.include, &query.exclude)?;
    let token = jobs.start(job_id);
    std::thread::spawn(move || {
        let started = Instant::now();
        // Search the index once it's complete: no directory reads or ignore matching, and files
        // are read by more threads than the walker uses. Open files go first.
        let files = if index.read().complete {
            let first: Vec<String> = {
                let idx = index.read();
                query
                    .priority
                    .iter()
                    .filter(|p| idx.contains(p))
                    .cloned()
                    .collect()
            };
            Files::Index { index, first, cache: cache.clone() }
        } else {
            Files::Walk
        };
        let ch = on_event.clone();
        let result = search_in(&root, &query, files, &token, |files| {
            if !token.is_cancelled() {
                let _ = ch.send(InquireEvent::Files {
                    files,
                    at_ms: arrived.elapsed().as_millis() as u64,
                });
            }
        });
        let ev = match result {
            Ok(o) => InquireEvent::Done {
                files: o.files,
                matches: o.matches,
                limit_hit: o.limit_hit,
                cancelled: o.cancelled,
                elapsed_ms: started.elapsed().as_millis() as u64,
            },
            Err(message) => InquireEvent::Error { message },
        };
        let _ = on_event.send(ev);
        use tauri::Manager;
        app.state::<Jobs>().finish(job_id, &token);
    });
    Ok(())
}

/* ---------- Replace ---------- */

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PreviewLine {
    pub line: u64,
    pub before: String,
    pub after: String,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ReplaceTarget {
    /// Relative to the workspace root.
    pub path: String,
    /// Match ordinals (0-based, in file order) the user unticked.
    #[serde(default)]
    pub skip: Vec<usize>,
}

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ReplaceReport {
    pub files_changed: usize,
    pub replacements: usize,
    pub errors: Vec<String>,
}

/// Replaces in `text`, skipping match ordinals in `skip`. Returns the new text and the count.
pub fn replace_text(
    re: &regex::Regex,
    text: &str,
    replacement: &str,
    literal: bool,
    skip: &[usize],
) -> (String, usize) {
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    let mut count = 0;
    for (ordinal, caps) in re.captures_iter(text).enumerate() {
        let m = caps.get(0).unwrap();
        if m.start() == m.end() {
            continue; // never replace empty matches (e.g. `^`) across a whole file
        }
        out.push_str(&text[last..m.start()]);
        if skip.contains(&ordinal) {
            out.push_str(m.as_str());
        } else {
            if literal {
                out.push_str(replacement);
            } else {
                caps.expand(replacement, &mut out);
            }
            count += 1;
        }
        last = m.end();
    }
    out.push_str(&text[last..]);
    (out, count)
}

fn read_text(path: &Path) -> Result<encoding::Decoded, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let d = encoding::decode(&bytes);
    if d.detected.binary {
        return Err(format!("{} is binary", path.display()));
    }
    if d.lossy {
        return Err(format!(
            "{} isn't valid {}; skipped so it isn't damaged",
            path.display(),
            d.detected.encoding
        ));
    }
    Ok(d)
}

pub fn preview_file(path: &Path, q: &Query, replacement: &str) -> Result<Vec<PreviewLine>, String> {
    let re = build_regex(q)?;
    let d = read_text(path)?;
    let mut out = Vec::new();
    for (i, line) in d.text.split_inclusive('\n').enumerate() {
        let body = line.trim_end_matches(['\n', '\r']);
        if !re.is_match(body) {
            continue;
        }
        let (after, n) = replace_text(&re, body, replacement, !q.regex, &[]);
        if n > 0 {
            out.push(PreviewLine {
                line: i as u64 + 1,
                before: body.to_string(),
                after,
            });
        }
        if out.len() >= 500 {
            break;
        }
    }
    Ok(out)
}

pub fn replace_files(
    root: &Path,
    q: &Query,
    replacement: &str,
    targets: &[ReplaceTarget],
) -> Result<ReplaceReport, String> {
    let re = build_regex(q)?;
    let mut report = ReplaceReport::default();
    for t in targets {
        let path: PathBuf = root.join(t.path.replace('/', std::path::MAIN_SEPARATOR_STR));
        let d = match read_text(&path) {
            Ok(d) => d,
            Err(e) => {
                report.errors.push(e);
                continue;
            }
        };
        let (text, n) = replace_text(&re, &d.text, replacement, !q.regex, &t.skip);
        if n == 0 {
            continue;
        }
        // The decoded text kept its original line endings, so encoding it back preserves them.
        match encoding::encode(&text, &d.detected.encoding, d.detected.bom) {
            Ok(bytes) => match crate::fs::write_file(&path, &bytes) {
                Ok(_) => {
                    report.files_changed += 1;
                    report.replacements += n;
                }
                Err(e) => report.errors.push(e),
            },
            Err(e) => report.errors.push(format!("{}: {e}", path.display())),
        }
    }
    Ok(report)
}

#[tauri::command]
pub async fn inquire_replace_preview(
    path: String,
    query: Query,
    replacement: String,
    ws: State<'_, Workspace>,
) -> Result<Vec<PreviewLine>, String> {
    let (root, _) = ws.snapshot().ok_or("No folder open")?;
    tauri::async_runtime::spawn_blocking(move || {
        preview_file(
            &root.join(path.replace('/', std::path::MAIN_SEPARATOR_STR)),
            &query,
            &replacement,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn inquire_replace(
    query: Query,
    replacement: String,
    targets: Vec<ReplaceTarget>,
    ws: State<'_, Workspace>,
) -> Result<ReplaceReport, String> {
    let (root, _) = ws.snapshot().ok_or("No folder open")?;
    tauri::async_runtime::spawn_blocking(move || {
        replace_files(&root, &query, &replacement, &targets)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::tempdir::TempDir;
    use std::sync::Arc;

    fn q(pattern: &str) -> Query {
        Query {
            pattern: pattern.into(),
            ..Default::default()
        }
    }

    fn run(root: &Path, query: &Query) -> (Vec<FileHits>, SearchOutcome) {
        let all = Arc::new(Mutex::new(Vec::new()));
        let sink = all.clone();
        let o = search(root, query, &CancelToken::default(), move |f| {
            sink.lock().extend(f)
        })
        .unwrap();
        let mut files = std::mem::take(&mut *all.lock());
        files.sort_by(|a, b| a.path.cmp(&b.path));
        (files, o)
    }

    fn fixture() -> TempDir {
        let t = TempDir::new();
        let r = t.path();
        std::fs::create_dir_all(r.join("src")).unwrap();
        std::fs::create_dir_all(r.join("build")).unwrap();
        std::fs::write(r.join(".gitignore"), "build/\n").unwrap();
        std::fs::write(r.join("src/a.ts"), "const Foo = 1;\r\nfoo(Foo, food);\r\n").unwrap();
        std::fs::write(r.join("src/b.rs"), "fn foo() {}\n").unwrap();
        std::fs::write(r.join("build/out.ts"), "foo\n").unwrap();
        std::fs::write(r.join("bin.dat"), b"foo\x00\x01").unwrap();
        // UTF-16 LE with BOM: ripgrep's BOM sniffing transcodes it for searching.
        let mut u16 = vec![0xFF, 0xFE];
        u16.extend("say foo\n".encode_utf16().flat_map(|c| c.to_le_bytes()));
        std::fs::write(r.join("wide.txt"), u16).unwrap();
        t
    }

    /// Results through the index with a filled content cache must equal a plain walk from disk,
    /// including the binary file (skipped), UTF-16 (left on disk and transcoded) and CRLF lines.
    #[test]
    fn cached_search_matches_disk_search() {
        let t = fixture();
        let r = t.path();
        std::fs::write(r.join("bom.ts"), b"\xEF\xBB\xBFfoo first\n").unwrap();
        let mut index = Index::default();
        let list: Vec<String> = walker(r)
            .build()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_type().is_some_and(|t| t.is_file()))
            .filter_map(|e| rel_path(r, e.path()))
            .collect();
        for p in &list {
            index.add_for_test(p);
        }
        let cache = Arc::new(ContentCache::default());
        cache.fill(r, &list, &CancelToken::default());
        let index = Arc::new(RwLock::new(index));
        for query in [q("foo"), Query { pattern: "^foo".into(), regex: true, ..Default::default() }] {
            let (disk, d) = run(r, &query);
            let got = Arc::new(Mutex::new(Vec::new()));
            let sink = got.clone();
            let files = Files::Index { index: index.clone(), first: vec![], cache: Some(cache.clone()) };
            let o = search_in(r, &query, files, &CancelToken::default(), move |f| sink.lock().extend(f)).unwrap();
            let mut got = std::mem::take(&mut *got.lock());
            got.sort_by(|a, b| a.path.cmp(&b.path));
            assert_eq!(format!("{got:?}"), format!("{disk:?}"), "query {:?}", query.pattern);
            assert_eq!((o.files, o.matches), (d.files, d.matches));
        }
    }

    #[test]
    fn literal_search_respects_ignores_and_skips_binary() {
        let t = fixture();
        let (files, o) = run(t.path(), &q("foo"));
        let paths: Vec<&str> = files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(paths, vec!["src/a.ts", "src/b.rs", "wide.txt"]);
        // Case-insensitive by default: Foo, foo, Foo, food on two lines of a.ts.
        let a = &files[0];
        assert_eq!(a.hits.len(), 2);
        assert_eq!(a.hits[1].preview, "foo(Foo, food);");
        assert_eq!(a.hits[1].ranges, vec![[0, 3], [4, 7], [9, 12]]);
        assert_eq!(o.matches, 6);
    }

    #[test]
    fn case_word_regex_and_globs() {
        let t = fixture();
        let (files, _) = run(
            t.path(),
            &Query {
                pattern: "Foo".into(),
                match_case: true,
                whole_word: true,
                ..Default::default()
            },
        );
        assert_eq!(files.len(), 1);
        assert_eq!(
            files[0].hits.iter().map(|h| h.ranges.len()).sum::<usize>(),
            2
        );
        let (files, _) = run(
            t.path(),
            &Query {
                pattern: r"fo+\(".into(),
                regex: true,
                include: "*.rs".into(),
                ..Default::default()
            },
        );
        assert_eq!(
            files.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(),
            vec!["src/b.rs"]
        );
        let (files, _) = run(
            t.path(),
            &Query {
                pattern: "foo".into(),
                exclude: "src".into(),
                ..Default::default()
            },
        );
        assert_eq!(
            files.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(),
            vec!["wide.txt"]
        );
        assert!(
            search(
                t.path(),
                &Query {
                    pattern: "(".into(),
                    regex: true,
                    ..Default::default()
                },
                &CancelToken::default(),
                |_| {}
            )
            .is_err()
        );
    }

    #[test]
    fn cancelled_search_stops() {
        let t = fixture();
        let token = CancelToken::default();
        token.cancel();
        let o = search(t.path(), &q("foo"), &token, |_| {}).unwrap();
        assert!(o.cancelled);
        assert_eq!(o.matches, 0);
    }

    #[test]
    fn long_lines_get_a_window_with_utf16_ranges() {
        let line = format!("{}é target{}", "x".repeat(500), "y".repeat(500));
        let start = line.find("target").unwrap();
        let h = line_hit(7, line.as_bytes(), &[(start, start + 6)]);
        assert!(h.preview.chars().count() <= PREVIEW_CHARS);
        let [s, e] = h.ranges[0];
        let p16: Vec<u16> = h.preview.encode_utf16().collect();
        assert_eq!(
            String::from_utf16(&p16[s as usize..e as usize]).unwrap(),
            "target"
        );
        assert_eq!(h.col, 502);
    }

    #[test]
    fn replace_preserves_encoding_bom_and_crlf_and_honours_skips() {
        let t = fixture();
        let r = t.path();
        let cp: Vec<u8> =
            encoding::encode("café foo\r\nfoo crème\r\n", "windows-1252", false).unwrap();
        std::fs::write(r.join("legacy.txt"), &cp).unwrap();
        std::fs::write(r.join("bom.txt"), b"\xEF\xBB\xBFfoo foo\n").unwrap();
        let report = replace_files(
            r,
            &q("foo"),
            "bär",
            &[
                ReplaceTarget {
                    path: "legacy.txt".into(),
                    skip: vec![],
                },
                ReplaceTarget {
                    path: "bom.txt".into(),
                    skip: vec![1],
                },
                ReplaceTarget {
                    path: "bin.dat".into(),
                    skip: vec![],
                },
            ],
        )
        .unwrap();
        assert_eq!(report.files_changed, 2);
        assert_eq!(report.replacements, 3);
        assert_eq!(
            report.errors.len(),
            1,
            "binary file is reported, not touched"
        );
        assert_eq!(
            std::fs::read(r.join("legacy.txt")).unwrap(),
            encoding::encode("café bär\r\nbär crème\r\n", "windows-1252", false).unwrap()
        );
        assert_eq!(
            std::fs::read(r.join("bom.txt")).unwrap(),
            "\u{FEFF}bär foo\n".as_bytes()
        );
    }

    #[test]
    fn regex_replace_expands_groups_and_preview_lists_lines() {
        let t = fixture();
        let query = Query {
            pattern: r"fn (\w+)".into(),
            regex: true,
            ..Default::default()
        };
        let p = preview_file(&t.path().join("src/b.rs"), &query, "fn renamed_$1").unwrap();
        assert_eq!(
            p,
            vec![PreviewLine {
                line: 1,
                before: "fn foo() {}".into(),
                after: "fn renamed_foo() {}".into()
            }]
        );
        let re = build_regex(&Query {
            pattern: "^".into(),
            regex: true,
            ..Default::default()
        })
        .unwrap();
        assert_eq!(
            replace_text(&re, "a\nb", "x", false, &[]).1,
            0,
            "empty matches are never replaced"
        );
    }
}

/// Manual timing on the bench fixture (not part of the normal suite):
/// `FONTAINE_BENCH_WS=%TEMP%\fontaine-bench\workspace-50k cargo test --release inquire_timing -- --ignored --nocapture`
#[cfg(test)]
mod timing {
    use super::*;

    #[test]
    #[ignore]
    fn inquire_timing() {
        let Ok(ws) = std::env::var("FONTAINE_BENCH_WS") else {
            return;
        };
        let root = Path::new(&ws);
        let list: Vec<String> = crate::workspace::walker(root)
            .build()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_type().is_some_and(|t| t.is_file()))
            .filter_map(|e| rel_path(root, e.path()))
            .collect();
        for pattern in ["fontaineNeedle", "compute", "zzzz_nothing"] {
            for run in 0..6 {
                // Worst case: start just past a needle file, so the nearest is ~2,500 files away.
                let start = list
                    .iter()
                    .position(|p| {
                        p.contains("fontaineNeedle")
                            || std::fs::read_to_string(root.join(p))
                                .is_ok_and(|t| t.contains("fontaineNeedle"))
                    })
                    .unwrap_or(0)
                    + 1;
                let mut rotated = list.clone();
                rotated.rotate_left(start);
                let files = if run < 3 {
                    Files::Walk
                } else {
                    Files::List(rotated)
                };
                let t0 = Instant::now();
                let first = Mutex::new(None::<Duration>);
                let q = Query {
                    pattern: pattern.into(),
                    ..Default::default()
                };
                let o = search_in(root, &q, files, &CancelToken::default(), |_| {
                    first.lock().get_or_insert(t0.elapsed());
                })
                .unwrap();
                println!(
                    "{pattern:>16} run {run}: first {:?}, total {:?}, {} matches",
                    first.lock().unwrap_or_default(),
                    t0.elapsed(),
                    o.matches
                );
            }
        }
    }
}

#[cfg(test)]
mod io_probe {
    use std::{
        path::PathBuf,
        sync::atomic::{AtomicUsize, Ordering},
        time::Instant,
    };

    #[test]
    #[ignore]
    fn io_probe() {
        let Ok(ws) = std::env::var("FONTAINE_BENCH_WS") else {
            return;
        };
        let t = Instant::now();
        let files: Vec<PathBuf> = crate::workspace::walker(std::path::Path::new(&ws))
            .build()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_type().is_some_and(|t| t.is_file()))
            .map(|e| e.into_path())
            .collect();
        println!("serial walk: {:?} ({} files)", t.elapsed(), files.len());
        for threads in [1usize, 4, 12, 16, 32, 64] {
            let next = AtomicUsize::new(0);
            let limit = if threads == 1 { 5000 } else { files.len() };
            let t = Instant::now();
            std::thread::scope(|s| {
                for _ in 0..threads {
                    s.spawn(|| {
                        loop {
                            let i = next.fetch_add(1, Ordering::Relaxed);
                            if i >= limit {
                                break;
                            }
                            let _ = std::fs::read(&files[i]);
                        }
                    });
                }
            });
            println!("read {limit} with {threads:>2} threads: {:?}", t.elapsed());
        }
    }
}
