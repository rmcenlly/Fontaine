//! HTML preview. The static preview shows a page without running it: scripts, event handlers and
//! `javascript:` URLs are removed by ammonia, while the page's look survives: `<style>` blocks,
//! `style` attributes and linked local stylesheets (read here and inlined, so the app's CSP needs
//! no new source). The page renders in a shadow root, which has no `<html>` or `<body>`, so those
//! selectors are pointed at the wrapper the preview puts around the content. `url()` references
//! to local files go through the asset protocol; nothing remote is fetched.
//!
//! The live preview is a separate window that loads the file itself through the asset protocol,
//! with scripts on. It has no capabilities, so the page can't call any Fontaine command.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use regex::Regex;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

const MAX_STYLESHEET: u64 = 1024 * 1024;
const LIVE_LABEL: &str = "live-preview";

fn sanitizer() -> &'static ammonia::Builder<'static> {
    static B: OnceLock<ammonia::Builder<'static>> = OnceLock::new();
    B.get_or_init(|| {
        let mut b = ammonia::Builder::default();
        b.rm_clean_content_tags(["style"]);
        // The document title belongs to the tab, not the page body.
        b.add_clean_content_tags(["title"]);
        b.add_tags([
            "style", "header", "footer", "nav", "main", "article", "section", "aside", "figure", "figcaption", "picture",
            "source", "details", "summary", "mark", "time", "button", "input", "select", "option", "optgroup", "textarea",
            "label", "fieldset", "legend", "form", "progress", "meter", "output", "address", "kbd", "samp", "var", "abbr",
        ]);
        b.add_generic_attributes([
            "class", "id", "style", "title", "lang", "dir", "align", "valign", "width", "height", "role", "hidden",
            "tabindex", "colspan", "rowspan", "bgcolor", "color", "border", "cellpadding", "cellspacing",
        ]);
        b.generic_attribute_prefixes(HashSet::from(["data-", "aria-"]));
        b.add_tag_attributes("input", ["type", "value", "checked", "disabled", "placeholder", "name", "readonly"]);
        b.add_tag_attributes("button", ["type", "disabled", "name", "value"]);
        b.add_tag_attributes("option", ["value", "selected", "disabled"]);
        b.add_tag_attributes("select", ["multiple", "disabled", "name", "size"]);
        b.add_tag_attributes("textarea", ["rows", "cols", "disabled", "placeholder", "name", "readonly"]);
        b.add_tag_attributes("label", ["for"]);
        b.add_tag_attributes("img", ["loading", "srcset", "sizes"]);
        b.add_tag_attributes("source", ["srcset", "media", "type", "sizes"]);
        b.add_tag_attributes("ol", ["start", "type", "reversed"]);
        b.add_tag_attributes("details", ["open"]);
        b.add_tag_attributes("time", ["datetime"]);
        b.add_tag_attributes("progress", ["value", "max"]);
        b.add_tag_attributes("meter", ["value", "min", "max", "low", "high", "optimum"]);
        // Forms render but can't go anywhere: no `action`, no `method`.
        b.url_schemes(HashSet::from(["http", "https", "mailto", "file"]));
        b.link_rel(None);
        b.strip_comments(true);
        b
    })
}

/// `encodeURIComponent`, as Tauri's `convertFileSrc` uses it for asset URLs.
fn encode_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 3 / 2);
    for b in s.bytes() {
        let c = b as char;
        if c.is_ascii_alphanumeric() || "-_.!~*'()".contains(c) {
            out.push(c);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

pub fn asset_url(path: &Path) -> String {
    format!("http://asset.localhost/{}", encode_component(&path.to_string_lossy()))
}

/// A local file named by a relative or absolute reference, or None for web URLs and the like.
fn local_target(reference: &str, base: Option<&Path>) -> Option<PathBuf> {
    let r = reference.trim().trim_matches(|c| c == '"' || c == '\'');
    if r.is_empty() || r.starts_with('#') || r.starts_with("data:") {
        return None;
    }
    let lower = r.to_ascii_lowercase();
    if let Some(rest) = lower.strip_prefix("file:///") {
        return Some(PathBuf::from(&r[r.len() - rest.len()..].replace('/', "\\")));
    }
    if lower.contains("://") || lower.starts_with("//") || lower.starts_with("mailto:") || lower.starts_with("javascript:") {
        return None;
    }
    let clean = r.split(['?', '#']).next().unwrap_or(r).replace('/', "\\");
    let p = PathBuf::from(&clean);
    let joined = if p.is_absolute() { p } else { base?.join(p) };
    Some(normalize(&joined))
}

fn normalize(p: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

/// Rewrites one stylesheet: local `url()`s to asset URLs, page-level selectors to the wrapper.
fn rewrite_css(css: &str, base: Option<&Path>) -> String {
    static URL: OnceLock<Regex> = OnceLock::new();
    static ROOT: OnceLock<Regex> = OnceLock::new();
    let url = URL.get_or_init(|| Regex::new(r#"url\(\s*(['"]?)([^'")]+)['"]?\s*\)"#).unwrap());
    // `\b` keeps `.html-foo` or `bodyx` out (the regex crate has no lookahead).
    let root = ROOT.get_or_init(|| Regex::new(r"(?m)(^|[\s,>+~}(])(html|body|:root)\b").unwrap());
    let css = url.replace_all(css, |c: &regex::Captures| match local_target(&c[2], base) {
        Some(p) => format!("url(\"{}\")", asset_url(&p)),
        None if c[2].trim_start().to_ascii_lowercase().starts_with("data:") => c[0].to_string(),
        // Remote resources are never fetched.
        None => "url(\"\")".to_string(),
    });
    root.replace_all(&css, |c: &regex::Captures| {
        let to = if &c[2] == "body" { ".html-body" } else { ".html-root" };
        format!("{}{to}", &c[1])
    })
    .into_owned()
}

/// Replaces `<link rel="stylesheet" href="local.css">` with the stylesheet's text, and rewrites
/// every `<style>` block.
fn inline_styles(html: &str, base: Option<&Path>) -> String {
    static LINK: OnceLock<Regex> = OnceLock::new();
    static STYLE: OnceLock<Regex> = OnceLock::new();
    static HREF: OnceLock<Regex> = OnceLock::new();
    let link = LINK.get_or_init(|| Regex::new(r"(?is)<link\b[^>]*>").unwrap());
    let style = STYLE.get_or_init(|| Regex::new(r"(?is)(<style\b[^>]*>)(.*?)(</style\s*>)").unwrap());
    let href = HREF.get_or_init(|| Regex::new(r#"(?is)\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))"#).unwrap());
    let html = style.replace_all(html, |c: &regex::Captures| format!("{}{}{}", &c[1], rewrite_css(&c[2], base), &c[3]));
    link.replace_all(&html, |c: &regex::Captures| {
        let tag = &c[0];
        if !tag.to_ascii_lowercase().contains("stylesheet") {
            return String::new();
        }
        let Some(h) = href.captures(tag) else { return String::new() };
        let target = h.get(1).or(h.get(2)).or(h.get(3)).map(|m| m.as_str()).unwrap_or("");
        let Some(path) = local_target(target, base) else { return String::new() };
        let Ok(meta) = std::fs::metadata(&path) else { return String::new() };
        if meta.len() > MAX_STYLESHEET {
            return String::new();
        }
        match std::fs::read_to_string(&path) {
            Ok(css) => format!("<style>{}</style>", rewrite_css(&css, path.parent())),
            Err(_) => String::new(),
        }
    })
    .into_owned()
}

pub fn render(text: &str, base: Option<&Path>) -> String {
    let inlined = inline_styles(text, base);
    sanitizer().clean(&inlined).to_string()
}

#[tauri::command]
pub fn html_render(app: tauri::AppHandle, text: String, path: Option<String>) -> String {
    let base = path.as_deref().map(Path::new).and_then(Path::parent).map(Path::to_path_buf);
    if let Some(dir) = base.as_deref().filter(|d| d.parent().is_some()) {
        let _ = app.asset_protocol_scope().allow_directory(dir, true);
    }
    render(&text, base.as_deref())
}

/// Opens (or points) the live preview window at `path`, scripts on.
#[tauri::command]
pub fn live_preview_open(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let file = PathBuf::from(&path);
    let dir = file.parent().filter(|d| d.parent().is_some()).ok_or("this file can't be previewed live")?;
    app.asset_protocol_scope().allow_directory(dir, true).map_err(|e| e.to_string())?;
    let url = asset_url(&file).parse::<tauri::Url>().map_err(|e| e.to_string())?;
    let name = file.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    if let Some(w) = app.get_webview_window(LIVE_LABEL) {
        w.navigate(url).map_err(|e| e.to_string())?;
        let _ = w.set_title(&format!("{name} · Live preview"));
        let _ = w.unminimize();
        let _ = w.set_focus();
        return Ok(());
    }
    WebviewWindowBuilder::new(&app, LIVE_LABEL, WebviewUrl::External(url))
        .title(format!("{name} · Live preview"))
        .inner_size(1024.0, 768.0)
        .build()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// Reloads the live preview if it is showing `path` (called after a save).
#[tauri::command]
pub fn live_preview_reload(app: tauri::AppHandle, path: String) {
    let Some(w) = app.get_webview_window(LIVE_LABEL) else { return };
    let want = asset_url(Path::new(&path));
    let showing = w.url().map(|u| u.as_str().eq_ignore_ascii_case(&want)).unwrap_or(false);
    if let (true, Ok(url)) = (showing, want.parse()) {
        let _ = w.navigate(url);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_scripts_keeps_style() {
        let html = render(
            r#"<html><head><style>body { color: red } p{margin:0}</style><script>alert(1)</script></head><body onload="x()"><p style="color:blue" onclick="y()">Hi</p><a href="javascript:z()">j</a></body></html>"#,
            None,
        );
        assert!(!html.contains("<script") && !html.contains("alert(1)"), "{html}");
        assert!(!html.contains("onload") && !html.contains("onclick") && !html.contains("javascript:"), "{html}");
        assert!(html.contains("<style>") && html.contains(".html-body { color: red }"), "{html}");
        assert!(html.contains(r#"style="color:blue""#), "{html}");
    }

    #[test]
    fn drops_the_title_text() {
        let html = render("<html><head><title>Tab name</title></head><body><p>Body</p></body></html>", None);
        assert!(!html.contains("Tab name") && html.contains("Body"), "{html}");
    }

    #[test]
    fn inlines_local_stylesheets_and_rewrites_urls() {
        let dir = std::env::temp_dir().join(format!("fontaine-html-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("css")).unwrap();
        std::fs::write(dir.join("css/site.css"), "html { background: url(../bg.png) } .r { background: url(https://x.example/a.png) }").unwrap();
        let html = render(r#"<link rel="stylesheet" href="css/site.css"><link rel="icon" href="x.ico"><p>x</p>"#, Some(&dir));
        let bg = asset_url(&dir.join("bg.png"));
        assert!(html.contains(".html-root { background: url(") && html.contains(&bg), "{html}");
        assert!(!html.contains("x.example"), "{html}");
        assert!(!html.contains("<link"), "{html}");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn asset_urls_match_convert_file_src() {
        assert_eq!(asset_url(Path::new(r"C:\a b\c.png")), "http://asset.localhost/C%3A%5Ca%20b%5Cc.png");
    }

    #[test]
    fn local_targets() {
        let base = Path::new(r"C:\site\pages");
        assert_eq!(local_target("../img/a.png?v=2", Some(base)), Some(PathBuf::from(r"C:\site\img\a.png")));
        assert_eq!(local_target("https://x/a.png", Some(base)), None);
        assert_eq!(local_target("data:image/png;base64,xx", Some(base)), None);
        assert_eq!(local_target("a.png", None), None);
    }
}
