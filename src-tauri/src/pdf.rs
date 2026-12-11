//! PDF viewer support: the file's raw bytes for pdf.js, sent as a binary IPC response (no JSON
//! array of numbers, no base64). The asset protocol isn't used for this because the app's CSP
//! keeps `connect-src` to IPC only.

const MAX_PDF: u64 = 512 * 1024 * 1024;

#[tauri::command]
pub fn pdf_read(path: String) -> Result<tauri::ipc::Response, String> {
    let p = std::path::Path::new(&path);
    let meta = std::fs::metadata(p).map_err(|e| format!("Couldn't read {path}: {e}"))?;
    if meta.len() > MAX_PDF {
        return Err(format!("{path} is larger than 512 MB"));
    }
    let bytes = std::fs::read(p).map_err(|e| format!("Couldn't read {path}: {e}"))?;
    if !bytes.starts_with(b"%PDF-") && !bytes[..bytes.len().min(1024)].windows(5).any(|w| w == b"%PDF-") {
        return Err(format!("{path} is not a PDF"));
    }
    Ok(tauri::ipc::Response::new(bytes))
}
