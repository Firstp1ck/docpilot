use crate::{
    error::{Error, Result},
    storage::hash,
};
use quick_xml::{events::Event, name::ResolveResult, reader::NsReader};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::{Cursor, Read},
};

pub const MAX_FILE: usize = 25 * 1024 * 1024;
pub const MAX_EXPANDED: u64 = 128 * 1024 * 1024;
pub const MAX_ENTRIES: usize = 4096;

#[derive(Clone, Debug, Default)]
pub struct XmlNode {
    pub name: String,
    pub attrs: BTreeMap<String, String>,
    pub text: String,
    pub children: Vec<XmlNode>,
}
impl XmlNode {
    pub fn attr(&self, key: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|(k, _)| k.rsplit(':').next() == Some(key))
            .map(|(_, v)| v.as_str())
    }
    pub fn all<'a>(&'a self, name: &str, out: &mut Vec<&'a XmlNode>) {
        if self.name == name {
            out.push(self);
        }
        for child in &self.children {
            child.all(name, out);
        }
    }
    pub fn nodes(&self, name: &str) -> Vec<&XmlNode> {
        let mut out = vec![];
        self.all(name, &mut out);
        out
    }
    pub fn text_content(&self) -> String {
        let mut s = self.text.clone();
        for n in &self.children {
            s.push_str(&n.text_content());
        }
        s
    }
    pub fn visible_text(&self) -> String {
        match self.name.as_str() {
            "del" | "moveFrom" | "instrText" => String::new(),
            "t" => self.text.clone(),
            "tab" => "\t".into(),
            "br" => "\n".into(),
            _ => self
                .children
                .iter()
                .map(XmlNode::visible_text)
                .collect::<Vec<_>>()
                .join(""),
        }
    }
    fn semantic(&self) -> String {
        let attrs: BTreeMap<_, _> = self
            .attrs
            .iter()
            .filter(|(k, _)| {
                !k.starts_with("xmlns")
                    && !matches!(k.rsplit(':').next().unwrap_or(k), "paraId" | "textId")
                    && !k.rsplit(':').next().unwrap_or(k).starts_with("rsid")
            })
            .map(|(k, v)| (k.rsplit(':').next().unwrap_or(k), v))
            .collect();
        format!(
            "{}|{:?}|{}|[{}]",
            self.name,
            attrs,
            self.text,
            self.children
                .iter()
                .map(XmlNode::semantic)
                .collect::<Vec<_>>()
                .join(";")
        )
    }
}
pub fn xml(data: &[u8]) -> Result<XmlNode> {
    let data = std::str::from_utf8(data)
        .map_err(|_| Error::new("xml_encoding", "DOCX XML must be UTF-8"))?;
    if data.chars().any(|c| matches!(c, '\u{0}'..='\u{8}' | '\u{b}' | '\u{c}' | '\u{e}'..='\u{1f}' | '\u{fffe}' | '\u{ffff}')) { return Err(Error::new("malformed_xml", "XML contains an invalid XML 1.0 character")); }
    let mut reader = NsReader::from_str(data);
    reader.config_mut().check_end_names = true;
    let mut stack = vec![XmlNode::default()];
    loop {
        let (namespace, event) = reader
            .read_resolved_event()
            .map_err(|e| Error::new("malformed_xml", e.to_string()))?;
        if matches!(namespace, ResolveResult::Unknown(_)) {
            return Err(Error::new(
                "malformed_xml",
                "XML uses an undeclared namespace prefix",
            ));
        }
        match event {
            Event::DocType(_) => {
                return Err(Error::new(
                    "external_xml",
                    "DTD and external entity declarations are unsupported",
                ));
            }
            Event::GeneralRef(e) => {
                let value = quick_xml::escape::unescape(&format!("&{};", e.as_ref()))
                    .map_err(|_| Error::new("external_xml", "Undefined XML entity"))?
                    .into_owned();
                stack.last_mut().unwrap().text.push_str(&value);
            }
            Event::Start(ref e) | Event::Empty(ref e) => {
                if stack.len() > 128 {
                    return Err(Error::new("xml_limit", "XML nesting exceeds 128"));
                }
                let name = e.local_name().as_ref().to_string();
                let mut node = XmlNode {
                    name,
                    ..Default::default()
                };
                for attr in e.attributes() {
                    let a = attr.map_err(|e| Error::new("malformed_xml", e.to_string()))?;
                    let k = a.key.as_ref().to_string();
                    if k != "xmlns"
                        && !k.starts_with("xmlns:")
                        && matches!(
                            reader.resolver().resolve_attribute(a.key).0,
                            ResolveResult::Unknown(_)
                        )
                    {
                        return Err(Error::new(
                            "malformed_xml",
                            "XML attribute uses an undeclared namespace prefix",
                        ));
                    }
                    let v = a
                        .normalized_value(quick_xml::XmlVersion::Implicit1_0)
                        .map_err(|e| Error::new("malformed_xml", e.to_string()))?
                        .into_owned();
                    if node.attrs.insert(k, v).is_some() {
                        return Err(Error::new("malformed_xml", "Duplicate XML attribute"));
                    }
                }
                if matches!(event, Event::Empty(_)) {
                    stack.last_mut().unwrap().children.push(node);
                } else {
                    stack.push(node);
                }
            }
            Event::Text(e) => {
                let decoded = e.into_inner();
                let text = quick_xml::escape::unescape(&decoded)
                    .map_err(|e| Error::new("malformed_xml", e.to_string()))?;
                stack.last_mut().unwrap().text.push_str(&text);
            }
            Event::CData(e) => stack.last_mut().unwrap().text.push_str(&e.into_inner()),
            Event::End(_) => {
                if stack.len() < 2 {
                    return Err(Error::new("malformed_xml", "Unexpected XML close"));
                }
                let node = stack.pop().unwrap();
                stack.last_mut().unwrap().children.push(node);
            }
            Event::Eof => break,
            _ => {}
        }
    }
    if stack.len() != 1 || stack[0].children.len() != 1 || !stack[0].text.trim().is_empty() {
        return Err(Error::new("malformed_xml", "Expected one closed XML root"));
    }
    Ok(stack.pop().unwrap().children.remove(0))
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Manifest {
    pub protected_parts: BTreeMap<String, String>,
    pub revisions: Vec<String>,
    pub comments: Vec<String>,
    pub comment_anchors: BTreeMap<String, usize>,
    pub headers_footers: BTreeMap<String, String>,
    pub relationships: Vec<String>,
    pub numbering_definitions: Vec<String>,
    pub section_count: usize,
}
pub struct Package {
    pub parts: BTreeMap<String, Vec<u8>>,
    pub xml: BTreeMap<String, XmlNode>,
    pub manifest: Manifest,
}
fn safe_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('/')
        && !name.contains(['\\', ':', '\0'])
        && name.split('/').all(|p| p != ".." && p != ".")
}
fn relationship_target(base: &str, target: &str) -> Result<String> {
    if target.contains(['\\', '\0', ':', '%']) {
        return Err(Error::new(
            "relationships",
            "Unsafe internal relationship target",
        ));
    }
    let target = target.split('#').next().unwrap_or_default();
    let mut path: Vec<&str> = if target.starts_with('/') {
        vec![]
    } else {
        base.split('/').filter(|s| !s.is_empty()).collect()
    };
    for segment in target.trim_start_matches('/').split('/') {
        match segment {
            "." | "" => (),
            ".." => {
                if path.pop().is_none() {
                    return Err(Error::new("relationships", "Relationship escapes package"));
                }
            }
            s => path.push(s),
        }
    }
    Ok(path.join("/"))
}
pub fn validate_docx_package(bytes: &[u8], source: Option<&Manifest>) -> Result<Package> {
    if bytes.len() > MAX_FILE {
        return Err(Error::new("file_limit", "DOCX exceeds 25 MiB"));
    }
    if bytes.starts_with(&[0xd0, 0xcf, 0x11, 0xe0]) {
        return Err(Error::new(
            "encrypted",
            "Encrypted/legacy Office files are unsupported. Save an unencrypted DOCX copy first.",
        ));
    }
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes))
        .map_err(|e| Error::new("corrupt_docx", format!("Cannot read DOCX ZIP: {e}")))?;
    if archive.len() > MAX_ENTRIES {
        return Err(Error::new("zip_limit", "DOCX exceeds 4096 entries"));
    }
    let mut parts = BTreeMap::new();
    let mut seen = BTreeSet::new();
    let mut expanded = 0_u64;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| {
            Error::new(
                "corrupt_docx",
                format!("Unreadable/encrypted DOCX entry: {e}"),
            )
        })?;
        let name = entry
            .name()
            .map_err(|e| Error::new("unsafe_zip", e.to_string()))?
            .into_owned();
        if !safe_name(&name)
            || !seen.insert(name.to_ascii_lowercase())
            || entry.unix_mode().is_some_and(|m| m & 0o170000 == 0o120000)
        {
            return Err(Error::new(
                "unsafe_zip",
                "DOCX contains escaping, duplicate, or symlink entries",
            ));
        }
        if entry.is_dir() {
            continue;
        }
        expanded = expanded
            .checked_add(entry.size())
            .ok_or_else(|| Error::new("zip_limit", "ZIP expansion overflow"))?;
        if expanded > MAX_EXPANDED {
            return Err(Error::new("zip_limit", "Expanded DOCX exceeds 128 MiB"));
        }
        let mut data = Vec::new();
        (&mut entry)
            .take(MAX_EXPANDED + 1)
            .read_to_end(&mut data)
            .map_err(|e| {
                Error::new(
                    "corrupt_docx",
                    format!("ZIP CRC/decompression check failed: {e}"),
                )
            })?;
        if data.len() as u64 != entry.size() {
            return Err(Error::new(
                "zip_limit",
                "ZIP size does not match expanded entry",
            ));
        }
        if name.to_ascii_lowercase().contains("vbaproject")
            || name.to_ascii_lowercase().starts_with("_xmlsignatures/")
            || name.to_ascii_lowercase().starts_with("word/embeddings/")
        {
            return Err(Error::new(
                "unsupported_docx",
                "Macros, signed DOCX files and embedded executable/OLE objects are unsupported. Save a plain unsigned DOCX copy.",
            ));
        }
        parts.insert(name, data);
    }
    for name in ["[Content_Types].xml", "_rels/.rels", "word/document.xml"] {
        if !parts.contains_key(name) {
            return Err(Error::new(
                "corrupt_docx",
                format!("Missing required DOCX part: {name}"),
            ));
        }
    }
    let mut trees = BTreeMap::new();
    for (name, bytes) in &parts {
        if name.ends_with(".xml") || name.ends_with(".rels") {
            trees.insert(name.clone(), xml(bytes)?);
        }
    }
    let types = &trees["[Content_Types].xml"];
    for entry in &types.children {
        let kind = entry.attr("ContentType").unwrap_or("").to_ascii_lowercase();
        if kind.contains("macroenabled")
            || kind.contains("vba")
            || kind.contains("digital-signature")
        {
            return Err(Error::new(
                "unsupported_docx",
                "Macro-enabled and digitally signed packages are unsupported",
            ));
        }
    }
    if types.name != "Types" || !types.nodes("Override").iter().any(|n| n.attr("PartName") == Some("/word/document.xml") && n.attr("ContentType") == Some("application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml")) { return Err(Error::new("content_types", "Package is not a macro-free DOCX document")); }
    if trees["word/document.xml"].name != "document" {
        return Err(Error::new("content_types", "Invalid Word document root"));
    }
    if !trees["word/document.xml"]
        .attrs
        .values()
        .any(|v| v == "http://schemas.openxmlformats.org/wordprocessingml/2006/main")
    {
        return Err(Error::new(
            "content_types",
            "WordprocessingML namespace is missing",
        ));
    }
    for entry in types.nodes("Override") {
        let path = entry.attr("PartName").unwrap_or("").trim_start_matches('/');
        if !safe_name(path) || !parts.contains_key(path) {
            return Err(Error::new(
                "content_types",
                "Content-type override points to a missing or unsafe part",
            ));
        }
        let content_type = entry.attr("ContentType").unwrap_or("").to_ascii_lowercase();
        if content_type.contains("macroenabled")
            || content_type.contains("vba")
            || content_type.contains("digital-signature")
        {
            return Err(Error::new(
                "unsupported_docx",
                "Macro-enabled and digitally signed packages are unsupported",
            ));
        }
    }
    if !trees["_rels/.rels"].nodes("Relationship").iter().any(|r| r.attr("Type") == Some("http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument") && r.attr("Target") == Some("word/document.xml") && r.attr("TargetMode") != Some("External")) { return Err(Error::new("relationships", "The OPC package does not identify word/document.xml as its office document")); }
    let mut relationships = vec![];
    for (name, tree) in &trees {
        if name.ends_with(".rels") {
            if tree.name != "Relationships" {
                return Err(Error::new("relationships", "Invalid OPC relationship root"));
            }
            let base = name
                .rsplit_once("/_rels/")
                .map(|(base, _)| base)
                .unwrap_or("");
            let mut ids = BTreeSet::new();
            for rel in tree.nodes("Relationship") {
                let id = rel
                    .attr("Id")
                    .ok_or_else(|| Error::new("relationships", "Relationship has no ID"))?;
                if !ids.insert(id) {
                    return Err(Error::new("relationships", "Duplicate relationship ID"));
                }
                if rel.attr("TargetMode") == Some("External") {
                    relationships.push(format!(
                        "{name}|{}|external|{}",
                        rel.attr("Type").unwrap_or(""),
                        rel.attr("Target").unwrap_or("")
                    ));
                    continue;
                }
                let target = relationship_target(base, rel.attr("Target").unwrap_or(""))?;
                if !parts.contains_key(&target) {
                    return Err(Error::new(
                        "relationships",
                        format!("{name} points to missing part {target}"),
                    ));
                }
                relationships.push(format!(
                    "{name}|{}|{target}",
                    rel.attr("Type").unwrap_or("")
                ));
            }
        }
    }
    let document = &trees["word/document.xml"];
    if trees
        .get("word/settings.xml")
        .is_some_and(|s| !s.nodes("documentProtection").is_empty())
    {
        return Err(Error::new(
            "protected_document",
            "Protected documents are unsupported",
        ));
    }
    let mut revisions = vec![];
    for kind in ["del", "ins", "moveFrom", "moveTo", "pPrChange", "rPrChange"] {
        for n in document.nodes(kind) {
            revisions.push(format!(
                "{kind}|{}|{}|{}",
                n.attr("author").unwrap_or(""),
                n.attr("date").unwrap_or(""),
                n.text_content()
            ));
        }
    }
    let comments = trees
        .get("word/comments.xml")
        .map(|tree| {
            tree.nodes("comment")
                .iter()
                .map(|n| {
                    format!(
                        "{}|{}|{}",
                        n.attr("id").unwrap_or(""),
                        n.attr("author").unwrap_or(""),
                        n.text_content()
                    )
                })
                .collect()
        })
        .unwrap_or_default();
    let mut comment_anchors = BTreeMap::new();
    for p in document.nodes("p") {
        for kind in ["commentRangeStart", "commentRangeEnd", "commentReference"] {
            for node in p.nodes(kind) {
                *comment_anchors
                    .entry(format!(
                        "{kind}|{}|{}",
                        node.attr("id").unwrap_or(""),
                        p.text_content()
                    ))
                    .or_insert(0) += 1;
            }
        }
    }
    let mut numbering_definitions = vec![];
    if let Some(numbering) = trees.get("word/numbering.xml") {
        let used: BTreeSet<_> = document
            .nodes("numId")
            .iter()
            .filter_map(|n| n.attr("val"))
            .collect();
        for num in numbering
            .nodes("num")
            .iter()
            .filter(|n| n.attr("numId").is_some_and(|id| used.contains(id)))
        {
            numbering_definitions.push(num.semantic());
            for abstract_id in num
                .nodes("abstractNumId")
                .iter()
                .filter_map(|n| n.attr("val"))
            {
                if let Some(definition) = numbering
                    .nodes("abstractNum")
                    .iter()
                    .find(|n| n.attr("abstractNumId") == Some(abstract_id))
                {
                    numbering_definitions.push(definition.semantic());
                }
            }
        }
    }
    let mut protected_parts = BTreeMap::new();
    let mut headers_footers = BTreeMap::new();
    for (name, data) in &parts {
        if name.starts_with("word/header") || name.starts_with("word/footer") {
            headers_footers.insert(
                name.clone(),
                trees
                    .get(name)
                    .map(XmlNode::semantic)
                    .unwrap_or_else(|| hash(data)),
            );
        }
        let editable = name == "[Content_Types].xml"
            || name.ends_with(".rels")
            || name.starts_with("docProps/")
            || [
                "word/document.xml",
                "word/styles.xml",
                "word/numbering.xml",
                "word/settings.xml",
                "word/fontTable.xml",
                "word/comments.xml",
                "word/commentsExtended.xml",
                "word/commentsIds.xml",
                "word/people.xml",
            ]
            .contains(&name.as_str())
            || name.starts_with("word/header")
            || name.starts_with("word/footer");
        if !editable {
            protected_parts.insert(name.clone(), hash(data));
        }
    }
    let manifest = Manifest {
        protected_parts,
        revisions,
        comments,
        comment_anchors,
        headers_footers,
        relationships,
        numbering_definitions,
        section_count: document.nodes("sectPr").len(),
    };
    if let Some(source) = source {
        for (name, digest) in &source.protected_parts {
            if manifest.protected_parts.get(name) != Some(digest) {
                return Err(Error::new(
                    "fidelity",
                    format!("Protected DOCX part changed or disappeared: {name}"),
                ));
            }
        }
        for revision in &source.revisions {
            if manifest.revisions.iter().filter(|r| *r == revision).count()
                < source.revisions.iter().filter(|r| *r == revision).count()
            {
                return Err(Error::new(
                    "fidelity",
                    "An existing human revision changed or disappeared",
                ));
            }
        }
        if source.comments != manifest.comments
            || source.comment_anchors != manifest.comment_anchors
            || source.headers_footers != manifest.headers_footers
        {
            return Err(Error::new(
                "fidelity",
                "Existing comments, anchors, headers or footers changed",
            ));
        }
        if source
            .relationships
            .iter()
            .any(|r| !manifest.relationships.contains(r))
            || source
                .numbering_definitions
                .iter()
                .any(|n| !manifest.numbering_definitions.contains(n))
            || source.section_count != manifest.section_count
        {
            return Err(Error::new(
                "fidelity",
                "Existing relationships, numbering definitions or section boundaries changed",
            ));
        }
    }
    Ok(Package {
        parts,
        xml: trees,
        manifest,
    })
}
