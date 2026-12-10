//! File commands. File contents cross the IPC boundary as raw bytes framed as
//! `[u32 LE meta length][meta JSON][payload]`, so large files are never JSON-escaped.

pub mod encoding;
pub mod watch;

use encoding::Eol;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use tauri::ipc::{InvokeBody, Request, Response};

/// Files above this size are refused unless explicitly forced (read-only prompt in the UI).
pub const HARD_LIMIT: u64 = 256 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileMeta {
    pub path: String,
    pub size: u64,
    pub mtime_ms: u64,
    pub encoding: String,
    pub bom: bool,
    pub eol: Eol,
    pub mixed_eol: bool,
    pub binary: bool,
    pub lossy: bool,
    pub readonly: bool,
    /// Longest line in bytes; very long lines trigger large-file mode in the editor.
    pub max_line_len: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stat {
    pub exists: bool,
    pub size: u64,
    pub mtime_ms: u64,
    pub is_dir: bool,
}

fn mtime_ms(md: &std::fs::Metadata) -> u64 {
    md.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn frame(meta: &impl Serialize, payload: &[u8]) -> Vec<u8> {
    let meta = serde_json::to_vec(meta).expect("meta serialises");
    let mut out = Vec::with_capacity(4 + meta.len() + payload.len());
    out.extend_from_slice(&(meta.len() as u32).to_le_bytes());
    out.extend_from_slice(&meta);
    out.extend_from_slice(payload);
    out
}

pub fn unframe(body: &[u8]) -> Result<(&[u8], &[u8]), String> {
    if body.len() < 4 {
        return Err("Malformed request".into());
    }
    let len = u32::from_le_bytes(body[..4].try_into().unwrap()) as usize;
    if body.len() < 4 + len {
        return Err("Malformed request".into());
    }
    Ok((&body[4..4 + len], &body[4 + len..]))
}

fn io_err(path: &Path, e: std::io::Error) -> String {
    use std::io::ErrorKind::*;
    let what = match e.kind() {
        NotFound => "File not found".to_string(),
        PermissionDenied => "Permission denied".to_string(),
        _ => e.to_string(),
    };
    format!("{what}: {}", path.display())
}

/// Reads and decodes a file. `encoding` forces a specific encoding ("Reopen with encoding").
#[tauri::command]
pub async fn open_file(
    path: String,
    encoding: Option<String>,
    force: Option<bool>,
) -> Result<Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = PathBuf::from(&path);
        let md = std::fs::metadata(&p).map_err(|e| io_err(&p, e))?;
        if md.is_dir() {
            return Err(format!("{} is a folder", p.display()));
        }
        if md.len() > HARD_LIMIT && !force.unwrap_or(false) {
            return Err(format!(
                "{} is {} MB, larger than Fontaine opens by default",
                p.display(),
                md.len() / (1024 * 1024)
            ));
        }
        let bytes = std::fs::read(&p).map_err(|e| io_err(&p, e))?;
        let (text, enc, bom, binary, lossy, eol) = match encoding {
            Some(label) => {
                let bom = match label.as_str() {
                    encoding::UTF8 => bytes.starts_with(&[0xEF, 0xBB, 0xBF]),
                    encoding::UTF16LE => bytes.starts_with(&[0xFF, 0xFE]),
                    encoding::UTF16BE => bytes.starts_with(&[0xFE, 0xFF]),
                    _ => false,
                };
                let (t, lossy) = encoding::decode_as(&bytes, &label, bom);
                let eol = encoding::detect_eol(&t);
                (t, label, bom, false, lossy, eol)
            }
            None => {
                let d = encoding::decode(&bytes);
                (
                    d.text,
                    d.detected.encoding,
                    d.detected.bom,
                    d.detected.binary,
                    d.lossy,
                    d.eol,
                )
            }
        };
        let max_line_len = text.split('\n').map(str::len).max().unwrap_or(0);
        let meta = FileMeta {
            path,
            size: md.len(),
            mtime_ms: mtime_ms(&md),
            encoding: enc,
            bom,
            eol: eol.eol,
            mixed_eol: eol.mixed,
            binary,
            lossy,
            readonly: md.permissions().readonly(),
            max_line_len,
        };
        Ok(Response::new(frame(&meta, text.as_bytes())))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveMeta {
    path: String,
    encoding: String,
    bom: bool,
    /// When set, the payload's line endings are rewritten to this before encoding.
    eol: Option<Eol>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    pub mtime_ms: u64,
    pub size: u64,
}

/// Encodes and writes text. The request body is framed (meta JSON + UTF-8 text).
#[tauri::command]
pub async fn save_file(request: Request<'_>) -> Result<Saved, String> {
    let InvokeBody::Raw(body) = request.body() else {
        return Err("Expected a raw body".into());
    };
    let body = body.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (meta, payload) = unframe(&body)?;
        let meta: SaveMeta = serde_json::from_slice(meta).map_err(|e| e.to_string())?;
        let text =
            std::str::from_utf8(payload).map_err(|_| "Text is not valid UTF-8".to_string())?;
        let normalized;
        let text = match meta.eol {
            Some(eol) => {
                normalized = encoding::normalize_eol(text, eol);
                normalized.as_str()
            }
            None => text,
        };
        let bytes = encoding::encode(text, &meta.encoding, meta.bom).map_err(|e| e.to_string())?;
        write_file(Path::new(&meta.path), &bytes)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Writes in place (keeps the file's identity, ACLs and hard links, like VS Code does).
pub fn write_file(path: &Path, bytes: &[u8]) -> Result<Saved, String> {
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty() && !parent.exists() {
            return Err(format!("Folder does not exist: {}", parent.display()));
        }
    std::fs::write(path, bytes).map_err(|e| io_err(path, e))?;
    let md = std::fs::metadata(path).map_err(|e| io_err(path, e))?;
    Ok(Saved {
        mtime_ms: mtime_ms(&md),
        size: md.len(),
    })
}

/// Save As for a tab whose text is unchanged since it was read: copy the original bytes so the
/// new file is byte-identical to the source.
#[tauri::command]
pub async fn copy_file(from: String, to: String) -> Result<Saved, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (from, to) = (PathBuf::from(from), PathBuf::from(to));
        if from != to {
            std::fs::copy(&from, &to).map_err(|e| io_err(&from, e))?;
        }
        let md = std::fs::metadata(&to).map_err(|e| io_err(&to, e))?;
        Ok(Saved {
            mtime_ms: mtime_ms(&md),
            size: md.len(),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn stat_file(path: String) -> Stat {
    match std::fs::metadata(&path) {
        Ok(md) => Stat {
            exists: true,
            size: md.len(),
            mtime_ms: mtime_ms(&md),
            is_dir: md.is_dir(),
        },
        Err(_) => Stat {
            exists: false,
            size: 0,
            mtime_ms: 0,
            is_dir: false,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_round_trip() {
        let framed = frame(&serde_json::json!({"a": 1}), b"payload");
        let (meta, payload) = unframe(&framed).unwrap();
        assert_eq!(meta, br#"{"a":1}"#);
        assert_eq!(payload, b"payload");
        assert!(unframe(&[1, 0]).is_err());
        assert!(unframe(&[9, 0, 0, 0, b'x']).is_err());
    }

    #[test]
    fn write_then_reopen_preserves_bytes() {
        let dir = std::env::temp_dir().join(format!("fontaine-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("crlf-bom.txt");
        let original = [&[0xEF, 0xBB, 0xBF][..], b"alpha\r\nbeta\r\n"].concat();
        std::fs::write(&p, &original).unwrap();

        let d = encoding::decode(&std::fs::read(&p).unwrap());
        let out = encoding::encode(
            &encoding::normalize_eol(&d.text, d.eol.eol),
            &d.detected.encoding,
            d.detected.bom,
        )
        .unwrap();
        write_file(&p, &out).unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), original);
        std::fs::remove_dir_all(&dir).ok();
    }
}
