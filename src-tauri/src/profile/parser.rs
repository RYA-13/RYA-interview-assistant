//! Resume text extraction for PDF, DOCX, and plain-text files.
//!
//! Everything here is pure (bytes in, text out) so it can be unit-tested without a window,
//! a dialog, or the filesystem. The Tauri command layer in `profile/mod.rs` handles I/O.

use std::io::{Cursor, Read};

use quick_xml::events::Event;
use quick_xml::Reader;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::error::AppError;

/// Largest resume file accepted for parsing (a typical resume is well under 1 MB).
pub const MAX_RESUME_FILE_BYTES: usize = 15 * 1024 * 1024;
/// Largest uncompressed `word/document.xml` we are willing to inflate (zip-bomb guard).
const MAX_DOCX_XML_BYTES: u64 = 40 * 1024 * 1024;
/// Resume text is sent whole to the LLM in Phase 4, so keep it within a sane token budget.
pub const MAX_RESUME_CHARS: usize = 60_000;
/// Job descriptions are usually short; this cap still leaves plenty of headroom.
pub const MAX_JOB_DESCRIPTION_CHARS: usize = 30_000;
/// Below this many characters per PDF page the file is probably scanned images.
const LOW_TEXT_CHARS_PER_PAGE: usize = 200;

/// Supported resume source formats.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ResumeFormat {
    Pdf,
    Docx,
    Txt,
}

impl ResumeFormat {
    pub fn as_db_str(self) -> &'static str {
        match self {
            Self::Pdf => "pdf",
            Self::Docx => "docx",
            Self::Txt => "txt",
        }
    }

    pub fn from_db_str(value: &str) -> Option<Self> {
        match value {
            "pdf" => Some(Self::Pdf),
            "docx" => Some(Self::Docx),
            "txt" => Some(Self::Txt),
            _ => None,
        }
    }

    /// Detects the format from magic bytes first, then falls back to the file extension.
    pub fn detect(file_name: &str, bytes: &[u8]) -> Result<Self, AppError> {
        let extension = file_name
            .rsplit_once('.')
            .map(|(_, ext)| ext.to_ascii_lowercase())
            .unwrap_or_default();

        if bytes.starts_with(b"%PDF-") {
            return Ok(Self::Pdf);
        }
        if bytes.starts_with(b"PK\x03\x04") {
            if extension == "docx" || extension.is_empty() {
                return Ok(Self::Docx);
            }
            return Err(AppError::InvalidInput(format!(
                "'.{extension}' is a zip archive but not a .docx document"
            )));
        }
        match extension.as_str() {
            "pdf" => Err(AppError::Parse(
                "File has a .pdf extension but is not a valid PDF".into(),
            )),
            "docx" => Err(AppError::Parse(
                "File has a .docx extension but is not a valid Word document".into(),
            )),
            "doc" => Err(AppError::InvalidInput(
                "Legacy .doc files are not supported; save the resume as .docx or PDF".into(),
            )),
            "txt" | "md" | "text" | "" => Ok(Self::Txt),
            other => Err(AppError::InvalidInput(format!(
                "Unsupported resume format '.{other}'; use PDF, DOCX, or TXT"
            ))),
        }
    }
}

/// Non-fatal observations about the extracted text, rendered by the UI via i18n keys.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ParseWarning {
    /// Very little text per page: the PDF is likely scanned and may need manual cleanup.
    LowTextDensity,
    /// Text exceeded `MAX_RESUME_CHARS` and was truncated.
    Truncated,
}

/// Result of parsing a resume file, shown to the user for review before saving.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
pub struct ParsedResume {
    pub file_name: String,
    pub format: ResumeFormat,
    pub text: String,
    pub char_count: u32,
    pub word_count: u32,
    pub page_count: Option<u32>,
    pub warnings: Vec<ParseWarning>,
}

/// Parses resume bytes into normalized plain text.
pub fn parse_resume_bytes(file_name: &str, bytes: &[u8]) -> Result<ParsedResume, AppError> {
    if bytes.is_empty() {
        return Err(AppError::InvalidInput("The selected file is empty".into()));
    }
    if bytes.len() > MAX_RESUME_FILE_BYTES {
        return Err(AppError::InvalidInput(format!(
            "Resume file is too large ({} MB); the limit is {} MB",
            bytes.len() / (1024 * 1024),
            MAX_RESUME_FILE_BYTES / (1024 * 1024)
        )));
    }

    let format = ResumeFormat::detect(file_name, bytes)?;
    let (raw_text, page_count) = match format {
        ResumeFormat::Pdf => {
            let (text, pages) = extract_pdf(bytes)?;
            (join_hyphenated_line_breaks(&text), pages)
        }
        ResumeFormat::Docx => (extract_docx(bytes)?, None),
        ResumeFormat::Txt => (decode_plain_text(bytes), None),
    };

    let mut text = normalize_text(&raw_text);
    if text.is_empty() {
        return Err(AppError::Parse(match format {
            ResumeFormat::Pdf => "No selectable text found in the PDF (it may be a scanned image). Paste the resume text manually instead.".into(),
            _ => "No text found in the selected file".into(),
        }));
    }

    let mut warnings = Vec::new();
    if let Some(pages) = page_count {
        let pages = usize::try_from(pages).unwrap_or(1).max(1);
        if text.chars().count() / pages < LOW_TEXT_CHARS_PER_PAGE {
            warnings.push(ParseWarning::LowTextDensity);
        }
    }
    if truncate_chars(&mut text, MAX_RESUME_CHARS) {
        warnings.push(ParseWarning::Truncated);
    }

    Ok(ParsedResume {
        file_name: file_name.to_string(),
        format,
        char_count: count_u32(text.chars().count()),
        word_count: count_u32(text.split_whitespace().count()),
        page_count,
        text,
        warnings,
    })
}

fn extract_pdf(bytes: &[u8]) -> Result<(String, Option<u32>), AppError> {
    // pdf-extract can panic on unusual fonts/encodings; never let that take down the app.
    let outcome = std::panic::catch_unwind(|| pdf_extract::extract_text_from_mem_by_pages(bytes));
    match outcome {
        Ok(Ok(pages)) => {
            let page_count = count_u32(pages.len());
            Ok((pages.join("\n\n"), Some(page_count)))
        }
        Ok(Err(err)) => {
            let message = err.to_string();
            if message.to_ascii_lowercase().contains("encrypt") {
                Err(AppError::Parse(
                    "The PDF is password-protected; export an unprotected copy first".into(),
                ))
            } else {
                Err(AppError::Parse(format!("Could not read the PDF: {message}")))
            }
        }
        Err(_) => Err(AppError::Parse(
            "The PDF uses an encoding the parser cannot handle. Paste the resume text manually or export it again as PDF/DOCX.".into(),
        )),
    }
}

fn extract_docx(bytes: &[u8]) -> Result<String, AppError> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes))
        .map_err(|e| AppError::Parse(format!("Invalid .docx archive: {e}")))?;
    let entry = archive
        .by_name("word/document.xml")
        .map_err(|_| AppError::Parse("The .docx file has no word/document.xml body".into()))?;

    let mut xml = String::new();
    entry
        .take(MAX_DOCX_XML_BYTES + 1)
        .read_to_string(&mut xml)
        .map_err(|e| AppError::Parse(format!("Failed to read .docx body: {e}")))?;
    if xml.len() as u64 > MAX_DOCX_XML_BYTES {
        return Err(AppError::InvalidInput(
            "The .docx body is unreasonably large".into(),
        ));
    }

    docx_xml_to_text(&xml)
}

/// Converts WordprocessingML (`word/document.xml`) into plain text.
///
/// Paragraphs (`w:p`) become lines, `w:tab` becomes a tab, `w:br`/`w:cr` become line breaks,
/// and table cells are separated by tabs so rows stay readable.
pub fn docx_xml_to_text(xml: &str) -> Result<String, AppError> {
    let mut reader = Reader::from_str(xml);
    let mut out = String::with_capacity(xml.len() / 4);
    let mut in_text = false;

    loop {
        let event = reader
            .read_event()
            .map_err(|e| AppError::Parse(format!("Malformed .docx XML: {e}")))?;
        match event {
            Event::Start(start) => {
                if start.local_name().as_ref() == "t" {
                    in_text = true;
                }
            }
            Event::Empty(empty) => match empty.local_name().as_ref() {
                "tab" => out.push('\t'),
                "br" | "cr" => out.push('\n'),
                _ => {}
            },
            Event::End(end) => match end.local_name().as_ref() {
                "t" => in_text = false,
                "p" => out.push('\n'),
                "tc" => out.push('\t'),
                _ => {}
            },
            Event::Text(text) if in_text => out.push_str(&text.into_inner()),
            Event::CData(cdata) if in_text => out.push_str(&cdata.into_inner()),
            Event::GeneralRef(reference) if in_text => {
                if let Ok(Some(ch)) = reference.resolve_char_ref() {
                    out.push(ch);
                } else {
                    match reference.into_inner().as_ref() {
                        "amp" => out.push('&'),
                        "lt" => out.push('<'),
                        "gt" => out.push('>'),
                        "quot" => out.push('"'),
                        "apos" => out.push('\''),
                        _ => {}
                    }
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }

    Ok(out)
}

fn decode_plain_text(bytes: &[u8]) -> String {
    let without_bom = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    String::from_utf8_lossy(without_bom).into_owned()
}

/// Re-joins words that PDF layout split across lines with a hyphen (`test-\ning` → `testing`).
/// Only lowercase-letter/hyphen/newline/lowercase-letter sequences are joined, so real
/// hyphenated compounds at line ends (`Full-\nStack`) and bullet dashes are left alone.
pub fn join_hyphenated_line_breaks(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '-'
            && i > 0
            && chars[i - 1].is_lowercase()
            && chars.get(i + 1) == Some(&'\n')
            && chars.get(i + 2).is_some_and(|c| c.is_lowercase())
        {
            i += 2;
            continue;
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

/// Normalizes extracted text: unified newlines, ligatures expanded, control characters removed,
/// trailing spaces trimmed, and runs of blank lines collapsed to a single blank line.
pub fn normalize_text(raw: &str) -> String {
    let mut cleaned = String::with_capacity(raw.len());
    for ch in raw.replace("\r\n", "\n").replace('\r', "\n").chars() {
        match ch {
            '\u{FB00}' => cleaned.push_str("ff"),
            '\u{FB01}' => cleaned.push_str("fi"),
            '\u{FB02}' => cleaned.push_str("fl"),
            '\u{FB03}' => cleaned.push_str("ffi"),
            '\u{FB04}' => cleaned.push_str("ffl"),
            '\u{00A0}' | '\u{2007}' | '\u{202F}' => cleaned.push(' '),
            '\u{00AD}' | '\u{200B}' | '\u{FEFF}' => {}
            '\n' | '\t' => cleaned.push(ch),
            c if c.is_control() => {}
            c => cleaned.push(c),
        }
    }

    let mut out = String::with_capacity(cleaned.len());
    let mut blank_run = 0usize;
    for line in cleaned.lines() {
        let line = line.trim_end();
        if line.trim().is_empty() {
            blank_run += 1;
            if blank_run > 1 || out.is_empty() {
                continue;
            }
            out.push('\n');
        } else {
            blank_run = 0;
            out.push_str(line);
            out.push('\n');
        }
    }
    out.trim().to_string()
}

/// Truncates `text` to at most `max_chars` characters on a char boundary. Returns true if cut.
pub fn truncate_chars(text: &mut String, max_chars: usize) -> bool {
    match text.char_indices().nth(max_chars) {
        Some((byte_idx, _)) => {
            text.truncate(byte_idx);
            let trimmed_len = text.trim_end().len();
            text.truncate(trimmed_len);
            true
        }
        None => false,
    }
}

fn count_u32(value: usize) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn build_docx(document_xml: &str) -> Vec<u8> {
        let mut buffer = Cursor::new(Vec::new());
        {
            let mut writer = zip::ZipWriter::new(&mut buffer);
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);
            writer.start_file("[Content_Types].xml", options).unwrap();
            writer.write_all(b"<Types/>").unwrap();
            writer.start_file("word/document.xml", options).unwrap();
            writer.write_all(document_xml.as_bytes()).unwrap();
            writer.finish().unwrap();
        }
        buffer.into_inner()
    }

    fn build_pdf(lines: &[&str]) -> Vec<u8> {
        use lopdf::content::{Content, Operation};
        use lopdf::{dictionary, Document, Object, Stream};

        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let font_id = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica",
        });
        let resources_id = doc.add_object(dictionary! {
            "Font" => dictionary! { "F1" => font_id },
        });
        let mut operations = vec![
            Operation::new("BT", vec![]),
            Operation::new("Tf", vec!["F1".into(), 12.into()]),
            Operation::new("TL", vec![16.into()]),
            Operation::new("Td", vec![72.into(), 760.into()]),
        ];
        for line in lines {
            operations.push(Operation::new("Tj", vec![Object::string_literal(*line)]));
            operations.push(Operation::new("T*", vec![]));
        }
        operations.push(Operation::new("ET", vec![]));
        let content = Content { operations };
        let content_id = doc.add_object(Stream::new(dictionary! {}, content.encode().unwrap()));
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "Contents" => content_id,
        });
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => vec![page_id.into()],
                "Count" => 1,
                "Resources" => resources_id,
                "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
            }),
        );
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        doc.trailer.set("Root", catalog_id);
        let mut out = Vec::new();
        doc.save_to(&mut out).unwrap();
        out
    }

    #[test]
    fn detects_formats_by_magic_bytes_and_extension() {
        assert_eq!(
            ResumeFormat::detect("cv.bin", b"%PDF-1.7 ...").unwrap(),
            ResumeFormat::Pdf
        );
        assert_eq!(
            ResumeFormat::detect("cv.docx", b"PK\x03\x04rest").unwrap(),
            ResumeFormat::Docx
        );
        assert_eq!(
            ResumeFormat::detect("cv.TXT", b"hello").unwrap(),
            ResumeFormat::Txt
        );
        assert!(matches!(
            ResumeFormat::detect("cv.pdf", b"not a pdf"),
            Err(AppError::Parse(_))
        ));
        assert!(matches!(
            ResumeFormat::detect("cv.doc", b"\xD0\xCF\x11\xE0"),
            Err(AppError::InvalidInput(_))
        ));
        assert!(matches!(
            ResumeFormat::detect("cv.png", b"\x89PNG"),
            Err(AppError::InvalidInput(_))
        ));
    }

    #[test]
    fn parses_plain_text_with_bom_crlf_and_blank_line_runs() {
        let raw = "\u{FEFF}Ayub Maulana\r\n\r\n\r\n\r\nSenior Engineer   \r\nOﬃce ﬁles\u{00A0}here\u{0007}\r\n";
        let parsed = parse_resume_bytes("resume.txt", raw.as_bytes()).unwrap();
        assert_eq!(parsed.format, ResumeFormat::Txt);
        assert_eq!(
            parsed.text,
            "Ayub Maulana\n\nSenior Engineer\nOffice files here"
        );
        assert_eq!(parsed.word_count, 7);
        assert_eq!(parsed.page_count, None);
        assert!(parsed.warnings.is_empty());
    }

    #[test]
    fn parses_docx_paragraphs_tabs_breaks_tables_and_entities() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>Ayub Maulana</w:t></w:r></w:p>
    <w:p><w:r><w:t xml:space="preserve">Rust </w:t></w:r><w:r><w:t>&amp; TypeScript</w:t></w:r></w:p>
    <w:p><w:r><w:t>Skills</w:t><w:tab/><w:t>Tauri</w:t><w:br/><w:t>Line two</w:t></w:r></w:p>
    <w:tbl><w:tr>
      <w:tc><w:p><w:r><w:t>2021</w:t></w:r></w:p></w:tc>
      <w:tc><w:p><w:r><w:t>Caf&#233; Corp</w:t></w:r></w:p></w:tc>
    </w:tr></w:tbl>
    <w:p><w:r><w:instrText>IGNORED FIELD CODE</w:instrText></w:r></w:p>
  </w:body>
</w:document>"#;
        let parsed = parse_resume_bytes("resume.docx", &build_docx(xml)).unwrap();
        assert_eq!(parsed.format, ResumeFormat::Docx);
        assert!(parsed
            .text
            .starts_with("Ayub Maulana\nRust & TypeScript\nSkills\tTauri\nLine two"));
        assert!(parsed.text.contains("2021"));
        assert!(parsed.text.contains("Café Corp"));
        assert!(!parsed.text.contains("IGNORED"));
    }

    #[test]
    fn rejects_docx_without_document_body() {
        let mut buffer = Cursor::new(Vec::new());
        {
            let mut writer = zip::ZipWriter::new(&mut buffer);
            writer
                .start_file("other.xml", zip::write::SimpleFileOptions::default())
                .unwrap();
            writer.write_all(b"<x/>").unwrap();
            writer.finish().unwrap();
        }
        let err = parse_resume_bytes("resume.docx", &buffer.into_inner()).unwrap_err();
        assert!(matches!(err, AppError::Parse(_)));
    }

    #[test]
    fn parses_generated_pdf_and_reports_page_count() {
        let lines = [
            "Ayub Maulana - Senior Software Engineer",
            "Experience: Built desktop apps with Rust, Tauri, and React for five years.",
            "Led migration of a payments platform to async Rust services with tokio.",
            "Skills: Rust, TypeScript, SQLite, WebSockets, audio pipelines, macOS APIs.",
            "Education: Bachelor of Computer Science, Universitas Indonesia, 2016.",
        ];
        let parsed = parse_resume_bytes("resume.pdf", &build_pdf(&lines)).unwrap();
        assert_eq!(parsed.format, ResumeFormat::Pdf);
        assert_eq!(parsed.page_count, Some(1));
        assert!(
            parsed.text.contains("Ayub Maulana"),
            "text: {}",
            parsed.text
        );
        assert!(parsed.text.contains("Senior Software Engineer"));
        assert!(parsed.text.contains("Universitas Indonesia"));
        assert!(
            parsed.warnings.is_empty(),
            "warnings: {:?}",
            parsed.warnings
        );
    }

    #[test]
    fn flags_sparse_pdf_as_low_text_density() {
        let parsed = parse_resume_bytes("scan.pdf", &build_pdf(&["Page 1"])).unwrap();
        assert!(parsed.warnings.contains(&ParseWarning::LowTextDensity));
    }

    #[test]
    fn rejects_empty_corrupt_and_textless_inputs() {
        assert!(matches!(
            parse_resume_bytes("a.txt", b""),
            Err(AppError::InvalidInput(_))
        ));
        assert!(matches!(
            parse_resume_bytes("a.txt", b"  \n\t \r\n "),
            Err(AppError::Parse(_))
        ));
        assert!(matches!(
            parse_resume_bytes("a.pdf", b"%PDF-1.4 garbage without objects"),
            Err(AppError::Parse(_))
        ));
        assert!(matches!(
            parse_resume_bytes("a.pdf", &build_pdf(&[])),
            Err(AppError::Parse(_))
        ));
    }

    #[test]
    fn joins_only_lowercase_hyphenated_line_breaks() {
        assert_eq!(
            join_hyphenated_line_breaks("software test-\ning and dash-\nboards"),
            "software testing and dashboards"
        );
        assert_eq!(join_hyphenated_line_breaks("Full-\nStack"), "Full-\nStack");
        assert_eq!(
            join_hyphenated_line_breaks("skills\n- Rust"),
            "skills\n- Rust"
        );
        assert_eq!(join_hyphenated_line_breaks("2018 -\n2022"), "2018 -\n2022");
    }

    #[test]
    fn truncates_overlong_text_on_char_boundary() {
        let long = "é".repeat(MAX_RESUME_CHARS + 50);
        let parsed = parse_resume_bytes("long.txt", long.as_bytes()).unwrap();
        assert_eq!(parsed.char_count as usize, MAX_RESUME_CHARS);
        assert!(parsed.warnings.contains(&ParseWarning::Truncated));
    }
}
