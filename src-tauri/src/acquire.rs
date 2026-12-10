//! Acquire: fuzzy file matching over the workspace index (nucleo, the matcher Helix uses).
//! One synchronous call per keystroke; 50k paths take a few milliseconds, so there is nothing to
//! cancel. Matches in the file name outrank matches spread across folders, as in VS Code.

use crate::workspace::{Index, Workspace};
use nucleo_matcher::pattern::{CaseMatching, Normalization, Pattern};
use nucleo_matcher::{Config, Matcher, Utf32Str, Utf32String};
use parking_lot::Mutex;
use serde::Serialize;
use std::cmp::Reverse;
use std::collections::BinaryHeap;
use tauri::State;

/// One matcher per scoring thread (a matcher holds scratch memory and isn't shareable).
pub struct AcquireMatcher(Mutex<Vec<Matcher>>);

/// Below this many paths a single thread is quicker than spawning more.
const PARALLEL_MIN: usize = 4096;

pub fn matchers() -> Vec<Matcher> {
    let n = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .clamp(1, 8);
    (0..n)
        .map(|_| Matcher::new(Config::DEFAULT.match_paths()))
        .collect()
}

impl Default for AcquireMatcher {
    fn default() -> Self {
        Self(Mutex::new(matchers()))
    }
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    /// Relative to the workspace root, `/`-separated.
    pub path: String,
    pub score: u32,
    /// Matched character positions in `path`, for highlighting.
    pub indices: Vec<u32>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AcquireResult {
    pub hits: Vec<Hit>,
    /// How many paths matched in total (only the top `limit` are returned).
    pub matched: usize,
    pub indexed: usize,
    pub complete: bool,
    pub micros: u64,
}

fn basename_start(s: Utf32Str<'_>) -> usize {
    let n = s.len();
    (0..n)
        .rev()
        .find(|&i| s.get(i as u32) == '/')
        .map(|i| i + 1)
        .unwrap_or(0)
}

type Best = BinaryHeap<Reverse<(u32, Reverse<usize>, usize)>>;

/// Scores `files` (which start at `offset` in the index), keeping the best `limit` in a min-heap
/// of (score, shorter path wins ties, index). Returns the heap and how many matched.
fn score_chunk(
    files: &[Utf32String],
    offset: usize,
    pattern: &Pattern,
    name_bonus: bool,
    matcher: &mut Matcher,
    limit: usize,
) -> (Best, usize) {
    let mut heap: Best = BinaryHeap::with_capacity(limit + 1);
    let mut matched = 0usize;
    for (i, f) in files.iter().enumerate() {
        let s = f.slice(..);
        let Some(full) = pattern.score(s, matcher) else {
            continue;
        };
        matched += 1;
        let mut score = full;
        if name_bonus {
            let start = basename_start(s);
            if let Some(name) = pattern.score(s.slice(start..), matcher) {
                score += name;
            }
        }
        heap.push(Reverse((score, Reverse(s.len()), offset + i)));
        if heap.len() > limit {
            heap.pop();
        }
    }
    (heap, matched)
}

pub fn query_index(
    index: &Index,
    matchers: &mut [Matcher],
    query: &str,
    limit: usize,
) -> AcquireResult {
    let started = std::time::Instant::now();
    let pattern = Pattern::parse(query, CaseMatching::Smart, Normalization::Smart);
    // Queries without a separator are about the file name: weight a name match on top of the
    // whole-path score so `main` ranks src/main.rs above m/a/i/n.
    let name_bonus = !query.contains('/') && !query.contains('\\');
    let files = &index.files;
    let (heap, matched) = if files.len() < PARALLEL_MIN || matchers.len() < 2 {
        score_chunk(files, 0, &pattern, name_bonus, &mut matchers[0], limit)
    } else {
        let size = files.len().div_ceil(matchers.len());
        let pattern = &pattern;
        let parts: Vec<(Best, usize)> = std::thread::scope(|scope| {
            let handles: Vec<_> = files
                .chunks(size)
                .zip(matchers.iter_mut())
                .enumerate()
                .map(|(n, (chunk, m))| {
                    scope.spawn(move || score_chunk(chunk, n * size, pattern, name_bonus, m, limit))
                })
                .collect();
            handles
                .into_iter()
                .map(|h| h.join().expect("acquire scoring thread"))
                .collect()
        });
        let mut heap: Best = BinaryHeap::with_capacity(limit * parts.len());
        let mut matched = 0;
        for (h, m) in parts {
            matched += m;
            heap.extend(h);
        }
        (heap, matched)
    };
    let matcher = &mut matchers[0];
    let mut ranked: Vec<(u32, usize)> = heap
        .into_iter()
        .map(|Reverse((score, _, i))| (score, i))
        .collect();
    ranked.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| index.files[a.1].len().cmp(&index.files[b.1].len()))
            .then(a.1.cmp(&b.1))
    });
    ranked.truncate(limit);
    let mut indices = Vec::new();
    let hits = ranked
        .into_iter()
        .map(|(score, i)| {
            let f = &index.files[i];
            let s = f.slice(..);
            indices.clear();
            let start = basename_start(s);
            // Prefer highlighting inside the file name when the name alone matches.
            let in_name = name_bonus
                && pattern
                    .indices(s.slice(start..), matcher, &mut indices)
                    .is_some();
            if in_name {
                for x in indices.iter_mut() {
                    *x += start as u32;
                }
            } else {
                indices.clear();
                pattern.indices(s, matcher, &mut indices);
            }
            indices.sort_unstable();
            indices.dedup();
            Hit {
                path: f.to_string(),
                score,
                indices: indices.clone(),
            }
        })
        .collect();
    AcquireResult {
        hits,
        matched,
        indexed: index.files.len(),
        complete: index.complete,
        micros: started.elapsed().as_micros() as u64,
    }
}

#[tauri::command]
pub fn acquire_query(
    query: String,
    limit: Option<usize>,
    ws: State<'_, Workspace>,
    m: State<'_, AcquireMatcher>,
) -> Option<AcquireResult> {
    let (_, index) = ws.snapshot()?;
    let index = index.read();
    let mut matchers = m.0.lock();
    Some(query_index(
        &index,
        &mut matchers,
        query.trim(),
        limit.unwrap_or(50).min(500),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn index(paths: &[&str]) -> Index {
        let mut idx = Index::default();
        for p in paths {
            idx.add_for_test(p);
        }
        idx
    }

    #[test]
    fn file_name_matches_rank_first() {
        let idx = index(&[
            "m/a/i/n/x.txt",
            "src/main.rs",
            "docs/maintenance/notes.md",
            "src/domain.rs",
        ]);
        let mut m = matchers();
        let r = query_index(&idx, &mut m, "main", 10);
        assert_eq!(r.hits[0].path, "src/main.rs");
        // Highlight sits in the file name: "main" at 4..8.
        assert_eq!(r.hits[0].indices, vec![4, 5, 6, 7]);
        assert_eq!(r.matched, 4);
    }

    #[test]
    fn path_queries_and_limits() {
        let idx = index(&["src/a/mod.rs", "src/b/mod.rs", "tests/a/mod.rs"]);
        let mut m = matchers();
        let r = query_index(&idx, &mut m, "src/a", 1);
        assert_eq!(r.hits.len(), 1);
        assert_eq!(r.hits[0].path, "src/a/mod.rs");
        assert!(query_index(&idx, &mut m, "zzz", 10).hits.is_empty());
    }

    #[test]
    fn fifty_thousand_paths_stay_fast() {
        let mut idx = Index::default();
        for i in 0..50_000 {
            idx.add_for_test(&format!(
                "pkg{}/src/module_{}/file_{}.ts",
                i % 97,
                i % 1013,
                i
            ));
        }
        let mut m = matchers();
        let t = std::time::Instant::now();
        for q in ["f", "fi", "fil", "file_4", "file_42", "mod13 file"] {
            let r = query_index(&idx, &mut m, q, 50);
            assert!(!r.hits.is_empty());
        }
        // Debug builds are ~10x slower than release; this guards against accidental O(n^2).
        assert!(t.elapsed().as_millis() < 3000, "{:?}", t.elapsed());
    }
}

/// Manual timing on the bench fixture:
/// `FONTAINE_BENCH_WS=%TEMP%\fontaine-bench\workspace-50k cargo test --release acquire_timing -- --ignored --nocapture`
#[cfg(test)]
mod timing {
    use super::*;

    #[test]
    #[ignore]
    fn acquire_timing() {
        let Ok(ws) = std::env::var("FONTAINE_BENCH_WS") else {
            return;
        };
        let root = std::path::Path::new(&ws);
        let mut idx = Index::default();
        for e in crate::workspace::walker(root)
            .build()
            .filter_map(|e| e.ok())
        {
            if e.file_type().is_some_and(|t| t.is_file()) {
                if let Some(r) = crate::workspace::rel_path(root, e.path()) {
                    idx.add_for_test(&r);
                }
            }
        }
        let mut m = matchers();
        for text in ["pkg12 mod07 file4", "computefile", "src/module1"] {
            let mut worst = 0u64;
            let mut total = 0u64;
            for i in 1..=text.len() {
                let r = query_index(&idx, &mut m, &text[..i], 50);
                worst = worst.max(r.micros);
                total += r.micros;
            }
            println!(
                "{text:>20}: mean {} us, worst {} us",
                total / text.len() as u64,
                worst
            );
        }
    }
}
