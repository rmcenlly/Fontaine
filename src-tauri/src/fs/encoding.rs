//! Encoding, BOM, line-ending and binary detection, plus lossless decode/encode round trips.
//!
//! The editor works on UTF-8 text. Everything here exists so that a file goes back to disk in exactly
//! the encoding, BOM and line endings it came in with.

use encoding_rs::Encoding;
use serde::{Deserialize, Serialize};

/// How many leading bytes are inspected for binary / UTF-16 heuristics.
const SNIFF_LEN: usize = 8 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Eol {
    Lf,
    Crlf,
    Cr,
}

impl Eol {
    pub fn as_str(self) -> &'static str {
        match self {
            Eol::Lf => "\n",
            Eol::Crlf => "\r\n",
            Eol::Cr => "\r",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EolInfo {
    /// The dominant line ending (LF when the file has none).
    pub eol: Eol,
    /// True when more than one kind of line ending occurs.
    pub mixed: bool,
}

/// Canonical encoding labels used across the IPC boundary.
/// UTF-8 and UTF-16 are handled explicitly; anything else is an `encoding_rs` WHATWG label.
pub const UTF8: &str = "utf-8";
pub const UTF16LE: &str = "utf-16le";
pub const UTF16BE: &str = "utf-16be";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Detected {
    pub encoding: String,
    pub bom: bool,
    pub binary: bool,
}

#[derive(Debug)]
pub struct Decoded {
    pub text: String,
    pub detected: Detected,
    pub eol: EolInfo,
    /// True when decoding replaced invalid sequences (the file is not lossless in this encoding).
    pub lossy: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub enum EncodeError {
    UnknownEncoding(String),
    /// The text contains characters the target encoding cannot represent.
    Unmappable {
        encoding: String,
        sample: char,
    },
}

impl std::fmt::Display for EncodeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            EncodeError::UnknownEncoding(e) => write!(f, "Unknown encoding '{e}'"),
            EncodeError::Unmappable { encoding, sample } => write!(
                f,
                "The text contains characters that {encoding} cannot represent (for example '{sample}')"
            ),
        }
    }
}

/// Detects encoding, BOM and whether the content is binary.
pub fn detect(bytes: &[u8]) -> Detected {
    // 1. Byte-order marks are authoritative.
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return Detected {
            encoding: UTF8.into(),
            bom: true,
            binary: false,
        };
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        return Detected {
            encoding: UTF16LE.into(),
            bom: true,
            binary: false,
        };
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        return Detected {
            encoding: UTF16BE.into(),
            bom: true,
            binary: false,
        };
    }

    // 2. NUL bytes: either BOM-less UTF-16 or binary.
    let head = &bytes[..bytes.len().min(SNIFF_LEN)];
    if head.contains(&0) {
        if let Some(enc) = sniff_utf16(head) {
            return Detected {
                encoding: enc.into(),
                bom: false,
                binary: false,
            };
        }
        return Detected {
            encoding: UTF8.into(),
            bom: false,
            binary: true,
        };
    }

    // 3. Valid UTF-8 (this includes pure ASCII).
    if std::str::from_utf8(bytes).is_ok() {
        return Detected {
            encoding: UTF8.into(),
            bom: false,
            binary: false,
        };
    }

    // 4. Too many control characters for text: binary.
    if looks_binary(head) {
        return Detected {
            encoding: UTF8.into(),
            bom: false,
            binary: true,
        };
    }

    // 5. Legacy single/multi-byte encodings.
    let mut det = chardetng::EncodingDetector::new(chardetng::Iso2022JpDetection::Deny);
    det.feed(bytes, true);
    let enc = det.guess(None, chardetng::Utf8Detection::Deny);
    Detected {
        encoding: enc.name().to_ascii_lowercase(),
        bom: false,
        binary: false,
    }
}

/// BOM-less UTF-16 is recognised when NULs sit almost exclusively on one byte parity, which is
/// what ASCII-heavy text looks like in UTF-16.
fn sniff_utf16(head: &[u8]) -> Option<&'static str> {
    let pairs = head.len() / 2;
    if pairs < 2 {
        return None;
    }
    let (mut even, mut odd) = (0usize, 0usize);
    for (i, b) in head[..pairs * 2].iter().enumerate() {
        if *b == 0 {
            if i % 2 == 0 { even += 1 } else { odd += 1 }
        }
    }
    let threshold = pairs * 3 / 10; // at least 30% of code units look ASCII
    if odd >= threshold && even * 10 <= odd {
        Some(UTF16LE)
    } else if even >= threshold && odd * 10 <= even {
        Some(UTF16BE)
    } else {
        None
    }
}

fn looks_binary(head: &[u8]) -> bool {
    if head.is_empty() {
        return false;
    }
    let control = head
        .iter()
        .filter(|&&b| b < 0x20 && !matches!(b, b'\n' | b'\r' | b'\t' | 0x0C | 0x1B))
        .count();
    control * 100 / head.len() > 10
}

pub fn detect_eol(text: &str) -> EolInfo {
    let bytes = text.as_bytes();
    let (mut lf, mut crlf, mut cr) = (0usize, 0usize, 0usize);
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'\r' => {
                if bytes.get(i + 1) == Some(&b'\n') {
                    crlf += 1;
                    i += 1;
                } else {
                    cr += 1;
                }
            }
            b'\n' => lf += 1,
            _ => {}
        }
        i += 1;
    }
    let kinds = [lf > 0, crlf > 0, cr > 0].iter().filter(|x| **x).count();
    let eol = if crlf >= lf && crlf >= cr && crlf > 0 {
        Eol::Crlf
    } else if cr > lf {
        Eol::Cr
    } else {
        Eol::Lf
    };
    EolInfo {
        eol,
        mixed: kinds > 1,
    }
}

pub fn lookup(label: &str) -> Option<&'static Encoding> {
    Encoding::for_label(label.as_bytes())
}

/// Decodes `bytes` according to detection. Binary content is not decoded (`text` is empty).
pub fn decode(bytes: &[u8]) -> Decoded {
    let detected = detect(bytes);
    if detected.binary {
        return Decoded {
            text: String::new(),
            eol: EolInfo {
                eol: Eol::Lf,
                mixed: false,
            },
            detected,
            lossy: false,
        };
    }
    let (text, lossy) = decode_as(bytes, &detected.encoding, detected.bom);
    let eol = detect_eol(&text);
    Decoded {
        text,
        detected,
        eol,
        lossy,
    }
}

/// Decodes with an explicit encoding (used for "Reopen with encoding").
pub fn decode_as(bytes: &[u8], encoding: &str, bom: bool) -> (String, bool) {
    match encoding {
        UTF8 => {
            let body = if bom && bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
                &bytes[3..]
            } else {
                bytes
            };
            match std::str::from_utf8(body) {
                Ok(s) => (s.to_owned(), false),
                Err(_) => (String::from_utf8_lossy(body).into_owned(), true),
            }
        }
        UTF16LE | UTF16BE => {
            let le = encoding == UTF16LE;
            let mark: [u8; 2] = if le { [0xFF, 0xFE] } else { [0xFE, 0xFF] };
            let body = if bom && bytes.starts_with(&mark) {
                &bytes[2..]
            } else {
                bytes
            };
            let enc = if le {
                encoding_rs::UTF_16LE
            } else {
                encoding_rs::UTF_16BE
            };
            let (cow, had_errors) = enc.decode_without_bom_handling(body);
            (cow.into_owned(), had_errors)
        }
        other => {
            let enc = lookup(other).unwrap_or(encoding_rs::WINDOWS_1252);
            let (cow, had_errors) = enc.decode_without_bom_handling(bytes);
            (cow.into_owned(), had_errors)
        }
    }
}

/// Encodes UTF-8 text into the target encoding, adding a BOM when requested.
/// `text` must already use the desired line endings.
pub fn encode(text: &str, encoding: &str, bom: bool) -> Result<Vec<u8>, EncodeError> {
    match encoding {
        UTF8 => {
            let mut out = Vec::with_capacity(text.len() + 3);
            if bom {
                out.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
            }
            out.extend_from_slice(text.as_bytes());
            Ok(out)
        }
        UTF16LE | UTF16BE => {
            let le = encoding == UTF16LE;
            let mut out = Vec::with_capacity(text.len() * 2 + 2);
            if bom {
                out.extend_from_slice(if le { &[0xFF, 0xFE] } else { &[0xFE, 0xFF] });
            }
            for unit in text.encode_utf16() {
                out.extend_from_slice(&if le {
                    unit.to_le_bytes()
                } else {
                    unit.to_be_bytes()
                });
            }
            Ok(out)
        }
        other => {
            let enc = lookup(other).ok_or_else(|| EncodeError::UnknownEncoding(other.into()))?;
            let (bytes, _, unmappable) = enc.encode(text);
            if unmappable {
                let sample = text
                    .chars()
                    .find(|c| {
                        let mut buf = [0u8; 4];
                        enc.encode(c.encode_utf8(&mut buf)).2
                    })
                    .unwrap_or('?');
                return Err(EncodeError::Unmappable {
                    encoding: enc.name().into(),
                    sample,
                });
            }
            Ok(bytes.into_owned())
        }
    }
}

/// Rewrites every line ending in `text` to `eol`.
pub fn normalize_eol(text: &str, eol: Eol) -> String {
    let mut out = String::with_capacity(text.len() + text.len() / 32);
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                out.push_str(eol.as_str());
            }
            '\n' => out.push_str(eol.as_str()),
            c => out.push(c),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Simulates the editor: decode, split into lines (CodeMirror normalises), join with the
    /// detected separator, then encode. Non-mixed files must come back byte-identical.
    fn round_trip(bytes: &[u8]) -> Vec<u8> {
        let d = decode(bytes);
        let joined = normalize_eol(&d.text, d.eol.eol);
        encode(&joined, &d.detected.encoding, d.detected.bom).unwrap()
    }

    #[test]
    fn utf8_plain_and_bom() {
        let plain = "héllo\nworld\n".as_bytes();
        let d = decode(plain);
        assert_eq!(
            d.detected,
            Detected {
                encoding: UTF8.into(),
                bom: false,
                binary: false
            }
        );
        assert_eq!(round_trip(plain), plain);

        let mut bom = vec![0xEF, 0xBB, 0xBF];
        bom.extend_from_slice("x\r\ny\r\n".as_bytes());
        let d = decode(&bom);
        assert!(d.detected.bom);
        assert_eq!(d.text, "x\r\ny\r\n");
        assert_eq!(
            d.eol,
            EolInfo {
                eol: Eol::Crlf,
                mixed: false
            }
        );
        assert_eq!(round_trip(&bom), bom);
    }

    #[test]
    fn utf16_with_and_without_bom() {
        let text = "Grüße, world\r\nline two\r\n";
        for le in [true, false] {
            let enc = if le { UTF16LE } else { UTF16BE };
            let with_bom = encode(text, enc, true).unwrap();
            let d = decode(&with_bom);
            assert_eq!(d.detected.encoding, enc);
            assert!(d.detected.bom);
            assert_eq!(d.text, text);
            assert_eq!(round_trip(&with_bom), with_bom);

            let no_bom = encode(text, enc, false).unwrap();
            let d = decode(&no_bom);
            assert_eq!(d.detected.encoding, enc, "bom-less {enc}");
            assert!(!d.detected.bom);
            assert!(!d.detected.binary);
            assert_eq!(round_trip(&no_bom), no_bom);
        }
    }

    #[test]
    fn legacy_windows_1252() {
        // "Café naïve – déjà vu" in Windows-1252, long enough for the detector.
        let text = "Le café est très bon. Déjà vu, naïve façade, crème brûlée à côté.\n".repeat(4);
        let (bytes, _, _) = encoding_rs::WINDOWS_1252.encode(&text);
        let d = decode(&bytes);
        assert_eq!(d.detected.encoding, "windows-1252");
        assert_eq!(d.text, text);
        assert_eq!(round_trip(&bytes), bytes.as_ref());
    }

    #[test]
    fn legacy_shift_jis() {
        let text =
            "日本語のテキストファイルです。これはテストです。文字コードの判定を確認します。\n"
                .repeat(3);
        let (bytes, _, _) = encoding_rs::SHIFT_JIS.encode(&text);
        let d = decode(&bytes);
        assert_eq!(d.detected.encoding, "shift_jis");
        assert_eq!(d.text, text);
        assert_eq!(round_trip(&bytes), bytes.as_ref());
    }

    #[test]
    fn binary_is_refused() {
        let png = [
            0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0x0D, b'I', b'H', b'D', b'R',
            0, 0, 1, 0,
        ];
        assert!(decode(&png).detected.binary);
        let mut exe = b"MZ\x90\x00\x03\x00\x00\x00\x04\x00\x00\x00\xFF\xFF\x00\x00".to_vec();
        exe.extend(std::iter::repeat_n(0u8, 64));
        assert!(decode(&exe).detected.binary);
    }

    #[test]
    fn eol_detection() {
        assert_eq!(
            detect_eol("a\nb\n"),
            EolInfo {
                eol: Eol::Lf,
                mixed: false
            }
        );
        assert_eq!(
            detect_eol("a\r\nb\r\n"),
            EolInfo {
                eol: Eol::Crlf,
                mixed: false
            }
        );
        assert_eq!(
            detect_eol("a\rb\r"),
            EolInfo {
                eol: Eol::Cr,
                mixed: false
            }
        );
        assert_eq!(
            detect_eol("a\r\nb\nc\r\n"),
            EolInfo {
                eol: Eol::Crlf,
                mixed: true
            }
        );
        assert_eq!(
            detect_eol("no newline"),
            EolInfo {
                eol: Eol::Lf,
                mixed: false
            }
        );
        assert_eq!(
            detect_eol(""),
            EolInfo {
                eol: Eol::Lf,
                mixed: false
            }
        );
    }

    #[test]
    fn no_trailing_newline_round_trips() {
        let bytes = b"one\r\ntwo";
        assert_eq!(round_trip(bytes), bytes);
    }

    #[test]
    fn unmappable_characters_are_reported() {
        let err = encode("snowman ☃", "windows-1252", false).unwrap_err();
        assert_eq!(
            err,
            EncodeError::Unmappable {
                encoding: "windows-1252".into(),
                sample: '☃'
            }
        );
    }

    #[test]
    fn convert_encoding_and_eol() {
        let d = decode(b"a\r\nb\r\n");
        let lf = normalize_eol(&d.text, Eol::Lf);
        let out = encode(&lf, UTF16LE, true).unwrap();
        assert_eq!(out, [0xFF, 0xFE, b'a', 0, b'\n', 0, b'b', 0, b'\n', 0]);
    }

    #[test]
    fn empty_file() {
        let d = decode(b"");
        assert_eq!(d.detected.encoding, UTF8);
        assert!(!d.detected.binary);
        assert_eq!(round_trip(b""), b"");
    }
}
