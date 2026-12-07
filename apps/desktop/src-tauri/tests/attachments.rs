use docpilot_lib::{
    attachments::{
        Attachments, Extracted, Kind, MAX_FILE_CHARS, MAX_FILES, MAX_TOTAL_CHARS, extract_bytes,
        extract_path,
    },
    state::{AppState, lock},
};
use std::{
    fs,
    io::{Cursor, Write},
    path::Path,
};

fn root() -> std::path::PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn zip(parts: &[(&str, &[u8])]) -> Vec<u8> {
    let mut w = zip::ZipWriter::new(Cursor::new(vec![]));
    for (name, bytes) in parts {
        w.start_file(
            *name,
            zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated),
        )
        .unwrap();
        w.write_all(bytes).unwrap();
    }
    w.finish().unwrap().into_inner()
}

fn docx(body: &str) -> Vec<u8> {
    let xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>{body}</w:body></w:document>"#
    );
    zip(&[("word/document.xml", xml.as_bytes())])
}

fn paragraph(text: &str) -> String {
    format!("<w:p><w:r><w:t>{text}</w:t></w:r></w:p>")
}

/// A PDF with one Helvetica text line per page; an empty string makes a page without text,
/// like a scanned page.
fn pdf(pages: &[&str]) -> Vec<u8> {
    let mut objects = vec![
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        format!(
            "<< /Type /Pages /Kids [{}] /Count {} >>",
            (0..pages.len())
                .map(|i| format!("{} 0 R", 4 + i * 2))
                .collect::<Vec<_>>()
                .join(" "),
            pages.len()
        ),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>".into(),
    ];
    for (i, text) in pages.iter().enumerate() {
        objects.push(format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents {} 0 R >>",
            5 + i * 2
        ));
        let stream = if text.is_empty() {
            String::new()
        } else {
            format!("BT /F1 18 Tf 72 700 Td ({text}) Tj ET")
        };
        objects.push(format!(
            "<< /Length {} >>\nstream\n{stream}\nendstream",
            stream.len()
        ));
    }
    let mut out = b"%PDF-1.4\n".to_vec();
    let mut offsets = vec![];
    for (i, body) in objects.iter().enumerate() {
        offsets.push(out.len());
        out.extend(format!("{} 0 obj\n{body}\nendobj\n", i + 1).as_bytes());
    }
    let xref = out.len();
    out.extend(format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).as_bytes());
    for offset in offsets {
        out.extend(format!("{offset:010} 00000 n \n").as_bytes());
    }
    out.extend(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
            objects.len() + 1
        )
        .as_bytes(),
    );
    out
}

fn extracted(text: &str, hash: &str) -> Extracted {
    Extracted {
        name: format!("{hash}.docx"),
        kind: Kind::Docx,
        pages: None,
        text: text.into(),
        sha256: hash.into(),
    }
}

#[test]
fn docx_text_keeps_body_order_headings_lists_and_tables() {
    let body = [
        r#"<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>Report</w:t></w:r></w:p>"#.to_string(),
        r#"<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Scope</w:t></w:r></w:p>"#.into(),
        r#"<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>First item</w:t></w:r></w:p>"#.into(),
        r#"<w:p><w:r><w:t>Plain </w:t></w:r><w:del><w:r><w:delText>removed </w:delText></w:r></w:del><w:r><w:t>text.</w:t></w:r></w:p>"#.into(),
        "<w:p/>".into(),
        format!(
            "<w:tbl><w:tr><w:tc>{}</w:tc><w:tc>{}</w:tc></w:tr><w:tr><w:tc>{}</w:tc><w:tc>{}{}</w:tc></w:tr></w:tbl>",
            paragraph("Name"),
            paragraph("A|B"),
            paragraph("x"),
            paragraph("y1"),
            paragraph("y2"),
        ),
        paragraph("After the table"),
    ]
    .concat();
    let file = extract_bytes("report.docx".into(), Kind::Docx, &docx(&body)).unwrap();
    assert_eq!(
        file.text,
        "# Report\n## Scope\n- First item\nPlain text.\n\n| Name | A\\|B |\n| x | y1 y2 |\n\nAfter the table"
    );
    assert_eq!(file.pages, None);
}

#[test]
fn read_only_docx_may_contain_parts_the_editor_rejects() {
    let xml = format!(
        r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>{}</w:body></w:document>"#,
        paragraph("Embedded")
    );
    let bytes = zip(&[
        ("word/document.xml", xml.as_bytes()),
        ("word/vbaProject.bin", b"macro"),
        ("word/embeddings/oleObject1.bin", b"ole"),
    ]);
    assert_eq!(
        extract_bytes("x.docx".into(), Kind::Docx, &bytes)
            .unwrap()
            .text,
        "Embedded"
    );
}

#[test]
fn unusable_docx_files_are_rejected_with_a_reason() {
    let encrypted = fs::read(root().join("tests/fixtures/docx/encrypted.docx")).unwrap();
    assert_eq!(
        extract_bytes("e.docx".into(), Kind::Docx, &encrypted)
            .unwrap_err()
            .code,
        "encrypted"
    );
    assert_eq!(
        extract_bytes("z.docx".into(), Kind::Docx, &zip(&[("other.xml", b"<a/>")]))
            .unwrap_err()
            .code,
        "corrupt_docx"
    );
    assert_eq!(
        extract_bytes("blank.docx".into(), Kind::Docx, &docx("<w:p/>"))
            .unwrap_err()
            .code,
        "empty_attachment"
    );
    let long = paragraph(&"a".repeat(MAX_FILE_CHARS + 1));
    let error = extract_bytes("long.docx".into(), Kind::Docx, &docx(&long)).unwrap_err();
    assert_eq!(error.code, "attachment_limit");
}

#[test]
fn pdf_text_is_extracted_per_page() {
    let file = extract_bytes(
        "brief.pdf".into(),
        Kind::Pdf,
        &pdf(&["Hello attachment", "Second page"]),
    )
    .unwrap();
    assert_eq!(file.pages, Some(2));
    let first = file.text.find("--- Page 1 ---").unwrap();
    let hello = file.text.find("Hello attachment").unwrap();
    let second = file.text.find("--- Page 2 ---").unwrap();
    let last = file.text.find("Second page").unwrap();
    assert!(
        first < hello && hello < second && second < last,
        "{}",
        file.text
    );
}

#[test]
fn textless_damaged_and_fake_pdfs_are_rejected_without_panicking() {
    assert_eq!(
        extract_bytes("scan.pdf".into(), Kind::Pdf, &pdf(&["", ""]))
            .unwrap_err()
            .code,
        "empty_attachment"
    );
    for bytes in [
        b"not a pdf at all".to_vec(),
        b"%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 9 0 R >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF"
            .to_vec(),
        pdf(&["Truncated"])[..60].to_vec(),
    ] {
        assert_eq!(
            extract_bytes("bad.pdf".into(), Kind::Pdf, &bytes)
                .unwrap_err()
                .code,
            "unreadable_pdf"
        );
    }
}

#[test]
fn only_docx_and_pdf_files_can_be_attached() {
    let temp = tempfile::tempdir().unwrap();
    let notes = temp.path().join("notes.txt");
    fs::write(&notes, "text").unwrap();
    assert_eq!(
        extract_path(&notes).unwrap_err().code,
        "unsupported_attachment"
    );
    let folder = temp.path().join("folder.pdf");
    fs::create_dir(&folder).unwrap();
    assert_eq!(
        extract_path(&folder).unwrap_err().code,
        "unsupported_attachment"
    );
    let upper = temp.path().join("REPORT.PDF");
    fs::write(&upper, pdf(&["Upper case extension"])).unwrap();
    assert_eq!(extract_path(&upper).unwrap().name, "REPORT.PDF");
}

#[test]
fn per_document_limits_and_duplicates() {
    let mut store = Attachments::default();
    store.add("doc", extracted("same", "h0")).unwrap();
    assert_eq!(
        store.add("doc", extracted("same", "h0")).unwrap_err().code,
        "duplicate_attachment"
    );
    // The same file may be attached to another document.
    store.add("other", extracted("same", "h0")).unwrap();
    for i in 1..MAX_FILES {
        store.add("doc", extracted("x", &format!("h{i}"))).unwrap();
    }
    assert_eq!(
        store
            .add("doc", extracted("x", "overflow"))
            .unwrap_err()
            .code,
        "attachment_limit"
    );

    let big = "b".repeat(MAX_TOTAL_CHARS / 2);
    store.add("big", extracted(&big, "b1")).unwrap();
    store.add("big", extracted(&big, "b2")).unwrap();
    assert_eq!(
        store.add("big", extracted("c", "b3")).unwrap_err().code,
        "attachment_limit"
    );
    let first = store.list("big")[0].id.clone();
    store.remove("big", &first).unwrap();
    store.add("big", extracted("c", "b3")).unwrap();
    assert_eq!(store.remove("big", &first).unwrap_err().code, "attachment");

    let context = store.context("big").unwrap();
    assert_eq!(context.as_array().unwrap().len(), 2);
    assert_eq!(context[1]["text"], "c");
    assert!(store.context("missing").is_none());
}

#[tokio::test]
async fn attaching_rejects_bad_files_individually_and_requires_an_open_document() {
    let temp = tempfile::tempdir().unwrap();
    let state = AppState::new(temp.path().join("data")).unwrap();
    let document = temp.path().join("open.docx");
    fs::write(
        &document,
        fs::read(root().join("tests/fixtures/docx/memo.docx")).unwrap(),
    )
    .unwrap();
    let session = lock(&state.documents)
        .unwrap()
        .open(&document)
        .unwrap()
        .session;

    let good = temp.path().join("brief.pdf");
    fs::write(&good, pdf(&["Brief"])).unwrap();
    let scan = temp.path().join("scan.pdf");
    fs::write(&scan, pdf(&[""])).unwrap();
    let missing = temp.path().join("missing.docx");
    let result = state
        .attach_files(&session.id, vec![good.clone(), scan, missing, good])
        .await
        .unwrap();
    assert_eq!(result.added, 1);
    assert_eq!(result.files.len(), 1);
    assert_eq!(result.files[0].name, "brief.pdf");
    assert_eq!(result.files[0].pages, Some(1));
    let codes: Vec<_> = result.rejected.iter().map(|r| r.code.as_str()).collect();
    assert_eq!(codes, ["empty_attachment", "io", "duplicate_attachment"]);

    assert!(state.attach_files("no-such-session", vec![]).await.is_err());
}
