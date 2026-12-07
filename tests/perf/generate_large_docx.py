"""Generate a large synthetic 100+ page DOCX for performance benchmarking.

Writes to the given path (default: /mnt/SSD_NVME_4TB/Development/Build/tmp/docpilot-perf/large-100p.docx)
so multi-MB generated files stay out of the repository.
"""

import sys
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
from xml.sax.saxutils import escape

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
R = "http://schemas.openxmlformats.org/package/2006/relationships"
O = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/"


def para(text: str, style: str | None = None) -> str:
    ppr = f'<w:pPr><w:pStyle w:val="{style}"/></w:pPr>' if style else ""
    return f'<w:p>{ppr}<w:r><w:t xml:space="preserve">{escape(text)}</w:t></w:r></w:p>'


def list_item(text: str, level: int = 0) -> str:
    return (
        f'<w:p><w:pPr><w:numPr><w:ilvl w:val="{level}"/><w:numId w:val="1"/></w:numPr></w:pPr>'
        f'<w:r><w:t xml:space="preserve">{escape(text)}</w:t></w:r></w:p>'
    )


def table_block(section: int) -> str:
    headers = ["Parameter", "Specification", "Verification Method", "Owner"]
    rows = [
        headers,
        [f"Limit {section}.1", "10.0 +/- 0.2 mL", "Calibrated pipette log", "Analytical QA"],
        [f"Limit {section}.2", "20.0 +/- 1.0 C", "Continuous probe record", "Lab Operations"],
        [f"Limit {section}.3", "RSD <= 1.5%", "Duplicate injection check", "Quality Lead"],
    ]
    grid = "".join('<w:gridCol w:w="2250"/>' for _ in range(4))
    tr_xml = []
    for row in rows:
        tcs = "".join(f"<w:tc>{para(cell)}</w:tc>" for cell in row)
        tr_xml.append(f"<w:tr>{tcs}</w:tr>")
    return f"<w:tbl><w:tblPr/><w:tblGrid>{grid}</w:tblGrid>{''.join(tr_xml)}</w:tbl>"


def generate_large_docx(output_path: Path, sections: int = 110) -> None:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    body_parts: list[str] = []
    comments: list[tuple[int, str]] = []
    footnotes: list[tuple[int, str]] = []

    # Opening clean ordinary paragraphs so selection/edit benchmarks have predictable targets on page 1.
    body_parts.append(para("Quality Manual and Standard Operating Procedures", "Heading1"))
    body_parts.append(
        para(
            "Check the value before releasing any analytical batch report to external stakeholders. "
            "Every reviewer verifies calibration traceability, sample custody records, and deviation closures."
        )
    )
    body_parts.append(
        para(
            "Secondary verification ensures that environmental logs, reagent lot numbers, and instrument "
            "suitability criteria match the approved protocol for the current revision cycle."
        )
    )

    comment_id = 0
    footnote_id = 1

    for s in range(1, sections + 1):
        # Force a page break between sections so the document renders at 100+ pages reliably.
        if s > 1:
            body_parts.append('<w:p><w:r><w:br w:type="page"/></w:r></w:p>')
        body_parts.append(para(f"Section {s}: Operational Control Procedure {s:03d}", "Heading1"))

        for p_idx in range(1, 6):
            text = (
                f"Procedure {s:03d}.{p_idx}: Operators must document all preparation steps, reagent lot "
                f"identifiers, balance verification readings, and environmental temperature observations "
                f"in the controlled laboratory notebook prior to initiating run sequence {s * 10 + p_idx}. "
                f"Any excursion outside the established acceptance band requires an immediate supervisor "
                f"notification, root-cause investigation, and documented corrective disposition before "
                f"further processing continues."
            )
            if p_idx == 2 and s <= 15:
                cid = comment_id
                comment_id += 1
                comments.append((cid, f"Reviewer note for section {s}: confirm calibration interval."))
                body_parts.append(
                    f'<w:p><w:commentRangeStart w:id="{cid}"/>'
                    f'<w:r><w:t xml:space="preserve">{escape(text)}</w:t></w:r>'
                    f'<w:commentRangeEnd w:id="{cid}"/>'
                    f'<w:r><w:commentReference w:id="{cid}"/></w:r></w:p>'
                )
            elif p_idx == 3 and s <= 10:
                fid = footnote_id
                footnote_id += 1
                footnotes.append(
                    (fid, f"Footnote {fid}: Reference analytical tolerance standard ISO-17025 section {s}.")
                )
                body_parts.append(
                    f'<w:p><w:r><w:t xml:space="preserve">{escape(text)}</w:t>'
                    f'<w:footnoteReference w:id="{fid}"/></w:r></w:p>'
                )
            else:
                body_parts.append(para(text))

        body_parts.append(list_item(f"Verify instrument readiness for workflow {s:03d}.", 0))
        body_parts.append(list_item(f"Record primary and duplicate measurements in batch sheet {s:03d}.", 0))
        body_parts.append(list_item(f"Archive signed audit trail under revision folder {s:03d}.", 1))

        if s % 5 == 0:
            body_parts.append(table_block(s))

    styles_xml = (
        f'<w:styles xmlns:w="{W}">'
        '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>'
        '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/>'
        '<w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>'
        "</w:styles>"
    )
    numbering_xml = (
        f'<w:numbering xmlns:w="{W}"><w:abstractNum w:abstractNumId="0">'
        '<w:multiLevelType w:val="multilevel"/>'
        + "".join(
            f'<w:lvl w:ilvl="{i}"><w:start w:val="1"/><w:numFmt w:val="decimal"/>'
            f'<w:lvlText w:val="%{i + 1}."/></w:lvl>'
            for i in range(2)
        )
        + '</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>'
    )
    comments_xml = (
        f'<w:comments xmlns:w="{W}">'
        + "".join(
            f'<w:comment w:id="{cid}" w:author="Human Reviewer" w:date="2026-01-01T00:00:00Z">'
            f"{para(ctext)}</w:comment>"
            for cid, ctext in comments
        )
        + "</w:comments>"
    )
    footnotes_xml = (
        f'<w:footnotes xmlns:w="{W}">'
        + "".join(
            f'<w:footnote w:id="{fid}">{para(ftext)}</w:footnote>'
            for fid, ftext in footnotes
        )
        + "</w:footnotes>"
    )
    header_xml = f'<w:hdr xmlns:w="{W}">{para("DocPilot Performance Benchmark Manual — Controlled Copy")}</w:hdr>'
    footer_xml = f'<w:ftr xmlns:w="{W}">{para("Confidential Synthetic Fixture — Revision 1.0")}</w:ftr>'

    sect = (
        '<w:headerReference w:type="default" r:id="rheader"/>'
        '<w:footerReference w:type="default" r:id="rfooter"/>'
        '<w:pgSz w:w="11906" w:h="16838"/>'
        '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>'
    )
    document_xml = (
        f'<w:document xmlns:w="{W}" xmlns:r="{O[:-1]}">'
        f"<w:body>{''.join(body_parts)}<w:sectPr>{sect}</w:sectPr></w:body></w:document>"
    )

    rels = [
        ("rStyles", "styles", "styles.xml"),
        ("rNum", "numbering", "numbering.xml"),
        ("rComments", "comments", "comments.xml"),
        ("rheader", "header", "header1.xml"),
        ("rfooter", "footer", "footer1.xml"),
        ("rfootnote", "footnotes", "footnotes.xml"),
    ]
    parts = {
        "word/styles.xml": styles_xml,
        "word/numbering.xml": numbering_xml,
        "word/comments.xml": comments_xml,
        "word/header1.xml": header_xml,
        "word/footer1.xml": footer_xml,
        "word/footnotes.xml": footnotes_xml,
        "word/document.xml": document_xml,
        "word/_rels/document.xml.rels": (
            f'<Relationships xmlns="{R}">'
            + "".join(
                f'<Relationship Id="{rid}" Type="{O}{kind}" Target="{target}"/>'
                for rid, kind, target in rels
            )
            + "</Relationships>"
        ),
        "_rels/.rels": (
            f'<Relationships xmlns="{R}">'
            f'<Relationship Id="rDoc" Type="{O}officeDocument" Target="word/document.xml"/>'
            "</Relationships>"
        ),
    }
    ct = {
        "document": "document.main",
        "styles": "styles",
        "numbering": "numbering",
        "comments": "comments",
        "header1": "header",
        "footer1": "footer",
        "footnotes": "footnotes",
    }
    parts["[Content_Types].xml"] = (
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        + "".join(
            f'<Override PartName="/{path}" '
            f'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.{ct[Path(path).stem]}+xml"/>'
            for path in parts
            if path.startswith("word/") and path.endswith(".xml")
        )
        + "</Types>"
    )

    with ZipFile(output_path, "w") as z:
        for path, data in sorted(parts.items()):
            info = ZipInfo(path, (2026, 1, 1, 0, 0, 0))
            info.compress_type = ZIP_DEFLATED
            z.writestr(info, data.encode("utf-8"))


if __name__ == "__main__":
    out = (
        Path(sys.argv[1])
        if len(sys.argv) > 1
        else Path("/mnt/SSD_NVME_4TB/Development/Build/tmp/docpilot-perf/large-100p.docx")
    )
    sections = int(sys.argv[2]) if len(sys.argv) > 2 else 110
    generate_large_docx(out, sections=sections)
    print(f"Generated {out} ({out.stat().st_size} bytes, {sections} sections)")
