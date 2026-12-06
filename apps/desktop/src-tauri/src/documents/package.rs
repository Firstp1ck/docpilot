use crate::{
    error::{Error, Result},
    storage::hash,
};
use quick_xml::{events::Event, name::ResolveResult, reader::NsReader};
use serde::{Deserialize, Serialize};
use std::{
    borrow::Cow,
    collections::{BTreeMap, BTreeSet},
    io::{Cursor, Read},
};

pub const W_NS: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R_NS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const OPC_NS: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const CT_NS: &str = "http://schemas.openxmlformats.org/package/2006/content-types";
const A_NS: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const V_NS: &str = "urn:schemas-microsoft-com:vml";
const MC_NS: &str = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const W14_NS: &str = "http://schemas.microsoft.com/office/word/2010/wordml";
const W15_NS: &str = "http://schemas.microsoft.com/office/word/2012/wordml";
const XML_NS: &str = "http://www.w3.org/XML/1998/namespace";

pub const MAX_FILE: usize = 25 * 1024 * 1024;
pub const MAX_EXPANDED: u64 = 128 * 1024 * 1024;
pub const MAX_ENTRIES: usize = 4096;

fn intern_namespace(ns: &str) -> Cow<'static, str> {
    match ns {
        "" => Cow::Borrowed(""),
        W_NS => Cow::Borrowed(W_NS),
        R_NS => Cow::Borrowed(R_NS),
        OPC_NS => Cow::Borrowed(OPC_NS),
        CT_NS => Cow::Borrowed(CT_NS),
        A_NS => Cow::Borrowed(A_NS),
        V_NS => Cow::Borrowed(V_NS),
        MC_NS => Cow::Borrowed(MC_NS),
        W14_NS => Cow::Borrowed(W14_NS),
        W15_NS => Cow::Borrowed(W15_NS),
        XML_NS => Cow::Borrowed(XML_NS),
        other => Cow::Owned(other.to_string()),
    }
}

#[derive(Clone, Debug, Default)]
pub struct XmlNode {
    pub name: String,
    pub namespace: Cow<'static, str>,
    attrs: Vec<(Cow<'static, str>, String, String)>,
    pub text: String,
    pub children: Vec<XmlNode>,
}
impl XmlNode {
    pub fn attr(&self, key: &str) -> Option<&str> {
        self.attr_ns(if self.namespace == W_NS { W_NS } else { "" }, key)
    }
    pub fn attr_ns(&self, namespace: &str, key: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|(ns, local, _)| ns.as_ref() == namespace && local == key)
            .map(|(_, _, v)| v.as_str())
    }
    fn is(&self, namespace: &str, name: &str) -> bool {
        self.namespace.as_ref() == namespace && self.name == name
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
        let mut s = String::new();
        self.append_text_content(&mut s);
        s
    }
    fn append_text_content(&self, out: &mut String) {
        out.push_str(&self.text);
        for n in &self.children {
            n.append_text_content(out);
        }
    }
    pub fn visible_text(&self) -> String {
        let mut out = String::new();
        self.append_visible_text(&mut out);
        out
    }
    fn append_visible_text(&self, out: &mut String) {
        if self.namespace.as_ref() == W_NS {
            match self.name.as_str() {
                "del" | "moveFrom" | "instrText" => return,
                "t" => {
                    out.push_str(&self.text);
                    return;
                }
                "tab" => {
                    out.push('\t');
                    return;
                }
                "br" | "cr" => {
                    out.push('\n');
                    return;
                }
                "noBreakHyphen" => {
                    out.push('-');
                    return;
                }
                _ => {}
            }
        }
        for child in &self.children {
            child.append_visible_text(out);
        }
    }
    fn semantic(&self) -> String {
        self.canonical(false)
    }
    fn canonical(&self, revision: bool) -> String {
        serde_json::to_string(&self.canonical_value(revision)).unwrap()
    }
    fn canonical_value(&self, revision: bool) -> serde_json::Value {
        let is_rev = revision && self.namespace.as_ref() == W_NS && revision_kind(&self.name);
        let mut attrs = BTreeMap::new();
        for (ns, local, value) in &self.attrs {
            let keep = if is_rev {
                !(ns.as_ref() == W_NS && local == "id")
            } else {
                !matches!(local.as_str(), "paraId" | "textId") && !local.starts_with("rsid")
            };
            if keep {
                attrs.insert(format!("{{{ns}}}{local}"), value.as_str());
            }
        }
        // JSON tuples keep names, attribute values, text and child boundaries unambiguous.
        serde_json::json!([
            self.namespace.as_ref(),
            &self.name,
            attrs,
            &self.text,
            self.children
                .iter()
                .map(|n| n.canonical_value(revision))
                .collect::<Vec<_>>()
        ])
    }
}
fn namespace_uri(namespace: ResolveResult<'_>) -> Result<Cow<'static, str>> {
    match namespace {
        ResolveResult::Bound(ns) => Ok(intern_namespace(ns.as_ref())),
        ResolveResult::Unbound => Ok(Cow::Borrowed("")),
        ResolveResult::Unknown(_) => {
            Err(Error::new("malformed_xml", "Undeclared namespace prefix"))
        }
    }
}

struct ParsedXml {
    root: XmlNode,
    has_revisions: bool,
    has_comment_markers: bool,
    has_bookmarks: bool,
}

fn has_invalid_xml10_bytes(bytes: &[u8]) -> bool {
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if b < 0x20 {
            if !matches!(b, b'\t' | b'\n' | b'\r') {
                return true;
            }
        } else if b == 0xef && i + 2 < bytes.len() && bytes[i + 1] == 0xbf && matches!(bytes[i + 2], 0xbe | 0xbf) {
            return true;
        }
        i += 1;
    }
    false
}

fn parse_xml(data: &[u8]) -> Result<ParsedXml> {
    let data = std::str::from_utf8(data)
        .map_err(|_| Error::new("xml_encoding", "DOCX XML must be UTF-8"))?;
    if has_invalid_xml10_bytes(data.as_bytes()) {
        return Err(Error::new(
            "malformed_xml",
            "XML contains an invalid XML 1.0 character",
        ));
    }
    let mut reader = NsReader::from_str(data);
    reader.config_mut().check_end_names = true;
    let mut stack = Vec::with_capacity(16);
    stack.push(XmlNode::default());
    let mut has_revisions = false;
    let mut has_comment_markers = false;
    let mut has_bookmarks = false;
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
                let local_str = e.local_name();
                let name = local_str.as_ref().to_string();
                let ns = namespace_uri(namespace)?;
                if ns.as_ref() == W_NS {
                    if revision_kind(&name) {
                        has_revisions = true;
                    } else if matches!(
                        name.as_str(),
                        "commentRangeStart" | "commentRangeEnd" | "commentReference"
                    ) {
                        has_comment_markers = true;
                    } else if matches!(name.as_str(), "bookmarkStart" | "bookmarkEnd") {
                        has_bookmarks = true;
                    }
                }
                let mut node = XmlNode {
                    name,
                    namespace: ns,
                    ..Default::default()
                };
                for attr in e.attributes() {
                    let a = attr.map_err(|e| Error::new("malformed_xml", e.to_string()))?;
                    let raw = a.key.as_ref();
                    if raw == "xmlns" || raw.starts_with("xmlns:") {
                        continue;
                    }
                    let (ans, local) = reader.resolver().resolve_attribute(a.key);
                    let attr_ns = namespace_uri(ans)?;
                    let local_name = local.as_ref();
                    if node
                        .attrs
                        .iter()
                        .any(|(existing_ns, existing_local, _)| {
                            existing_ns.as_ref() == attr_ns.as_ref()
                                && existing_local == local_name
                        })
                    {
                        return Err(Error::new("malformed_xml", "Duplicate XML attribute"));
                    }
                    let v = a
                        .normalized_value(quick_xml::XmlVersion::Implicit1_0)
                        .map_err(|e| Error::new("malformed_xml", e.to_string()))?
                        .into_owned();
                    node.attrs.push((attr_ns, local_name.to_string(), v));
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
    Ok(ParsedXml {
        root: stack.pop().unwrap().children.remove(0),
        has_revisions,
        has_comment_markers,
        has_bookmarks,
    })
}

pub fn xml(data: &[u8]) -> Result<XmlNode> {
    parse_xml(data).map(|parsed| parsed.root)
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Manifest {
    #[serde(default)]
    pub semantic_version: u8,
    pub protected_parts: BTreeMap<String, String>,
    pub revisions: Vec<String>,
    pub comments: Vec<String>,
    pub comment_anchors: BTreeMap<String, usize>,
    pub headers_footers: BTreeMap<String, String>,
    pub relationships: Vec<String>,
    pub numbering_definitions: Vec<String>,
    pub section_count: usize,
}
impl Manifest {
    pub fn needs_semantic_upgrade(&self) -> bool {
        self.semantic_version < 3
            || self
                .revisions
                .iter()
                .chain(&self.comments)
                .chain(&self.relationships)
                .chain(self.headers_footers.values())
                .chain(&self.numbering_definitions)
                .any(|value| !value.starts_with('['))
    }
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
fn is_word_name(name: &str) -> bool {
    matches!(
        name,
        "document"
            | "body"
            | "p"
            | "r"
            | "t"
            | "delText"
            | "pPr"
            | "rPr"
            | "ins"
            | "del"
            | "moveFrom"
            | "moveTo"
            | "pPrChange"
            | "rPrChange"
            | "sectPrChange"
            | "tblPrChange"
            | "trPrChange"
            | "tcPrChange"
            | "tblGridChange"
            | "numPrChange"
            | "sectPr"
            | "headerReference"
            | "footerReference"
            | "hyperlink"
            | "comments"
            | "comment"
            | "commentRangeStart"
            | "commentRangeEnd"
            | "commentReference"
            | "hdr"
            | "ftr"
            | "numbering"
            | "num"
            | "numId"
            | "abstractNum"
            | "abstractNumId"
    )
}
fn validate_word_names(node: &XmlNode) -> Result<()> {
    // Local names used by the supported document/review structures must never be
    // supplied by an extension vocabulary that merely resembles WordprocessingML.
    if node.namespace.as_ref() != W_NS && is_word_name(&node.name) {
        return Err(Error::new(
            "content_types",
            "Word structure uses the wrong namespace",
        ));
    }
    for child in &node.children {
        validate_word_names(child)?;
    }
    Ok(())
}
type RelationshipTables = BTreeMap<String, BTreeMap<String, (String, String)>>;
fn resolve_consumers(
    part: &str,
    node: &XmlNode,
    tables: &RelationshipTables,
    graph: &mut Vec<String>,
    section_index: &mut usize,
    mut section_owner: Option<usize>,
) -> Result<()> {
    if node.is(W_NS, "sectPr") {
        section_owner = Some(*section_index);
        *section_index += 1;
    }
    let expected = match (node.namespace.as_ref(), node.name.as_str()) {
        (W_NS, "headerReference") => Some("header"),
        (W_NS, "footerReference") => Some("footer"),
        (W_NS, "hyperlink") => Some("hyperlink"),
        (A_NS, "blip") | (V_NS, "imagedata") => Some("image"),
        (W_NS, "altChunk") => Some("aFChunk"),
        _ => None,
    };
    let mut references = 0;
    for attr in ["id", "embed", "link"] {
        if let Some(id) = node.attr_ns(R_NS, attr) {
            references += 1;
            let (kind, target) = tables.get(part).and_then(|t| t.get(id)).ok_or_else(|| {
                Error::new(
                    "relationships",
                    format!("{part}: {} references missing relationship {id}", node.name),
                )
            })?;
            if expected.is_some_and(|suffix| {
                kind.strip_prefix(R_NS).and_then(|rest| rest.strip_prefix('/')) != Some(suffix)
            }) {
                return Err(Error::new(
                    "relationships",
                    format!(
                        "{part}: {} has incompatible relationship type {kind}",
                        node.name
                    ),
                ));
            }
            graph.push(
                serde_json::to_string(&(
                    part,
                    if matches!(expected, Some("header" | "footer")) {
                        section_owner
                    } else {
                        None
                    },
                    node.namespace.as_ref(),
                    &node.name,
                    node.attr_ns(W_NS, "type"),
                    attr,
                    kind,
                    target,
                ))
                .unwrap(),
            );
        }
    }
    if references == 0
        && matches!(
            (node.namespace.as_ref(), node.name.as_str()),
            (W_NS, "headerReference" | "footerReference" | "altChunk") | (A_NS, "blip")
        )
    {
        return Err(Error::new(
            "relationships",
            format!("{part}: {} has no relationship reference", node.name),
        ));
    }
    for child in &node.children {
        resolve_consumers(part, child, tables, graph, section_index, section_owner)?;
    }
    Ok(())
}
fn revision_kind(name: &str) -> bool {
    matches!(
        name,
        "ins"
            | "del"
            | "moveFrom"
            | "moveTo"
            | "pPrChange"
            | "rPrChange"
            | "sectPrChange"
            | "tblPrChange"
            | "trPrChange"
            | "tcPrChange"
            | "tblGridChange"
            | "numPrChange"
            | "cellIns"
            | "cellDel"
            | "cellMerge"
            | "numberingChange"
    )
}
fn validate_revision(node: &XmlNode, text_kind: Option<&str>, parent: &str) -> Result<()> {
    if node.namespace == W_NS
        && revision_kind(&node.name)
        && (node.attr_ns(W_NS, "id").is_none() || node.attr_ns(W_NS, "author").is_none())
    {
        return Err(Error::new(
            "revisions",
            "Revision requires WordprocessingML ID and author attributes",
        ));
    }
    let text_kind = if node.namespace == W_NS {
        match node.name.as_str() {
            "ins" | "moveTo" => Some("t"),
            "del" | "moveFrom" => Some("delText"),
            _ => text_kind,
        }
    } else {
        text_kind
    };
    if node.namespace == W_NS
        && matches!(node.name.as_str(), "t" | "delText")
        && (parent != "r" || text_kind.is_some_and(|kind| node.name != kind))
    {
        return Err(Error::new(
            "revisions",
            "Invalid text/run structure inside a human revision",
        ));
    }
    if node.namespace == W_NS && node.name.ends_with("PrChange") {
        let property = node.name.trim_end_matches("Change");
        if node.children.len() != 1 || !node.children[0].is(W_NS, property) {
            return Err(Error::new(
                "revisions",
                "Invalid revision property structure",
            ));
        }
    }
    for child in &node.children {
        validate_revision(child, text_kind, &node.name)?;
    }
    Ok(())
}
struct ContentTypesIndex<'a> {
    overrides: BTreeMap<String, &'a str>,
    defaults: BTreeMap<String, &'a str>,
}
impl<'a> ContentTypesIndex<'a> {
    fn from_tree(types: &'a XmlNode) -> Self {
        let mut overrides = BTreeMap::new();
        let mut defaults = BTreeMap::new();
        for child in &types.children {
            match child.name.as_str() {
                "Override" => {
                    if let (Some(part), Some(ct)) =
                        (child.attr("PartName"), child.attr("ContentType"))
                    {
                        overrides.entry(part.to_ascii_lowercase()).or_insert(ct);
                    }
                }
                "Default" => {
                    if let (Some(ext), Some(ct)) =
                        (child.attr("Extension"), child.attr("ContentType"))
                    {
                        defaults.entry(ext.to_ascii_lowercase()).or_insert(ct);
                    }
                }
                _ => {}
            }
        }
        Self {
            overrides,
            defaults,
        }
    }
    fn resolve(&self, part: &str) -> Option<&'a str> {
        let target = format!("/{}", part.to_ascii_lowercase());
        if let Some(ct) = self.overrides.get(&target) {
            return Some(ct);
        }
        let ext = part.rsplit('.').next()?.to_ascii_lowercase();
        self.defaults.get(&ext).copied()
    }
}
fn validate_bookmarks(tree: &XmlNode) -> Result<()> {
    fn visit(
        node: &XmlNode,
        open: &mut BTreeSet<String>,
        seen_starts: &mut BTreeSet<String>,
    ) -> Result<()> {
        if node.namespace == W_NS {
            match node.name.as_str() {
                "bookmarkStart" => {
                    let id = node
                        .attr_ns(W_NS, "id")
                        .filter(|s| !s.is_empty())
                        .ok_or_else(|| Error::new("revisions", "Bookmark start requires an ID"))?;
                    if !seen_starts.insert(id.to_string()) {
                        return Err(Error::new("revisions", "Duplicate bookmark start ID"));
                    }
                    open.insert(id.to_string());
                }
                "bookmarkEnd" => {
                    let id = node
                        .attr_ns(W_NS, "id")
                        .filter(|s| !s.is_empty())
                        .ok_or_else(|| Error::new("revisions", "Bookmark end requires an ID"))?;
                    if !open.remove(id) {
                        return Err(Error::new(
                            "revisions",
                            "Bookmark end precedes or does not match a bookmark start",
                        ));
                    }
                }
                _ => {}
            }
        }
        for child in &node.children {
            visit(child, open, seen_starts)?;
        }
        Ok(())
    }
    let mut open = BTreeSet::new();
    let mut seen_starts = BTreeSet::new();
    visit(tree, &mut open, &mut seen_starts)?;
    if !open.is_empty() {
        return Err(Error::new("revisions", "Unclosed bookmark start in story"));
    }
    Ok(())
}
struct RevisionCollector<'a> {
    part: &'a str,
    para_counts: BTreeMap<String, usize>,
    revisions: &'a mut Vec<String>,
}
impl RevisionCollector<'_> {
    /// Returns the number of visible characters contributed by `node` so parent
    /// offsets accumulate in a single O(N) pass without re-walking subtrees.
    fn visit(
        &mut self,
        node: &XmlNode,
        ancestors: &mut String,
        paragraph: &str,
        para_occurrence: usize,
        offset: usize,
    ) -> Result<usize> {
        let owned_para;
        let (offset, paragraph, para_occurrence) = if node.is(W_NS, "p") {
            let vis = node.visible_text();
            let entry = self.para_counts.entry(vis.clone()).or_insert(0);
            let occ = *entry;
            *entry += 1;
            owned_para = vis;
            (0, owned_para.as_str(), occ)
        } else {
            (offset, paragraph, para_occurrence)
        };
        if node.namespace.as_ref() == W_NS && revision_kind(&node.name) {
            validate_revision(node, None, "")?;
            self.revisions.push(
                serde_json::to_string(&(
                    self.part,
                    ancestors.as_str(),
                    paragraph,
                    para_occurrence,
                    offset,
                    node.canonical(true),
                ))
                .unwrap(),
            );
        }
        let prev_len = ancestors.len();
        ancestors.push('/');
        ancestors.push('{');
        ancestors.push_str(node.namespace.as_ref());
        ancestors.push('}');
        ancestors.push_str(&node.name);
        let mut child_offset = offset;
        let mut children_visible_chars = 0;
        for child in &node.children {
            let child_chars =
                self.visit(child, ancestors, paragraph, para_occurrence, child_offset)?;
            child_offset += child_chars;
            children_visible_chars += child_chars;
        }
        ancestors.truncate(prev_len);
        if node.namespace.as_ref() == W_NS {
            match node.name.as_str() {
                "del" | "moveFrom" | "instrText" => return Ok(0),
                "t" => return Ok(node.text.chars().count()),
                "tab" | "br" | "cr" | "noBreakHyphen" => return Ok(1),
                _ => {}
            }
        }
        Ok(children_visible_chars)
    }
}
fn validate_comment_order(document: &XmlNode) -> Result<()> {
    fn visit(
        node: &XmlNode,
        active: &mut BTreeSet<String>,
        ended: &mut BTreeSet<String>,
    ) -> Result<()> {
        if node.namespace == W_NS {
            let id = node.attr_ns(W_NS, "id").unwrap_or("").to_string();
            match node.name.as_str() {
                "commentRangeStart" => {
                    active.insert(id);
                }
                "commentRangeEnd" => {
                    if !active.remove(&id) {
                        return Err(Error::new(
                            "comments",
                            "Comment range ends before it starts",
                        ));
                    }
                    ended.insert(id);
                }
                "commentReference" if !ended.contains(&id) => {
                    return Err(Error::new(
                        "comments",
                        "Comment reference precedes its range",
                    ));
                }
                _ => (),
            }
        }
        for child in &node.children {
            visit(child, active, ended)?;
        }
        Ok(())
    }
    visit(document, &mut BTreeSet::new(), &mut BTreeSet::new())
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
        let mut data = Vec::with_capacity(entry.size() as usize);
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
        let lower_name = name.to_ascii_lowercase();
        if lower_name.contains("vbaproject")
            || lower_name.starts_with("_xmlsignatures/")
            || lower_name.starts_with("word/embeddings/")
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
    let mut part_flags: BTreeMap<String, (bool, bool, bool)> = BTreeMap::new();
    for (name, bytes) in &parts {
        if name.ends_with(".xml") || name.ends_with(".rels") {
            let parsed = parse_xml(bytes)?;
            part_flags.insert(
                name.clone(),
                (
                    parsed.has_revisions,
                    parsed.has_comment_markers,
                    parsed.has_bookmarks,
                ),
            );
            trees.insert(name.clone(), parsed.root);
        }
    }
    let types = &trees["[Content_Types].xml"];
    let content_types = ContentTypesIndex::from_tree(types);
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
    if !types.is(CT_NS, "Types")
        || types
            .children
            .iter()
            .any(|n| n.namespace.as_ref() != CT_NS || !matches!(n.name.as_str(), "Default" | "Override"))
        || content_types.resolve("word/document.xml")
            != Some(
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml",
            )
    {
        return Err(Error::new(
            "content_types",
            "Package is not a macro-free DOCX document",
        ));
    }
    let document = &trees["word/document.xml"];
    if !document.is(W_NS, "document")
        || document
            .children
            .iter()
            .filter(|n| n.is(W_NS, "body"))
            .count()
            != 1
        || document
            .children
            .iter()
            .any(|n| n.namespace.as_ref() != W_NS || !matches!(n.name.as_str(), "background" | "body"))
    {
        return Err(Error::new(
            "content_types",
            "Expected a WordprocessingML document and body",
        ));
    }
    for (name, tree) in &trees {
        let expected = if name == "word/comments.xml" {
            Some("comments")
        } else if let Some(root) = match name.as_str() {
            "word/styles.xml" => Some("styles"),
            "word/settings.xml" => Some("settings"),
            "word/fontTable.xml" => Some("fonts"),
            "word/footnotes.xml" => Some("footnotes"),
            "word/endnotes.xml" => Some("endnotes"),
            _ => None,
        } {
            Some(root)
        } else if name == "word/numbering.xml" {
            Some("numbering")
        } else if name.starts_with("word/header") && name.ends_with(".xml") {
            Some("hdr")
        } else if name.starts_with("word/footer") && name.ends_with(".xml") {
            Some("ftr")
        } else {
            None
        };
        if expected.is_some_and(|root| !tree.is(W_NS, root)) {
            return Err(Error::new(
                "content_types",
                format!("Wrong WordprocessingML root: {name}"),
            ));
        }
        if name.starts_with("word/") && !name.ends_with(".rels") {
            validate_word_names(tree)?;
        }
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
    let mut rel_tables = BTreeMap::new();
    for (name, tree) in &trees {
        if name.ends_with(".rels") {
            if !tree.is(OPC_NS, "Relationships")
                || tree.children.iter().any(|n| !n.is(OPC_NS, "Relationship"))
            {
                return Err(Error::new("relationships", "Invalid OPC relationship root"));
            }
            let base = name
                .rsplit_once("/_rels/")
                .map(|(base, _)| base)
                .unwrap_or("");
            let owner = if name == "_rels/.rels" {
                String::new()
            } else {
                let (dir, file) = name
                    .rsplit_once("/_rels/")
                    .ok_or_else(|| Error::new("relationships", "Invalid relationship part path"))?;
                format!("{dir}/{}", file.trim_end_matches(".rels"))
            };
            let mut table = BTreeMap::new();
            let mut ids = BTreeSet::new();
            for rel in tree.nodes("Relationship") {
                let id = rel
                    .attr("Id")
                    .ok_or_else(|| Error::new("relationships", "Relationship has no ID"))?;
                if !ids.insert(id) {
                    return Err(Error::new("relationships", "Duplicate relationship ID"));
                }
                let rel_type = rel
                    .attr_ns("", "Type")
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| Error::new("relationships", "Relationship has no type"))?;
                if rel.attr("TargetMode") == Some("External") {
                    table.insert(
                        id.to_string(),
                        (
                            rel_type.to_string(),
                            format!("external:{}", rel.attr("Target").unwrap_or("")),
                        ),
                    );
                    relationships.push(
                        serde_json::to_string(&(
                            name,
                            rel_type,
                            "external",
                            rel.attr("Target").unwrap_or(""),
                        ))
                        .unwrap(),
                    );
                    continue;
                }
                let target = relationship_target(base, rel.attr("Target").unwrap_or(""))?;
                if !parts.contains_key(&target) {
                    return Err(Error::new(
                        "relationships",
                        format!("{name} points to missing part {target}"),
                    ));
                }
                if let Some((root, content)) = rel_type
                    .strip_prefix(R_NS)
                    .and_then(|rest| rest.strip_prefix('/'))
                    .and_then(|role| match role {
                        "header" => Some(("hdr", "header")),
                        "footer" => Some(("ftr", "footer")),
                        "comments" => Some(("comments", "comments")),
                        "styles" => Some(("styles", "styles")),
                        "numbering" => Some(("numbering", "numbering")),
                        "settings" => Some(("settings", "settings")),
                        "fontTable" => Some(("fonts", "fontTable")),
                        "footnotes" => Some(("footnotes", "footnotes")),
                        "endnotes" => Some(("endnotes", "endnotes")),
                        _ => None,
                    })
                {
                    let expected_type = format!(
                        "application/vnd.openxmlformats-officedocument.wordprocessingml.{content}+xml"
                    );
                    if !trees.get(&target).is_some_and(|n| n.is(W_NS, root))
                        || content_types.resolve(&target) != Some(expected_type.as_str())
                    {
                        return Err(Error::new(
                            "relationships",
                            format!(
                                "{name}: target {target} does not match relationship role {content}"
                            ),
                        ));
                    }
                }
                table.insert(id.to_string(), (rel_type.to_string(), target.clone()));
                relationships.push(serde_json::to_string(&(name, rel_type, &target)).unwrap());
            }
            rel_tables.insert(owner, table);
        }
    }
    for (part, tree) in &trees {
        if !part.ends_with(".rels") {
            resolve_consumers(part, tree, &rel_tables, &mut relationships, &mut 0, None)?;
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
    let mut ancestors = String::with_capacity(256);
    for (part, tree) in &trees {
        if part.starts_with("word/") && !part.ends_with(".rels") {
            let (has_revisions, _, has_bookmarks) =
                part_flags.get(part).copied().unwrap_or((true, true, true));
            if has_bookmarks {
                validate_bookmarks(tree)?;
            }
            if has_revisions {
                ancestors.clear();
                let mut collector = RevisionCollector {
                    part,
                    para_counts: BTreeMap::new(),
                    revisions: &mut revisions,
                };
                collector.visit(tree, &mut ancestors, "", 0, 0)?;
            }
        }
    }
    let mut comments = vec![];
    let mut comment_ids = BTreeSet::new();
    if let Some(tree) = trees.get("word/comments.xml") {
        for n in &tree.children {
            if !n.is(W_NS, "comment") {
                return Err(Error::new("comments", "Invalid comment structure"));
            }
            let id = n
                .attr_ns(W_NS, "id")
                .filter(|s| s.parse::<u32>().is_ok())
                .ok_or_else(|| Error::new("comments", "Comment requires a numeric ID"))?;
            if !comment_ids.insert(id.to_string()) {
                return Err(Error::new("comments", "Duplicate comment ID"));
            }
            comments.push(n.semantic());
        }
    }
    let mut comment_anchors = BTreeMap::new();
    let doc_has_comment_markers = part_flags
        .get("word/document.xml")
        .is_none_or(|&(_, has_markers, _)| has_markers);
    let mut anchor_ids: BTreeMap<String, [usize; 3]> = BTreeMap::new();
    if doc_has_comment_markers {
        // Match anchor paragraphs by occurrence among identical-prefix paragraphs (invariant to
        // unrelated insertions above) and include visible leaves (tabs/breaks) in range offsets & spans.
        let mut markers: BTreeMap<String, Vec<(usize, usize, usize, String)>> = BTreeMap::new();
        let mut full_text = String::new();
        let mut full_chars = 0usize;
        let paragraphs = document.nodes("p");
        let para_texts: Vec<String> = paragraphs.iter().map(|p| p.visible_text()).collect();
        fn collect_anchors(
            node: &XmlNode,
            paragraph: usize,
            local: &mut usize,
            text: &mut String,
            full_chars: &mut usize,
            markers: &mut BTreeMap<String, Vec<(usize, usize, usize, String)>>,
            ids: &mut BTreeMap<String, [usize; 3]>,
        ) -> Result<()> {
            if let Some(index) = ["commentRangeStart", "commentRangeEnd", "commentReference"]
                .iter()
                .position(|kind| node.is(W_NS, kind))
            {
                let id = node
                    .attr_ns(W_NS, "id")
                    .ok_or_else(|| Error::new("comments", "Comment anchor has no ID"))?;
                ids.entry(id.to_string()).or_default()[index] += 1;
                markers.entry(id.to_string()).or_default().push((
                    paragraph,
                    *local,
                    *full_chars,
                    node.semantic(),
                ));
            }
            if node.namespace.as_ref() == W_NS {
                match node.name.as_str() {
                    "del" | "moveFrom" | "instrText" => return Ok(()),
                    "t" => {
                        let count = node.text.chars().count();
                        *local += count;
                        *full_chars += count;
                        text.push_str(&node.text);
                        return Ok(());
                    }
                    "tab" => {
                        *local += 1;
                        *full_chars += 1;
                        text.push('\t');
                        return Ok(());
                    }
                    "br" | "cr" => {
                        *local += 1;
                        *full_chars += 1;
                        text.push('\n');
                        return Ok(());
                    }
                    "noBreakHyphen" => {
                        *local += 1;
                        *full_chars += 1;
                        text.push('-');
                        return Ok(());
                    }
                    _ => {}
                }
            }
            for child in &node.children {
                collect_anchors(child, paragraph, local, text, full_chars, markers, ids)?;
            }
            Ok(())
        }
        for (index, p) in paragraphs.iter().enumerate() {
            collect_anchors(
                p,
                index,
                &mut 0,
                &mut full_text,
                &mut full_chars,
                &mut markers,
                &mut anchor_ids,
            )?;
        }
        for (id, records) in &markers {
            if records.len() == 3 {
                let start_para = records[0].0;
                let end_para = records[1].0;
                let span: String = full_text
                    .chars()
                    .skip(records[0].2)
                    .take(records[1].2.saturating_sub(records[0].2))
                    .collect();
                let start_prefix: String = if start_para == end_para {
                    para_texts[start_para].chars().take(records[1].1).collect()
                } else {
                    para_texts[start_para].clone()
                };
                let start_occ = para_texts[..start_para]
                    .iter()
                    .filter(|prior| {
                        if start_prefix.is_empty() {
                            *prior == &para_texts[start_para]
                        } else {
                            prior.starts_with(&start_prefix)
                        }
                    })
                    .count();
                let positions: Vec<_> = records
                    .iter()
                    .map(|(p, offset, _, semantic)| {
                        (p.saturating_sub(start_para), offset, semantic)
                    })
                    .collect();
                comment_anchors.insert(
                    serde_json::to_string(&(id, start_occ, positions, span)).unwrap(),
                    1,
                );
            }
        }
    }
    if (trees.contains_key("word/comments.xml") || !anchor_ids.is_empty())
        && !rel_tables.get("word/document.xml").is_some_and(|table| {
            table.values().any(|(kind, target)| {
                kind.strip_prefix(R_NS).and_then(|rest| rest.strip_prefix('/'))
                    == Some("comments")
                    && target == "word/comments.xml"
            })
        })
    {
        return Err(Error::new(
            "comments",
            "Comments require a document relationship to the comments part",
        ));
    }
    if anchor_ids.keys().collect::<BTreeSet<_>>() != comment_ids.iter().collect::<BTreeSet<_>>()
        || anchor_ids.values().any(|counts| *counts != [1, 1, 1])
    {
        return Err(Error::new(
            "comments",
            "Comments require one matching range start, end and reference",
        ));
    }
    if doc_has_comment_markers {
        validate_comment_order(document)?;
    }
    let mut numbering_definitions = vec![];
    if let Some(numbering) = trees.get("word/numbering.xml") {
        let used: BTreeSet<_> = document
            .nodes("numId")
            .iter()
            .filter_map(|n| n.attr("val"))
            .collect();
        if !used.is_empty() {
            let mut abstract_nums = BTreeMap::new();
            for def in numbering.nodes("abstractNum") {
                if let Some(id) = def.attr("abstractNumId") {
                    abstract_nums.entry(id).or_insert(def);
                }
            }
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
                    if let Some(definition) = abstract_nums.get(abstract_id) {
                        numbering_definitions.push(definition.semantic());
                    }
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
        semantic_version: 3,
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
        let mut cursor = 0;
        for revision in &source.revisions {
            match manifest.revisions[cursor..]
                .iter()
                .position(|r| r == revision)
            {
                Some(delta) => cursor += delta + 1,
                None => {
                    return Err(Error::new(
                        "fidelity",
                        "An existing human revision changed, reordered, or disappeared",
                    ));
                }
            }
        }
        if source
            .comments
            .iter()
            .any(|c| !manifest.comments.contains(c))
            || source
                .comment_anchors
                .iter()
                .any(|(anchor, count)| manifest.comment_anchors.get(anchor) != Some(count))
            || source.headers_footers != manifest.headers_footers
        {
            return Err(Error::new(
                "fidelity",
                "Existing comments, anchors, headers or footers changed",
            ));
        }
        if source.relationships.iter().any(|r| {
            manifest
                .relationships
                .iter()
                .filter(|candidate| *candidate == r)
                .count()
                < source
                    .relationships
                    .iter()
                    .filter(|original| *original == r)
                    .count()
        }) || source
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
