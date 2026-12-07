//! Context files: DOCX and PDF documents the user attaches to an open document so every
//! chat, edit, formatting and research request carries their text as read-only reference.
//!
//! The webview never names a path. Files arrive either from a native dialog opened by Rust or
//! from a window drop that Rust records here and the webview confirms by drop id. Extracted
//! text stays in memory for the app's lifetime and is never written to disk.

use crate::{
    documents::package::{MAX_ENTRIES, MAX_EXPANDED, MAX_FILE, W_NS, XmlNode, xml},
    error::{Error, Result},
    storage::hash,
};
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    io::{Cursor, Read},
    path::{Path, PathBuf},
    sync::Arc,
};

/// Files per document session.
pub const MAX_FILES: usize = 20;
/// Extracted characters per file. Longer files are rejected, never truncated.
pub const MAX_FILE_CHARS: usize = 512_000;
/// Extracted characters across all files of one document session.
pub const MAX_TOTAL_CHARS: usize = 1_000_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Docx,
    Pdf,
}
impl Kind {
    pub fn for_path(path: &Path) -> Option<Self> {
        match path
            .extension()?
            .to_string_lossy()
            .to_ascii_lowercase()
            .as_str()
        {
            "docx" => Some(Self::Docx),
            "pdf" => Some(Self::Pdf),
            _ => None,
        }
    }
}

/// Text extracted from one file, before it is attached to a document.
#[derive(Clone, Debug)]
pub struct Extracted {
    pub name: String,
    pub kind: Kind,
    pub pages: Option<usize>,
    pub text: String,
    pub sha256: String,
}

#[derive(Clone, Debug)]
struct Attachment {
    id: String,
    file: Extracted,
    chars: usize,
}

/// What the webview sees of an attachment. The text itself stays in Rust.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentWire {
    pub id: String,
    pub name: String,
    pub kind: Kind,
    pub pages: Option<usize>,
    pub chars: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rejected {
    pub name: String,
    pub code: String,
    pub message: String,
}

/// Outcome of one browse or drop: the document's complete list afterwards, how many files
/// were added, and why the others were not.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachResult {
    pub files: Vec<AttachmentWire>,
    pub added: usize,
    pub rejected: Vec<Rejected>,
}

/// Attachments of every document session opened since launch, keyed by session id.
#[derive(Default)]
pub struct Attachments {
    docs: BTreeMap<String, Vec<Attachment>>,
}
impl Attachments {
    pub fn list(&self, doc_id: &str) -> Vec<AttachmentWire> {
        self.docs
            .get(doc_id)
            .into_iter()
            .flatten()
            .map(|a| AttachmentWire {
                id: a.id.clone(),
                name: a.file.name.clone(),
                kind: a.file.kind,
                pages: a.file.pages,
                chars: a.chars,
            })
            .collect()
    }
    /// Adds a file unless it duplicates an attached one or breaks a per-document limit.
    pub fn add(&mut self, doc_id: &str, file: Extracted) -> Result<String> {
        let files = self.docs.entry(doc_id.into()).or_default();
        if files.iter().any(|a| a.file.sha256 == file.sha256) {
            return Err(Error::new(
                "duplicate_attachment",
                "This file is already attached",
            ));
        }
        if files.len() >= MAX_FILES {
            return Err(Error::new(
                "attachment_limit",
                format!("A document can have at most {MAX_FILES} context files"),
            ));
        }
        let chars = file.text.chars().count();
        let total = files.iter().map(|a| a.chars).sum::<usize>() + chars;
        if total > MAX_TOTAL_CHARS {
            return Err(Error::new(
                "attachment_limit",
                format!(
                    "Context files may hold at most {MAX_TOTAL_CHARS} characters of text per document; remove a file first"
                ),
            ));
        }
        let id = uuid::Uuid::new_v4().to_string();
        files.push(Attachment {
            id: id.clone(),
            file,
            chars,
        });
        Ok(id)
    }
    pub fn remove(&mut self, doc_id: &str, id: &str) -> Result<()> {
        let files = self.docs.get_mut(doc_id);
        let index = files
            .as_ref()
            .and_then(|files| files.iter().position(|a| a.id == id))
            .ok_or_else(|| Error::new("attachment", "This context file is no longer attached"))?;
        files.unwrap().remove(index);
        Ok(())
    }
    /// The `attachedFiles` value for a request envelope, or `None` without attachments.
    pub fn context(&self, doc_id: &str) -> Option<Value> {
        let files = self.docs.get(doc_id).filter(|files| !files.is_empty())?;
        Some(Value::Array(
            files
                .iter()
                .map(|a| {
                    json!({"name":a.file.name,"kind":a.file.kind,"pages":a.file.pages,"text":a.file.text})
                })
                .collect(),
        ))
    }
}

/// The file name shown to the user and the model: the last path component without control
/// characters, at most 255 characters.
pub fn display_name(path: &Path) -> String {
    let name: String = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
        .chars()
        .filter(|c| !c.is_control())
        .take(255)
        .collect();
    if name.is_empty() {
        "Unnamed file".into()
    } else {
        name
    }
}

/// Reads and extracts one file. Blocking; callers run it off the async runtime.
pub fn extract_path(path: &Path) -> Result<Extracted> {
    let kind = Kind::for_path(path).ok_or_else(|| {
        Error::new(
            "unsupported_attachment",
            "Only DOCX and PDF files can be attached",
        )
    })?;
    let metadata = std::fs::metadata(path)?;
    if !metadata.is_file() {
        return Err(Error::new(
            "unsupported_attachment",
            "Only files can be attached, not folders",
        ));
    }
    if metadata.len() > MAX_FILE as u64 {
        return Err(Error::new(
            "file_limit",
            "Context files may be at most 25 MiB",
        ));
    }
    let mut bytes = vec![];
    std::fs::File::open(path)?
        .take(MAX_FILE as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_FILE {
        return Err(Error::new(
            "file_limit",
            "Context files may be at most 25 MiB",
        ));
    }
    extract_bytes(display_name(path), kind, &bytes)
}

pub fn extract_bytes(name: String, kind: Kind, bytes: &[u8]) -> Result<Extracted> {
    let (text, pages) = match kind {
        Kind::Docx => (docx_text(bytes)?, None),
        Kind::Pdf => {
            let (text, pages) = pdf_text(bytes)?;
            (text, Some(pages))
        }
    };
    let chars = text.chars().count();
    if chars > MAX_FILE_CHARS {
        return Err(Error::new(
            "attachment_limit",
            format!(
                "The file holds {chars} characters of text; the limit is {MAX_FILE_CHARS} per file. Attach a shorter excerpt."
            ),
        ));
    }
    Ok(Extracted {
        name,
        kind,
        pages,
        text,
        sha256: hash(bytes),
    })
}

/// Reads only `word/document.xml`, so read-only reference files may contain macros,
/// signatures or embedded objects that the editable-document validator rejects. ZIP and XML
/// parsing keep the same expansion and nesting bounds.
fn docx_text(bytes: &[u8]) -> Result<String> {
    if bytes.starts_with(&[0xd0, 0xcf, 0x11, 0xe0]) {
        return Err(Error::new(
            "encrypted",
            "The DOCX is password-protected or a legacy Word file. Save an unprotected DOCX copy first.",
        ));
    }
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes))
        .map_err(|e| Error::new("corrupt_docx", format!("Cannot read the DOCX file: {e}")))?;
    if archive.len() > MAX_ENTRIES {
        return Err(Error::new("zip_limit", "DOCX exceeds 4096 entries"));
    }
    let mut entry = archive.by_name("word/document.xml").map_err(|_| {
        Error::new(
            "corrupt_docx",
            "The file is not a Word document: word/document.xml is missing",
        )
    })?;
    if entry.size() > MAX_EXPANDED {
        return Err(Error::new(
            "zip_limit",
            "Expanded DOCX text exceeds 128 MiB",
        ));
    }
    let mut data = vec![];
    (&mut entry)
        .take(MAX_EXPANDED + 1)
        .read_to_end(&mut data)
        .map_err(|e| Error::new("corrupt_docx", format!("DOCX decompression failed: {e}")))?;
    if data.len() as u64 > MAX_EXPANDED {
        return Err(Error::new(
            "zip_limit",
            "Expanded DOCX text exceeds 128 MiB",
        ));
    }
    let root = xml(&data)?;
    let mut lines = vec![];
    docx_blocks(&root, &mut lines);
    let text = normalize(&lines.join("\n"));
    if text.is_empty() {
        return Err(Error::new("empty_attachment", "The DOCX contains no text"));
    }
    Ok(text)
}

fn is_w(node: &XmlNode, name: &str) -> bool {
    node.namespace.as_ref() == W_NS && node.name == name
}

/// Paragraphs and tables in body order. Headings become Markdown headings and list items
/// bullets, so the model sees the document's structure.
fn docx_blocks(node: &XmlNode, out: &mut Vec<String>) {
    for child in &node.children {
        if is_w(child, "p") {
            let text = child.visible_text();
            let text = text.trim();
            if !text.is_empty() {
                out.push(format!("{}{text}", paragraph_prefix(child)));
            }
        } else if is_w(child, "tbl") {
            out.push(String::new());
            for row in child.children.iter().filter(|n| is_w(n, "tr")) {
                let cells: Vec<String> = row
                    .children
                    .iter()
                    .filter(|n| is_w(n, "tc"))
                    .map(|cell| {
                        cell.nodes("p")
                            .into_iter()
                            .map(|p| p.visible_text().trim().to_owned())
                            .filter(|t| !t.is_empty())
                            .collect::<Vec<_>>()
                            .join(" ")
                            .replace('|', "\\|")
                    })
                    .collect();
                out.push(format!("| {} |", cells.join(" | ")));
            }
            out.push(String::new());
        } else {
            docx_blocks(child, out);
        }
    }
}

fn paragraph_prefix(paragraph: &XmlNode) -> String {
    let Some(properties) = paragraph.children.iter().find(|n| is_w(n, "pPr")) else {
        return String::new();
    };
    let style = properties
        .children
        .iter()
        .find(|n| is_w(n, "pStyle"))
        .and_then(|n| n.attr("val"))
        .unwrap_or("")
        .to_ascii_lowercase();
    if style == "title" {
        return "# ".into();
    }
    if let Some(level) = style
        .strip_prefix("heading")
        .and_then(|rest| rest.parse::<usize>().ok())
        .filter(|level| (1..=9).contains(level))
    {
        return format!("{} ", "#".repeat(level));
    }
    if properties.children.iter().any(|n| is_w(n, "numPr")) {
        return "- ".into();
    }
    String::new()
}

/// Extracts every page or fails; a page that cannot be read fails the whole file rather than
/// leaving a silent gap. pdf-extract can panic on malformed input, so a panic becomes an
/// ordinary error here.
pub fn pdf_text(bytes: &[u8]) -> Result<(String, usize)> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| pdf_text_inner(bytes))).unwrap_or_else(
        |_| {
            Err(Error::new(
                "unreadable_pdf",
                "The PDF could not be read; it may be damaged or use an unsupported feature",
            ))
        },
    )
}

fn pdf_text_inner(bytes: &[u8]) -> Result<(String, usize)> {
    if !bytes
        .get(..1024)
        .unwrap_or(bytes)
        .windows(5)
        .any(|w| w == b"%PDF-")
    {
        return Err(Error::new("unreadable_pdf", "The file is not a PDF"));
    }
    let mut doc = pdf_extract::Document::load_mem(bytes)
        .map_err(|e| Error::new("unreadable_pdf", format!("The PDF could not be read: {e}")))?;
    if doc.is_encrypted() && doc.decrypt("").is_err() {
        return Err(Error::new(
            "encrypted",
            "The PDF is password-protected. Save an unprotected copy first.",
        ));
    }
    let pages: Vec<u32> = doc.get_pages().keys().copied().collect();
    if pages.is_empty() {
        return Err(Error::new("unreadable_pdf", "The PDF has no pages"));
    }
    let mut text = String::new();
    let mut has_text = false;
    for page in &pages {
        let mut raw = String::new();
        {
            let mut output = pdf_extract::PlainTextOutput::new(&mut raw);
            pdf_extract::output_doc_page(&doc, &mut output, *page).map_err(|e| {
                Error::new(
                    "unreadable_pdf",
                    format!("Page {page} of the PDF could not be read: {e}"),
                )
            })?;
        }
        let page_text = normalize(&raw);
        has_text |= !page_text.is_empty();
        if !text.is_empty() {
            text.push_str("\n\n");
        }
        text.push_str(&format!("--- Page {page} ---\n{page_text}"));
    }
    if !has_text {
        return Err(Error::new(
            "empty_attachment",
            "The PDF contains no extractable text. Scanned PDFs need text recognition (OCR) first.",
        ));
    }
    Ok((text, pages.len()))
}

/// Unifies line endings, drops control characters and trailing spaces, and collapses runs of
/// blank lines.
fn normalize(text: &str) -> String {
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    let mut out = String::with_capacity(text.len());
    let mut blank = 0;
    for line in text.lines() {
        let line: String = line
            .chars()
            .filter(|c| *c == '\t' || !c.is_control())
            .collect();
        let line = line.trim_end();
        if line.is_empty() {
            blank += 1;
            if blank > 1 {
                continue;
            }
        } else {
            blank = 0;
        }
        out.push_str(line);
        out.push('\n');
    }
    out.trim().to_owned()
}

/// A file drag over the window, as the webview sees it: counts and names, never paths.
#[derive(Clone, Debug, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum DropEvent {
    Enter {
        files: usize,
        supported: usize,
    },
    Leave,
    Drop {
        drop_id: u64,
        names: Vec<String>,
        supported: usize,
    },
}
pub type DropSink = Arc<dyn Fn(DropEvent) + Send + Sync>;

/// The latest window drop, held until the webview attaches it by id or a newer drop replaces
/// it. Only paths the user really dropped can be attached this way.
#[derive(Default)]
pub struct FileDrops {
    next: u64,
    pending: Option<(u64, Vec<PathBuf>)>,
    sink: Option<DropSink>,
}
impl FileDrops {
    pub fn watch(&mut self, sink: DropSink) {
        self.sink = Some(sink);
    }
    fn send(&self, event: DropEvent) {
        if let Some(sink) = &self.sink {
            sink(event);
        }
    }
    pub fn enter(&self, paths: &[PathBuf]) {
        self.send(DropEvent::Enter {
            files: paths.len(),
            supported: paths.iter().filter(|p| Kind::for_path(p).is_some()).count(),
        });
    }
    pub fn leave(&self) {
        self.send(DropEvent::Leave);
    }
    pub fn dropped(&mut self, paths: Vec<PathBuf>) {
        self.next += 1;
        let event = DropEvent::Drop {
            drop_id: self.next,
            names: paths.iter().map(|p| display_name(p)).collect(),
            supported: paths.iter().filter(|p| Kind::for_path(p).is_some()).count(),
        };
        self.pending = Some((self.next, paths));
        self.send(event);
    }
    /// Hands out a drop's paths once.
    pub fn take(&mut self, drop_id: u64) -> Result<Vec<PathBuf>> {
        match self.pending.take() {
            Some((id, paths)) if id == drop_id => Ok(paths),
            other => {
                self.pending = other;
                Err(Error::new(
                    "drop_expired",
                    "These dropped files are no longer available; drop them again",
                ))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_collapses_blank_runs_and_strips_controls() {
        assert_eq!(normalize("a  \r\n\r\n\r\n\u{0}b\t \n"), "a\n\nb");
    }

    #[test]
    fn a_drop_can_be_attached_once_and_only_by_its_id() {
        let mut drops = FileDrops::default();
        drops.dropped(vec!["/tmp/a.pdf".into()]);
        assert!(drops.take(2).is_err());
        assert_eq!(drops.take(1).unwrap(), vec![PathBuf::from("/tmp/a.pdf")]);
        assert_eq!(drops.take(1).unwrap_err().code, "drop_expired");
    }
}
