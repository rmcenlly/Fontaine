//! Parser for `git status --porcelain=v2 -z --branch --show-stash`.
//!
//! Records are NUL-separated. Rename records (`2`) carry their original path as the next record.
//! Paths are raw (no quoting with `-z`) and relative to the repository's top level.

use serde::Serialize;

#[derive(Debug, Default, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Branch {
    /// Commit id of HEAD, or None before the first commit.
    pub oid: Option<String>,
    /// Branch name, or None when HEAD is detached.
    pub head: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Changed,
    Renamed,
    Conflict,
    Untracked,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub path: String,
    pub orig_path: Option<String>,
    /// Index (staged) state: one of `.MTADRCU`, `.` meaning unchanged.
    pub index: char,
    /// Working tree state, same alphabet.
    pub worktree: char,
    pub kind: Kind,
    pub submodule: bool,
}

#[derive(Debug, Default, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub branch: Branch,
    pub entries: Vec<Entry>,
    pub stashes: u32,
    /// More entries than `limit`; the list was cut short.
    pub truncated: bool,
}

/// Parses porcelain v2 output. At most `limit` entries are kept.
pub fn parse(out: &[u8], limit: usize) -> Status {
    let text = String::from_utf8_lossy(out);
    let mut st = Status::default();
    let mut records = text.split('\0').filter(|r| !r.is_empty());
    while let Some(rec) = records.next() {
        if let Some(h) = rec.strip_prefix("# ") {
            header(&mut st, h);
            continue;
        }
        let (tag, rest) = rec.split_at(1);
        let rest = rest.strip_prefix(' ').unwrap_or(rest);
        let entry = match tag {
            "1" => ordinary(rest, 7).map(|(xy, sub, path)| entry(xy, sub, path, None, Kind::Changed)),
            "2" => {
                let orig = records.next().map(str::to_string);
                ordinary(rest, 8).map(|(xy, sub, path)| entry(xy, sub, path, orig, Kind::Renamed))
            }
            "u" => ordinary(rest, 9).map(|(xy, sub, path)| entry(xy, sub, path, None, Kind::Conflict)),
            "?" => Some(Entry {
                path: rest.to_string(),
                orig_path: None,
                index: '.',
                worktree: '?',
                kind: Kind::Untracked,
                submodule: false,
            }),
            _ => None, // "!" (ignored) and anything unknown
        };
        if let Some(e) = entry {
            if st.entries.len() >= limit {
                st.truncated = true;
            } else {
                st.entries.push(e);
            }
        }
    }
    st
}

fn header(st: &mut Status, h: &str) {
    let (key, value) = h.split_once(' ').unwrap_or((h, ""));
    match key {
        "branch.oid" => st.branch.oid = (value != "(initial)").then(|| value.to_string()),
        "branch.head" => st.branch.head = (value != "(detached)").then(|| value.to_string()),
        "branch.upstream" => st.branch.upstream = Some(value.to_string()),
        "branch.ab" => {
            for part in value.split(' ') {
                if let Some(n) = part.strip_prefix('+') {
                    st.branch.ahead = n.parse().unwrap_or(0);
                } else if let Some(n) = part.strip_prefix('-') {
                    st.branch.behind = n.parse().unwrap_or(0);
                }
            }
        }
        "stash" => st.stashes = value.parse().unwrap_or(0),
        _ => {}
    }
}

/// Splits `<XY> <sub> <fields…> <path>`, where `fields` is the number of space-separated fields
/// before the path (the path itself may contain spaces).
fn ordinary(rest: &str, fields: usize) -> Option<(&str, &str, &str)> {
    let mut parts = rest.splitn(fields + 1, ' ');
    let xy = parts.next()?;
    let sub = parts.next()?;
    let path = parts.nth(fields - 2)?;
    (xy.len() == 2).then_some((xy, sub, path))
}

fn entry(xy: &str, sub: &str, path: &str, orig: Option<String>, kind: Kind) -> Entry {
    let mut c = xy.chars();
    Entry {
        path: path.to_string(),
        orig_path: orig,
        index: c.next().unwrap_or('.'),
        worktree: c.next().unwrap_or('.'),
        kind,
        submodule: sub.starts_with('S'),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(s: &str) -> Status {
        parse(s.as_bytes(), 1000)
    }

    #[test]
    fn branch_headers() {
        let st = run("# branch.oid 1234abcd\0# branch.head main\0# branch.upstream origin/main\0# branch.ab +2 -5\0# stash 3\0");
        assert_eq!(
            st.branch,
            Branch { oid: Some("1234abcd".into()), head: Some("main".into()), upstream: Some("origin/main".into()), ahead: 2, behind: 5 }
        );
        assert_eq!(st.stashes, 3);
    }

    #[test]
    fn initial_and_detached() {
        let st = run("# branch.oid (initial)\0# branch.head (detached)\0");
        assert_eq!(st.branch.oid, None);
        assert_eq!(st.branch.head, None);
    }

    #[test]
    fn ordinary_with_spaces_and_unicode() {
        let st = run("1 .M N... 100644 100644 100644 aaa bbb dir with space/café é.txt\x001 A. N... 000000 100644 100644 000 ccc new.rs\0");
        assert_eq!(st.entries.len(), 2);
        assert_eq!(st.entries[0].path, "dir with space/café é.txt");
        assert_eq!((st.entries[0].index, st.entries[0].worktree), ('.', 'M'));
        assert_eq!((st.entries[1].index, st.entries[1].worktree), ('A', '.'));
        assert_eq!(st.entries[1].kind, Kind::Changed);
    }

    #[test]
    fn renames_take_the_next_record() {
        let st = run("2 R. N... 100644 100644 100644 aaa aaa R100 new name.txt\0old name.txt\0? after.txt\0");
        assert_eq!(st.entries[0].kind, Kind::Renamed);
        assert_eq!(st.entries[0].path, "new name.txt");
        assert_eq!(st.entries[0].orig_path.as_deref(), Some("old name.txt"));
        assert_eq!(st.entries[1].path, "after.txt");
        assert_eq!(st.entries[1].kind, Kind::Untracked);
    }

    #[test]
    fn conflicts() {
        let st = run("u UU N... 100644 100644 100644 100644 aaa bbb ccc src/both.rs\0u AA N... 000000 100644 100644 100644 000 bbb ccc added both.rs\0");
        assert!(st.entries.iter().all(|e| e.kind == Kind::Conflict));
        assert_eq!(st.entries[1].path, "added both.rs");
        assert_eq!((st.entries[0].index, st.entries[0].worktree), ('U', 'U'));
    }

    #[test]
    fn submodules_and_ignored() {
        let st = run("1 .M SC.. 160000 160000 160000 aaa aaa vendor/lib\0! target/\0");
        assert_eq!(st.entries.len(), 1);
        assert!(st.entries[0].submodule);
    }

    #[test]
    fn truncates_at_the_limit() {
        let st = parse(b"? a\0? b\0? c\0", 2);
        assert_eq!(st.entries.len(), 2);
        assert!(st.truncated);
    }
}
