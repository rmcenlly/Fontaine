//! VS Code colour theme loading: JSONC parsing and `include` resolution.
//!
//! The frontend maps the result to CSS variables and highlight tags (`src/lib/theme/resolve.ts`);
//! this module only turns a theme file on disk into one plain JSON object.
//!
//! `include` follows VS Code: the included theme loads first, then the including theme layers on
//! top. `colors` and `semanticTokenColors` merge key by key (the including theme wins);
//! `tokenColors` concatenate, included rules first, so later (more specific) rules win.

use serde_json::{Map, Value};
use std::path::{Path, PathBuf};

/// Includes nest at most this deep; real themes use one or two levels.
const MAX_DEPTH: usize = 16;

/// Strips `//` and `/* */` comments and trailing commas, leaving strings untouched.
pub fn strip_jsonc(src: &str) -> String {
    let b = src.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'"' => {
                let start = i;
                i += 1;
                while i < b.len() && b[i] != b'"' {
                    i += if b[i] == b'\\' { 2 } else { 1 };
                }
                i = (i + 1).min(b.len());
                out.extend_from_slice(&b[start..i]);
            }
            b'/' if b.get(i + 1) == Some(&b'/') => {
                while i < b.len() && b[i] != b'\n' {
                    i += 1;
                }
            }
            b'/' if b.get(i + 1) == Some(&b'*') => {
                i += 2;
                while i < b.len() && !(b[i] == b'*' && b.get(i + 1) == Some(&b'/')) {
                    i += 1;
                }
                i = (i + 2).min(b.len());
                out.push(b' ');
            }
            b',' => {
                // A trailing comma: the next significant byte closes the container.
                let mut j = i + 1;
                loop {
                    while j < b.len() && b[j].is_ascii_whitespace() {
                        j += 1;
                    }
                    if b.get(j) == Some(&b'/') && b.get(j + 1) == Some(&b'/') {
                        while j < b.len() && b[j] != b'\n' {
                            j += 1;
                        }
                    } else if b.get(j) == Some(&b'/') && b.get(j + 1) == Some(&b'*') {
                        j += 2;
                        while j < b.len() && !(b[j] == b'*' && b.get(j + 1) == Some(&b'/')) {
                            j += 1;
                        }
                        j = (j + 2).min(b.len());
                    } else {
                        break;
                    }
                }
                if !matches!(b.get(j), Some(b'}') | Some(b']')) {
                    out.push(b',');
                }
                i += 1;
            }
            c => {
                out.push(c);
                i += 1;
            }
        }
    }
    // Only ASCII bytes were removed, so the result is still valid UTF-8.
    String::from_utf8(out).unwrap_or_default()
}

pub fn parse_jsonc(src: &str) -> Result<Value, String> {
    let src = src.strip_prefix('\u{feff}').unwrap_or(src);
    serde_json::from_str(&strip_jsonc(src)).map_err(|e| e.to_string())
}

/// VS Code's default themes (MIT, see `themes/vscode/LICENSE.txt`), compiled in so they need no
/// install path. Each `*_modern` file includes `*_plus`, which includes `*_vs`.
const BUNDLED: &[(&str, &str)] = &[
    ("dark_modern.json", include_str!("../themes/vscode/dark_modern.json")),
    ("dark_plus.json", include_str!("../themes/vscode/dark_plus.json")),
    ("dark_vs.json", include_str!("../themes/vscode/dark_vs.json")),
    ("light_modern.json", include_str!("../themes/vscode/light_modern.json")),
    ("light_plus.json", include_str!("../themes/vscode/light_plus.json")),
    ("light_vs.json", include_str!("../themes/vscode/light_vs.json")),
];

/// Resolves a path to a stable identity (for cycle checks) and reads it.
type Reader<'a> = &'a dyn Fn(&Path) -> Result<(PathBuf, String), String>;

fn read_fs(path: &Path) -> Result<(PathBuf, String), String> {
    let canon = std::fs::canonicalize(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let text = std::fs::read_to_string(&canon).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok((canon, text))
}

fn read_bundled(path: &Path) -> Result<(PathBuf, String), String> {
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or_default();
    BUNDLED
        .iter()
        .find(|(n, _)| *n == name)
        .map(|(n, text)| (PathBuf::from(n), text.to_string()))
        .ok_or_else(|| format!("{name}: no such bundled theme"))
}

/// Loads a theme file and resolves its `include` chain into one object.
pub fn load_theme(path: &Path) -> Result<Value, String> {
    load(path, &mut Vec::new(), &read_fs)
}

/// Loads a bundled theme by file name, e.g. `dark_modern.json`.
pub fn load_bundled(name: &str) -> Result<Value, String> {
    load(Path::new(name), &mut Vec::new(), &read_bundled)
}

fn load(path: &Path, chain: &mut Vec<PathBuf>, read: Reader) -> Result<Value, String> {
    if chain.len() >= MAX_DEPTH {
        return Err(format!("{}: includes nest too deep", path.display()));
    }
    let (canon, text) = read(path)?;
    if chain.contains(&canon) {
        return Err(format!("{}: include cycle", path.display()));
    }
    let mut theme = match parse_jsonc(&text).map_err(|e| format!("{}: {e}", path.display()))? {
        Value::Object(m) => m,
        _ => return Err(format!("{}: not a JSON object", path.display())),
    };
    let Some(include) = theme.remove("include") else {
        return Ok(Value::Object(theme));
    };
    let Some(rel) = include.as_str() else {
        return Err(format!("{}: include must be a string", path.display()));
    };
    let dir = canon.parent().unwrap_or(Path::new("."));
    chain.push(canon.clone());
    let base = load(&dir.join(rel), chain, read)?;
    chain.pop();
    Ok(Value::Object(layer(base, theme)))
}

/// Puts `top` over `base` with VS Code's include rules.
fn layer(base: Value, top: Map<String, Value>) -> Map<String, Value> {
    let mut out = match base {
        Value::Object(m) => m,
        _ => Map::new(),
    };
    for (k, v) in top {
        match (k.as_str(), out.get_mut(&k), v) {
            ("colors" | "semanticTokenColors", Some(Value::Object(b)), Value::Object(t)) => b.extend(t),
            ("tokenColors", Some(Value::Array(b)), Value::Array(t)) => b.extend(t),
            (_, _, v) => {
                out.insert(k, v);
            }
        }
    }
    out
}

/// A theme the user imported, as listed in the theme picker.
#[derive(serde::Serialize, Debug, PartialEq)]
pub struct ThemeEntry {
    pub name: String,
    /// `dark`, `light`, `hcDark` or `hcLight`.
    #[serde(rename = "type")]
    pub kind: String,
    /// File name inside the app data `themes` folder.
    pub file: String,
}

fn kind_from(s: &str) -> Option<&'static str> {
    match s.to_ascii_lowercase().as_str() {
        "vs" | "light" => Some("light"),
        "vs-dark" | "dark" => Some("dark"),
        "hc-black" | "hc" | "hcdark" => Some("hcDark"),
        "hc-light" | "hclight" => Some("hcLight"),
        _ => None,
    }
}

/// Relative luminance of `#rgb`, `#rrggbb` or `#rrggbbaa`, ignoring alpha.
fn luminance(hex: &str) -> Option<f64> {
    let h = hex.strip_prefix('#')?;
    let full: String = match h.len() {
        3 | 4 => h.chars().take(3).flat_map(|c| [c, c]).collect(),
        6 | 8 => h[..6].to_string(),
        _ => return None,
    };
    let ch = |i: usize| u8::from_str_radix(&full[i..i + 2], 16).ok().map(|v| {
        let c = v as f64 / 255.0;
        if c <= 0.03928 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
    });
    Some(0.2126 * ch(0)? + 0.7152 * ch(2)? + 0.0722 * ch(4)?)
}

/// The extension manifest's entry for this theme file, if the theme sits inside an extension:
/// `(label, uiTheme)`. VS Code theme files often carry neither a name nor a type themselves.
fn manifest_entry(theme_path: &Path) -> Option<(Option<String>, Option<String>)> {
    let canon = std::fs::canonicalize(theme_path).ok()?;
    for dir in canon.ancestors().skip(1).take(3) {
        let Ok(text) = std::fs::read_to_string(dir.join("package.json")) else { continue };
        let Ok(pkg) = parse_jsonc(&text) else { continue };
        for t in pkg.pointer("/contributes/themes")?.as_array()? {
            let Some(rel) = t.get("path").and_then(Value::as_str) else { continue };
            if std::fs::canonicalize(dir.join(rel)).ok().as_deref() == Some(canon.as_path()) {
                let s = |k: &str| t.get(k).and_then(Value::as_str).map(String::from);
                return Some((s("label").or_else(|| s("id")), s("uiTheme")));
            }
        }
        return None;
    }
    None
}

/// Resolves `tokenColors` given as a path (VS Code allows a JSON or `.tmTheme` file). JSON files
/// are inlined; anything else is dropped, so workbench colours still apply.
fn inline_token_colors(theme: &mut Map<String, Value>, dir: &Path) {
    let Some(Value::String(rel)) = theme.get("tokenColors").cloned() else { return };
    let rules = std::fs::read_to_string(dir.join(&rel)).ok().and_then(|t| parse_jsonc(&t).ok()).and_then(|v| match v {
        Value::Array(a) => Some(Value::Array(a)),
        Value::Object(mut o) => o.remove("tokenColors").or_else(|| o.remove("settings")).filter(Value::is_array),
        _ => None,
    });
    match rules {
        Some(r) => theme.insert("tokenColors".into(), r),
        None => theme.remove("tokenColors"),
    };
}

fn slug(name: &str) -> String {
    let mut s = String::new();
    for c in name.chars().flat_map(char::to_lowercase) {
        if c.is_ascii_alphanumeric() {
            s.push(c);
        } else if !s.ends_with('-') && !s.is_empty() {
            s.push('-');
        }
    }
    let s = s.trim_end_matches('-');
    let s = if s.is_empty() { "theme" } else { s };
    s.chars().take(48).collect()
}

/// Imports a VS Code theme file: resolves includes, fills in its name and type (from the file, its
/// extension manifest, or the editor background's luminance), and stores the result as one JSON
/// file in `themes_dir`. Importing a theme with the same name again replaces it.
pub fn import_theme(path: &Path, themes_dir: &Path) -> Result<ThemeEntry, String> {
    let mut theme = match load_theme(path)? {
        Value::Object(m) => m,
        _ => return Err("not a theme".into()),
    };
    if let Some(dir) = std::fs::canonicalize(path).ok().as_deref().and_then(Path::parent) {
        inline_token_colors(&mut theme, dir);
    }
    if !theme.get("colors").is_some_and(Value::is_object) && !theme.get("tokenColors").is_some_and(Value::is_array) {
        return Err(format!("{}: has no colors or tokenColors, so it isn't a colour theme", path.display()));
    }
    let (label, ui) = manifest_entry(path).unwrap_or_default();
    let str_of = |k: &str| theme.get(k).and_then(Value::as_str).map(String::from);
    let name = label
        .or_else(|| str_of("name"))
        .or_else(|| path.file_stem().map(|s| s.to_string_lossy().into_owned()))
        .unwrap_or_else(|| "Imported theme".into());
    let kind = ui
        .as_deref()
        .and_then(kind_from)
        .or_else(|| str_of("type").as_deref().and_then(kind_from))
        .or_else(|| {
            let bg = theme.get("colors")?.get("editor.background")?.as_str()?;
            Some(if luminance(bg)? < 0.4 { "dark" } else { "light" })
        })
        .unwrap_or("dark");
    theme.insert("name".into(), Value::String(name.clone()));
    theme.insert("type".into(), Value::String(kind.into()));
    std::fs::create_dir_all(themes_dir).map_err(|e| e.to_string())?;
    let file = format!("{}.json", slug(&name));
    let bytes = serde_json::to_vec(&Value::Object(theme)).map_err(|e| e.to_string())?;
    crate::state::write_atomic(&themes_dir.join(&file), &bytes).map_err(|e| e.to_string())?;
    Ok(ThemeEntry { name, kind: kind.into(), file })
}

/// Imported themes, sorted by name. Unreadable files are skipped.
pub fn list_themes(themes_dir: &Path) -> Vec<ThemeEntry> {
    let mut out: Vec<ThemeEntry> = std::fs::read_dir(themes_dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let file = e.file_name().to_string_lossy().into_owned();
            if !file.ends_with(".json") {
                return None;
            }
            let v: Value = serde_json::from_slice(&std::fs::read(e.path()).ok()?).ok()?;
            let s = |k: &str| v.get(k).and_then(Value::as_str).map(String::from);
            Some(ThemeEntry { name: s("name")?, kind: s("type").unwrap_or_else(|| "dark".into()), file })
        })
        .collect();
    out.sort_by_key(|t| t.name.to_lowercase());
    out
}

/// An imported theme's file name must be a plain `*.json` name inside the themes folder.
fn user_file(themes_dir: &Path, file: &str) -> Result<PathBuf, String> {
    let ok = file.ends_with(".json") && !file.contains(['/', '\\']) && !file.contains("..") && file.len() <= 64;
    if ok { Ok(themes_dir.join(file)) } else { Err(format!("Invalid theme file '{file}'")) }
}

fn themes_dir(dir: &crate::state::DataDir) -> PathBuf {
    dir.0.join("themes")
}

/// Loads a theme from disk (`path`), the bundled set (`bundled`, a file name) or the imported set
/// (`user`, a file name in the app data `themes` folder).
#[tauri::command]
pub fn theme_load(
    path: Option<String>,
    bundled: Option<String>,
    user: Option<String>,
    dir: tauri::State<'_, crate::state::DataDir>,
) -> Result<Value, String> {
    match (path, bundled, user) {
        (Some(p), _, _) => load_theme(Path::new(&p)),
        (None, Some(b), _) => load_bundled(&b),
        (None, None, Some(u)) => load_theme(&user_file(&themes_dir(&dir), &u)?),
        _ => Err("theme_load: give a path, a bundled name or an imported theme".into()),
    }
}

#[tauri::command]
pub fn theme_import(path: String, dir: tauri::State<'_, crate::state::DataDir>) -> Result<ThemeEntry, String> {
    import_theme(Path::new(&path), &themes_dir(&dir))
}

#[tauri::command]
pub fn theme_list(dir: tauri::State<'_, crate::state::DataDir>) -> Vec<ThemeEntry> {
    list_themes(&themes_dir(&dir))
}

#[tauri::command]
pub fn theme_remove(file: String, dir: tauri::State<'_, crate::state::DataDir>) -> Result<(), String> {
    std::fs::remove_file(user_file(&themes_dir(&dir), &file)?).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn strips_comments_and_trailing_commas() {
        let src = r#"{
            // line comment
            "a": "http://x/*not a comment*/", /* block */
            "b": [1, 2, /* tail */ ],
            "c": { "d": "\"//\"", },
        }"#;
        assert_eq!(parse_jsonc(src).unwrap(), json!({ "a": "http://x/*not a comment*/", "b": [1, 2], "c": { "d": "\"//\"" } }));
    }

    #[test]
    fn keeps_commas_between_items_and_handles_bom() {
        let src = "\u{feff}[1, // one\n 2]";
        assert_eq!(parse_jsonc(src).unwrap(), json!([1, 2]));
    }

    #[test]
    fn reports_bad_json() {
        assert!(parse_jsonc("{ \"a\": }").is_err());
    }

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("fontaine-theme-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("sub")).unwrap();
        d
    }

    #[test]
    fn resolves_includes_with_vs_code_layering() {
        let d = dir("include");
        std::fs::write(
            d.join("sub/base.json"),
            r##"{ "name": "Base", "colors": { "a": "#111", "b": "#222" }, "tokenColors": [{ "scope": "x", "settings": {} }], "semanticTokenColors": { "s": "#1" } }"##,
        )
        .unwrap();
        std::fs::write(d.join("mid.json"), r##"{ "include": "./sub/base.json", "colors": { "b": "#333" }, }"##).unwrap();
        std::fs::write(
            d.join("top.json"),
            r##"// top
            { "include": "mid.json", "name": "Top", "colors": { "c": "#444" }, "tokenColors": [{ "scope": "y", "settings": {} }], "semanticTokenColors": { "t": "#2" } }"##,
        )
        .unwrap();
        let t = load_theme(&d.join("top.json")).unwrap();
        assert_eq!(t["name"], "Top");
        assert_eq!(t["colors"], json!({ "a": "#111", "b": "#333", "c": "#444" }));
        assert_eq!(t["tokenColors"][0]["scope"], "x");
        assert_eq!(t["tokenColors"][1]["scope"], "y");
        assert_eq!(t["semanticTokenColors"], json!({ "s": "#1", "t": "#2" }));
        assert!(t.get("include").is_none());
    }

    /// The bundled VS Code themes: a three-level include chain each. Token rules and semantic
    /// colours come from the base and plus layers, so all three must merge. (These files carry no
    /// `type`; VS Code takes light/dark from the extension's `uiTheme`, so the bundle list must too.)
    #[test]
    fn loads_bundled_modern_themes() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("themes/vscode");
        for (file, name, bg) in [("dark_modern.json", "Dark Modern", "#1F1F1F"), ("light_modern.json", "Light Modern", "#FFFFFF")] {
            let t = load_theme(&root.join(file)).unwrap();
            assert_eq!(load_bundled(file).unwrap(), t, "{file}: compiled-in copy matches disk");
            assert_eq!(t["name"], name);
            assert_eq!(t["colors"]["editor.background"], bg, "{file}: modern layer wins");
            assert!(t["colors"].as_object().unwrap().len() > 50, "{file}: workbench colours");
            assert!(t["tokenColors"].as_array().unwrap().len() > 60, "{file}: token rules");
            assert!(t["semanticTokenColors"].is_object(), "{file}: semantic colours");
        }
    }

    #[test]
    fn imports_from_an_extension_folder_with_manifest_name_and_type() {
        let d = dir("import-ext");
        std::fs::write(
            d.join("package.json"),
            r#"{ "contributes": { "themes": [{ "label": "Solar Flare", "uiTheme": "vs", "path": "./sub/flare.json" }] } }"#,
        )
        .unwrap();
        std::fs::write(d.join("sub/flare.json"), r##"{ "colors": { "editor.background": "#000000" }, "tokenColors": "rules.json" }"##).unwrap();
        std::fs::write(d.join("sub/rules.json"), r#"{ "settings": [{ "scope": "comment", "settings": {} }] }"#).unwrap();
        let out = d.join("out");
        let e = import_theme(&d.join("sub/flare.json"), &out).unwrap();
        // The manifest wins over the luminance guess (a black background would say dark).
        assert_eq!(e, ThemeEntry { name: "Solar Flare".into(), kind: "light".into(), file: "solar-flare.json".into() });
        let t = load_theme(&out.join(&e.file)).unwrap();
        assert_eq!(t["tokenColors"][0]["scope"], "comment");
        assert_eq!(list_themes(&out), vec![e]);
    }

    #[test]
    fn import_guesses_type_from_background_and_drops_tmtheme_rules() {
        let d = dir("import-lum");
        std::fs::write(d.join("pale.json"), r##"{ "colors": { "editor.background": "#fdf6e3" }, "tokenColors": "pale.tmTheme" }"##).unwrap();
        let e = import_theme(&d.join("pale.json"), &d.join("out")).unwrap();
        assert_eq!((e.name.as_str(), e.kind.as_str()), ("pale", "light"));
        assert!(load_theme(&d.join("out").join(e.file)).unwrap().get("tokenColors").is_none());
        std::fs::write(d.join("dim.json"), r##"{ "name": "Dim!", "colors": { "editor.background": "#1e1e1e" } }"##).unwrap();
        let e = import_theme(&d.join("dim.json"), &d.join("out")).unwrap();
        assert_eq!((e.file.as_str(), e.kind.as_str()), ("dim.json", "dark"));
    }

    #[test]
    fn import_rejects_files_that_are_not_themes() {
        let d = dir("import-bad");
        std::fs::write(d.join("pkg.json"), r#"{ "name": "x", "version": "1.0.0" }"#).unwrap();
        assert!(import_theme(&d.join("pkg.json"), &d.join("out")).unwrap_err().contains("isn't a colour theme"));
    }

    #[test]
    fn user_theme_names_stay_inside_the_folder() {
        let t = Path::new("themes");
        assert!(user_file(t, "a.json").is_ok());
        assert!(user_file(t, "../a.json").is_err());
        assert!(user_file(t, "x/a.json").is_err());
        assert!(user_file(t, "a.txt").is_err());
        assert_eq!(slug("  Monokai Pro (Filter Spectrum)  "), "monokai-pro-filter-spectrum");
        assert_eq!(slug("!!!"), "theme");
    }

    #[test]
    fn detects_cycles_and_missing_files() {
        let d = dir("cycle");
        std::fs::write(d.join("a.json"), r#"{ "include": "b.json" }"#).unwrap();
        std::fs::write(d.join("b.json"), r#"{ "include": "a.json" }"#).unwrap();
        assert!(load_theme(&d.join("a.json")).unwrap_err().contains("cycle"));
        std::fs::write(d.join("c.json"), r#"{ "include": "missing.json" }"#).unwrap();
        assert!(load_theme(&d.join("c.json")).is_err());
    }
}
