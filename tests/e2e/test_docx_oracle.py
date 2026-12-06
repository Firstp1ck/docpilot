"""Independent section-owner and relationship-role counterexamples."""
import importlib.util
import sys
sys.dont_write_bytecode = True
from io import BytesIO
import unittest
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("oracle", Path(__file__).with_name("docx-oracle.py"))
oracle = importlib.util.module_from_spec(spec)
spec.loader.exec_module(oracle)

class RelationshipOracleTests(unittest.TestCase):
    def test_section_owners_role_and_coordinated_renumbering(self):
        with ZipFile(ROOT / "tests/fixtures/docx/header-footer.docx") as package:
            parts = {name: package.read(name) for name in package.namelist()}
        doc = parts["word/document.xml"].decode().replace('<w:type w:val="nextPage"/>', '<w:headerReference w:type="default" r:id="secondHeader"/><w:type w:val="nextPage"/>')
        rels = parts["word/_rels/document.xml.rels"].decode().replace("</Relationships>", '<Relationship Id="secondHeader" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header2.xml"/></Relationships>')
        parts["word/document.xml"] = doc.encode()
        parts["word/_rels/document.xml.rels"] = rels.encode()
        parts["word/header2.xml"] = parts["word/header1.xml"].replace(b"Protected header", b"Distinct second header")
        parts["[Content_Types].xml"] = parts["[Content_Types].xml"].replace(b"</Types>", b'<Override PartName="/word/header2.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/></Types>')
        def check(candidate):
            buffer = BytesIO()
            with ZipFile(buffer, "w") as package:
                for name, data in candidate.items():
                    package.writestr(name, data)
            buffer.seek(0)
            return oracle.inspect(buffer)
        baseline = check(parts)
        self.assertEqual(baseline["sectionHeaders"], [[0, "default", "word/header2.xml"], [1, "default", "word/header1.xml"]])
        swapped = dict(parts)
        swapped["word/document.xml"] = doc.replace("secondHeader", "temporary").replace("rheader", "secondHeader").replace("temporary", "rheader").encode()
        changed = check(swapped)
        self.assertEqual(changed["sectionHeaders"], [[0, "default", "word/header1.xml"], [1, "default", "word/header2.xml"]])
        self.assertNotEqual(baseline["resolvedRelationships"], changed["resolvedRelationships"])
        renumbered = dict(parts)
        for name in ("word/document.xml", "word/_rels/document.xml.rels"):
            renumbered[name] = parts[name].replace(b"rheader", b"renumbered")
        self.assertEqual(baseline["resolvedRelationships"], check(renumbered)["resolvedRelationships"])
        invalid = dict(parts)
        invalid["word/_rels/document.xml.rels"] = rels.replace('Target="header1.xml"', 'Target="footer1.xml"').encode()
        with self.assertRaisesRegex(AssertionError, "Wrong target root for header"):
            check(invalid)
        default_ct = dict(parts)
        default_ct["[Content_Types].xml"] = parts["[Content_Types].xml"].replace(
            b'<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>',
            b"",
        ).replace(
            b'<Default Extension="xml" ContentType="application/xml"/>',
            b'<Default Extension="xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>',
        )
        self.assertEqual(check(default_ct)["sectionHeaders"], baseline["sectionHeaders"])

if __name__ == "__main__":
    unittest.main()
