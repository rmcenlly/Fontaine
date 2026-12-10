//! Markdown preview: comrak renders GitHub-flavoured Markdown with `data-sourcepos` on every block
//! (the preview uses it to keep scrolling in step with the editor), then ammonia sanitises the
//! HTML. Raw HTML in the document is allowed through comrak and cleaned by ammonia, so `<kbd>`,
//! `<details>` or `<img width>` work while scripts, event handlers and `javascript:` links don't.

use std::collections::HashSet;
use std::sync::OnceLock;

use comrak::{markdown_to_html, Options};

fn options() -> Options<'static> {
    let mut o = Options::default();
    let e = &mut o.extension;
    e.strikethrough = true;
    e.table = true;
    e.autolink = true;
    e.tasklist = true;
    e.footnotes = true;
    e.alerts = true;
    // Ids on headings so `[see below](#setup)` links work inside the preview.
    e.header_id_prefix = Some(String::new());
    // YAML front matter (`---` at the top) is metadata, not a rule and a heading.
    e.front_matter_delimiter = Some("---".into());
    o.parse.relaxed_tasklist_matching = true;
    o.render.r#unsafe = true;
    o.render.sourcepos = true;
    o.render.github_pre_lang = false;
    o.render.tasklist_classes = true;
    o
}

fn sanitizer() -> &'static ammonia::Builder<'static> {
    static B: OnceLock<ammonia::Builder<'static>> = OnceLock::new();
    B.get_or_init(|| {
        let mut b = ammonia::Builder::default();
        b.add_generic_attributes(["data-sourcepos", "id", "class", "align", "title", "dir"]);
        b.add_tags(["input", "details", "summary", "kbd", "section", "mark", "picture", "source", "figure", "figcaption"]);
        b.add_tag_attributes("input", ["type", "checked", "disabled"]);
        b.add_tag_attributes("img", ["width", "height", "loading"]);
        b.add_tag_attributes("source", ["srcset", "media", "type"]);
        b.add_tag_attributes("ol", ["start"]);
        b.add_tag_attributes("details", ["open"]);
        b.add_tag_attributes("a", ["data-footnote-ref", "data-footnote-backref"]);
        b.url_schemes(HashSet::from(["http", "https", "mailto", "file"]));
        // Links open through the app (external browser, or a tab); no rel juggling needed.
        b.link_rel(None);
        b
    })
}

/// Renders and sanitises; the result is safe to put into the preview's shadow root.
pub fn render(text: &str) -> String {
    let raw = markdown_to_html(text, &options());
    sanitizer().clean(&raw).to_string()
}

#[tauri::command]
pub fn markdown_render(text: String) -> String {
    render(&text)
}

/// Lets the preview load images from a Markdown file's folder (and below) through the asset
/// protocol. The scope starts empty and grows only with folders of documents being previewed;
/// a drive root is refused.
#[tauri::command]
pub fn preview_allow_dir(app: tauri::AppHandle, dir: String) -> Result<(), String> {
    use tauri::Manager;
    let path = std::path::Path::new(&dir);
    if !path.is_absolute() || path.parent().is_none() {
        return Err(format!("not a folder that can be previewed: {dir}"));
    }
    app.asset_protocol_scope()
        .allow_directory(path, true)
        .map_err(|e| e.to_string())
}

/// Opens a web or mail link from the preview in the default browser or mail app.
#[tauri::command]
pub fn open_external(url: String) -> Result<(), String> {
    if !is_external(&url) {
        return Err(format!("only http, https and mailto links open outside Fontaine: {url}"));
    }
    // explorer.exe hands a URL to its registered handler; no shell parses the string.
    std::process::Command::new("explorer")
        .arg(&url)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

fn is_external(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    (lower.starts_with("https://") || lower.starts_with("http://") || lower.starts_with("mailto:"))
        && !url.chars().any(|c| c.is_control() || c == '"')
}

#[cfg(test)]
mod tests {
    use super::{is_external, render};

    #[test]
    fn external_links_only_web_and_mail() {
        assert!(is_external("https://example.com/a?b=c"));
        assert!(is_external("mailto:someone@example.com"));
        assert!(!is_external("file:///C:/Windows/System32/calc.exe"));
        assert!(!is_external(r"C:\Windows\notepad.exe"));
        assert!(!is_external("https://x\" & calc"));
    }

    #[test]
    fn keeps_sourcepos_and_gfm() {
        let html = render("# Title\n\n- [x] done\n- [ ] todo\n\n| a | b |\n|:--|--:|\n| 1 | 2 |\n\n~~gone~~\n");
        assert!(html.contains(r#"id="title""#) && html.contains(r#"data-sourcepos="1:1-1:7""#), "{html}");
        assert!(html.contains(r#"type="checkbox""#) && html.contains("checked"), "{html}");
        assert!(html.contains("<table") && html.contains("<del"), "{html}");
        assert!(html.contains(r#"align="left""#) || html.contains("text-align"), "{html}");
    }

    #[test]
    fn strips_scripts_and_handlers() {
        let html = render("hi <script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[x](javascript:alert(1))\n\n<a href=\"https://ok.example\" onclick=\"x()\">ok</a>\n");
        assert!(!html.contains("<script"), "{html}");
        assert!(!html.contains("onerror") && !html.contains("onclick"), "{html}");
        assert!(!html.contains("javascript:"), "{html}");
        assert!(html.contains(r#"href="https://ok.example""#), "{html}");
    }

    #[test]
    fn keeps_safe_raw_html_and_code_language() {
        let html = render("<details><summary>More</summary>\n\nBody <kbd>Ctrl</kbd>\n\n</details>\n\n```rust\nfn main() {}\n```\n");
        assert!(html.contains("<details") && html.contains("<summary") && html.contains("<kbd>"), "{html}");
        assert!(html.contains(r#"class="language-rust""#), "{html}");
    }

    #[test]
    fn front_matter_is_not_rendered() {
        let html = render("---\ntitle: x\n---\n\n# Heading\n");
        assert!(!html.contains("title: x") && !html.contains("<hr"), "{html}");
    }
}
