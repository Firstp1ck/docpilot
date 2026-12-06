use crate::{
    documents::package::{MAX_FILE, validate_docx_package},
    error::{Error, Result},
    storage::hash,
};
use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use cap_std::{
    ambient_authority,
    fs::{Dir, OpenOptions},
};
use serde::Serialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    io::Read,
    path::Path,
};
use uuid::Uuid;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Chunk {
    pub id: String,
    pub file: String,
    pub section: String,
    pub text: String,
    pub file_hash: String,
    pub root_revision: String,
}
#[derive(Clone, Debug, Serialize)]
pub struct Skipped {
    pub file: String,
    pub reason: String,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanReport {
    pub revision: String,
    pub indexed_files: usize,
    pub indexed_paths: Vec<String>,
    pub chunks: usize,
    pub skipped: Vec<Skipped>,
    pub truncated: bool,
    pub notice: Option<String>,
}
pub struct References {
    root: Dir,
    pub revision: String,
    pub display_root: String,
    chunks: Vec<Chunk>,
    report: ScanReport,
}
fn blocked(metadata: &cap_std::fs::Metadata) -> bool {
    let symlink = metadata.file_type().is_symlink();
    #[cfg(windows)]
    {
        use cap_std::fs::MetadataExt;
        symlink || metadata.file_attributes() & (0x400 | 0x2) != 0
    }
    #[cfg(not(windows))]
    {
        symlink
    }
}
impl References {
    pub fn select(path: &Path) -> Result<Self> {
        let root = Dir::open_ambient_dir(path, ambient_authority())?;
        let revision = Uuid::new_v4().to_string();
        Ok(Self {
            root,
            display_root: path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            revision: revision.clone(),
            chunks: vec![],
            report: ScanReport {
                revision,
                indexed_files: 0,
                indexed_paths: vec![],
                chunks: 0,
                skipped: vec![],
                truncated: false,
                notice: None,
            },
        })
    }
    pub fn scan(&mut self) -> Result<ScanReport> {
        self.revision = Uuid::new_v4().to_string();
        self.chunks.clear();
        let mut report = ScanReport {
            revision: self.revision.clone(),
            indexed_files: 0,
            indexed_paths: vec![],
            chunks: 0,
            skipped: vec![],
            truncated: false,
            notice: None,
        };
        let root = self.root.try_clone()?;
        let mut entries = 0;
        let mut chars = 0;
        self.walk(
            &root,
            Path::new(""),
            0,
            &mut entries,
            &mut chars,
            &mut report,
        )?;
        report.chunks = self.chunks.len();
        if report.truncated {
            report.notice = Some("Reference scan reached a limit (500 files, 5000 entries, depth 32, 512,000 characters/file or 16 million total characters). Narrow the folder or review the skipped-file list.".into());
        }
        self.report = report.clone();
        Ok(report)
    }
    fn walk(
        &mut self,
        dir: &Dir,
        prefix: &Path,
        depth: usize,
        entries: &mut usize,
        chars: &mut usize,
        report: &mut ScanReport,
    ) -> Result<()> {
        if depth > 32 {
            report.truncated = true;
            return Ok(());
        }
        let remaining = 5000_usize.saturating_sub(*entries);
        let mut children = dir
            .entries()?
            .take(remaining + 1)
            .collect::<std::io::Result<Vec<_>>>()?;
        if children.len() > remaining {
            children.truncate(remaining);
            report.truncated = true;
        }
        children.sort_by_key(|e| e.file_name());
        for entry in children {
            *entries += 1;
            if *entries > 5000 || report.indexed_files >= 500 || *chars >= 16_000_000 {
                report.truncated = true;
                break;
            }
            let name = entry.file_name();
            let path = prefix.join(&name);
            let display = path.to_string_lossy().into_owned();
            let meta = match dir.symlink_metadata(&name) {
                Ok(m) => m,
                Err(e) => {
                    report.skipped.push(Skipped {
                        file: display,
                        reason: e.to_string(),
                    });
                    continue;
                }
            };
            let reason = if name.to_string_lossy().starts_with('.') {
                Some("Hidden configuration is excluded")
            } else if name.to_string_lossy().starts_with("~$") {
                Some("Office lock file is excluded")
            } else if blocked(&meta) {
                Some("Symlink, junction or reparse point is excluded")
            } else {
                None
            };
            if let Some(reason) = reason {
                report.skipped.push(Skipped {
                    file: display,
                    reason: reason.into(),
                });
                continue;
            }
            if meta.is_dir() {
                match dir.open_dir_nofollow(&name) {
                    Ok(child) => self.walk(&child, &path, depth + 1, entries, chars, report)?,
                    Err(e) => report.skipped.push(Skipped {
                        file: display,
                        reason: format!("Cannot open directory without following links: {e}"),
                    }),
                }
                continue;
            }
            if !meta.is_file() {
                report.skipped.push(Skipped {
                    file: display,
                    reason: "Not an ordinary file".into(),
                });
                continue;
            }
            let result = self.extract(dir, Path::new(&name));
            match result {
                Ok((text, digest)) => {
                    report.indexed_files += 1;
                    report.indexed_paths.push(display.clone());
                    let count = text.chars().count();
                    let remaining = (16_000_000_usize - *chars).min(512_000);
                    let text: String = text.chars().take(remaining).collect();
                    *chars += text.chars().count();
                    if count > remaining {
                        report.truncated = true;
                        report.skipped.push(Skipped {
                            file: display.clone(),
                            reason:
                                "Text extraction truncated at the visible index character budget"
                                    .into(),
                        });
                    }
                    let characters: Vec<char> = text.chars().collect();
                    for (i, piece) in characters.chunks(2000).enumerate() {
                        self.chunks.push(Chunk {
                            id: format!("c{}", Uuid::new_v4().simple()),
                            file: display.clone(),
                            section: format!("Excerpt {}", i + 1),
                            text: piece.iter().collect(),
                            file_hash: digest.clone(),
                            root_revision: self.revision.clone(),
                        });
                    }
                }
                Err(e) => report.skipped.push(Skipped {
                    file: display,
                    reason: e.message,
                }),
            }
        }
        Ok(())
    }
    fn extract(&self, dir: &Dir, name: &Path) -> Result<(String, String)> {
        let ext = name
            .extension()
            .unwrap_or_default()
            .to_string_lossy()
            .to_ascii_lowercase();
        if !["docx", "md", "txt", "pdf"].contains(&ext.as_str()) {
            return Err(Error::new(
                "unsupported_reference",
                "Unsupported reference type; select DOCX, UTF-8 Markdown or text",
            ));
        }
        let mut options = OpenOptions::new();
        options.read(true).follow(FollowSymlinks::No);
        let file = dir.open_with(name, &options)?;
        let meta = file.metadata()?;
        if blocked(&meta) || !meta.is_file() {
            return Err(Error::new(
                "reference_link",
                "Reference changed into a link or non-file during open",
            ));
        }
        if meta.len() > MAX_FILE as u64 {
            return Err(Error::new("file_limit", "Reference exceeds 25 MiB"));
        }
        let mut bytes = vec![];
        file.take((MAX_FILE + 1) as u64).read_to_end(&mut bytes)?;
        if bytes.len() > MAX_FILE {
            return Err(Error::new("file_limit", "Reference exceeds 25 MiB"));
        }
        let digest = hash(&bytes);
        let text = match ext.as_str() {
            "docx" => {
                let package = validate_docx_package(&bytes, None)?;
                let doc = &package.xml["word/document.xml"];
                let mut text = String::new();
                for p in doc.nodes("p") {
                    let style = p
                        .nodes("pStyle")
                        .first()
                        .and_then(|n| n.attr("val"))
                        .unwrap_or("Normal");
                    let list = p.nodes("numPr").first().map(|_| " list item").unwrap_or("");
                    text.push_str(&format!("[{style}{list}] {}\n", p.visible_text()));
                }
                for table in doc.nodes("tbl") {
                    text.push_str("[Table]\n");
                    for row in table.children.iter().filter(|n| n.name == "tr") {
                        text.push_str(
                            &row.children
                                .iter()
                                .filter(|n| n.name == "tc")
                                .map(|n| n.visible_text())
                                .collect::<Vec<_>>()
                                .join(" | "),
                        );
                        text.push('\n');
                    }
                }
                text
            }
            "pdf" => {
                return Err(Error::new(
                    "unextractable_pdf",
                    "PDF text extraction is unavailable in this build; image-only, encrypted and malformed PDFs cannot be treated as authority. Supply a DOCX or text copy.",
                ));
            }
            _ => String::from_utf8(bytes).map_err(|_| {
                Error::new(
                    "encoding",
                    "Reference is not valid UTF-8; save a UTF-8 copy",
                )
            })?,
        };
        if text.trim().is_empty() {
            return Err(Error::new(
                "empty_reference",
                "Reference has no extractable text",
            ));
        }
        Ok((text, digest))
    }
    pub fn chunk_count(&self) -> usize {
        self.chunks.len()
    }
    pub fn samples(&self) -> Vec<String> {
        self.chunks
            .iter()
            .take(12)
            .map(|c| c.text.clone())
            .collect()
    }
    pub fn sample_chunks(&self, max_chunks: usize, max_chars: usize) -> Vec<Chunk> {
        let mut counts = BTreeMap::new();
        let mut total_chars = 0usize;
        let mut out = vec![];
        for chunk in &self.chunks {
            if out.len() >= max_chunks {
                break;
            }
            let count = counts.entry(&chunk.file).or_insert(0usize);
            if *count >= 2 {
                continue;
            }
            let len = chunk.text.chars().count();
            if total_chars + len > max_chars {
                continue;
            }
            *count += 1;
            total_chars += len;
            out.push(chunk.clone());
        }
        out
    }
    pub fn search(&self, query: &str, limit: usize) -> Result<Vec<Chunk>> {
        if !(1..=6).contains(&limit) || !(1..=256).contains(&query.chars().count()) {
            return Err(Error::new(
                "search",
                "Search query must contain 1–256 characters and limit must be 1–6",
            ));
        }
        let tokens: BTreeSet<_> = query
            .split(|c: char| !c.is_alphanumeric())
            .filter(|s| !s.is_empty())
            .map(str::to_lowercase)
            .collect();
        let mut ranked: Vec<_> = self
            .chunks
            .iter()
            .map(|c| {
                let text = c.text.to_lowercase();
                let score = tokens.iter().filter(|t| text.contains(t.as_str())).count();
                (score, c)
            })
            .filter(|(s, _)| *s > 0)
            .collect();
        ranked.sort_by(|a, b| {
            b.0.cmp(&a.0)
                .then_with(|| a.1.file.cmp(&b.1.file))
                .then_with(|| a.1.section.cmp(&b.1.section))
        });
        let mut counts = BTreeMap::new();
        let mut out = vec![];
        for (_, chunk) in ranked {
            let count = counts.entry(&chunk.file).or_insert(0);
            if *count >= 2 {
                continue;
            }
            *count += 1;
            out.push(chunk.clone());
            if out.len() == limit {
                break;
            }
        }
        Ok(out)
    }
}
#[derive(Default)]
pub struct Broker {
    revision: String,
    issued: BTreeMap<String, Chunk>,
    rounds: usize,
    excerpt_chars: usize,
}
impl Broker {
    pub fn new(revision: &str) -> Self {
        Self {
            revision: revision.into(),
            ..Default::default()
        }
    }
    pub fn seed(&mut self, refs: &References, max_chunks: usize, max_chars: usize) -> Vec<Chunk> {
        if refs.revision != self.revision {
            return vec![];
        }
        let budget = max_chars.min(12000usize.saturating_sub(self.excerpt_chars));
        let chunks = refs.sample_chunks(max_chunks, budget);
        for chunk in &chunks {
            self.excerpt_chars += chunk.text.chars().count();
            self.issued.insert(chunk.id.clone(), chunk.clone());
        }
        chunks
    }
    pub fn handle(&mut self, refs: &References, request: &serde_json::Value) -> Result<Vec<Chunk>> {
        if refs.revision != self.revision || self.rounds >= 2 {
            return Err(Error::new(
                "broker_scope",
                "Reference root changed or the two follow-up rounds are exhausted",
            ));
        }
        let kind = request["kind"].as_str().unwrap_or("");
        let chunks = match kind {
            "search" => {
                crate::prompt::validate_output("search", request)?;
                refs.search(
                    request["query"].as_str().unwrap(),
                    request["limit"].as_u64().unwrap() as usize,
                )?
            }
            "read" => {
                crate::prompt::validate_output("read", request)?;
                let mut out = vec![];
                for id in request["chunkIds"].as_array().unwrap() {
                    out.push(
                        self.issued
                            .get(id.as_str().unwrap())
                            .ok_or_else(|| {
                                Error::new(
                                    "broker_scope",
                                    "Chunk was not issued in this request/root revision",
                                )
                            })?
                            .clone(),
                    );
                }
                out
            }
            _ => {
                return Err(Error::new(
                    "broker",
                    "Expected a bounded search or read request",
                ));
            }
        };
        let mut accepted = vec![];
        let mut added_chars = 0usize;
        for chunk in chunks {
            let chunk_chars = if self.issued.contains_key(&chunk.id) {
                0
            } else {
                chunk.text.chars().count()
            };
            if self.excerpt_chars + added_chars + chunk_chars > 12000 {
                if kind == "search" {
                    continue;
                }
                return Err(Error::new(
                    "broker_limit",
                    "Research exceeds 12,000 excerpt characters",
                ));
            }
            added_chars += chunk_chars;
            accepted.push(chunk);
        }
        self.rounds += 1;
        self.excerpt_chars += added_chars;
        for chunk in &accepted {
            self.issued.insert(chunk.id.clone(), chunk.clone());
        }
        Ok(accepted)
    }
    pub fn issued_ids(&self) -> BTreeSet<String> {
        self.issued.keys().cloned().collect()
    }
}
