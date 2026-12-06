"""Independent package and fixture-semantic oracle; never rewrites engine output."""
import json
import posixpath
import sys
from pathlib import Path
from zipfile import ZipFile
from xml.etree import ElementTree as ET

W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
R = '{http://schemas.openxmlformats.org/package/2006/relationships}'

def inspect(path):
    with ZipFile(path) as z:
        names = z.namelist()
        assert len(names) == len(set(names)), 'Duplicate ZIP entries'
        assert not z.testzip(), 'ZIP CRC mismatch'
        for name in names:
            assert not name.startswith('/') and '..' not in name.split('/'), 'Escaping ZIP entry'
        parts = {name: z.read(name) for name in names if not name.endswith('/')}
    assert '[Content_Types].xml' in parts and 'word/document.xml' in parts and '_rels/.rels' in parts
    xml = {}
    for name, data in parts.items():
        if name.endswith(('.xml', '.rels')):
            assert b'<!DOCTYPE' not in data and b'<!ENTITY' not in data
            xml[name] = ET.fromstring(data)
    missing = []
    for name, root in xml.items():
        if name.endswith('.rels'):
            base = posixpath.dirname(posixpath.dirname(name))
            for rel in root.findall(R + 'Relationship'):
                if rel.get('TargetMode') == 'External':
                    continue
                target = rel.get('Target', '').split('#')[0]
                resolved = posixpath.normpath(posixpath.join(base, target)) if not target.startswith('/') else target[1:]
                if resolved not in parts:
                    missing.append({'relationshipPart': name, 'target': resolved})
    doc = xml['word/document.xml']
    def final_text(node):
        if node.tag in (W+'del', W+'moveFrom'):
            return ''
        if node.tag == W+'t':
            return node.text or ''
        if node.tag == W+'tab':
            return '\t'
        return ''.join(final_text(child) for child in node)
    def revisions(kind, text):
        return [{'author': n.get(W+'author'), 'date': n.get(W+'date'), 'text': ''.join(n.itertext())} for n in doc.iter(W+kind)]
    return {
        'parts': sorted(parts), 'missingRelationships': missing,
        'paragraphs': [''.join(n.itertext()) for n in doc.iter(W+'p')],
        'finalParagraphs': [final_text(n) for n in doc.iter(W+'p')],
        'insertions': revisions('ins', 't'), 'deletions': revisions('del', 'delText'),
        'commentStarts': [n.get(W+'id') for n in doc.iter(W+'commentRangeStart')],
        'commentEnds': [n.get(W+'id') for n in doc.iter(W+'commentRangeEnd')],
        'commentReferences': [n.get(W+'id') for n in doc.iter(W+'commentReference')],
        'comments': [{'author': n.get(W+'author'), 'text': ''.join(n.itertext())} for n in xml.get('word/comments.xml', ET.Element('empty')).iter(W+'comment')],
        'merges': [n.get(W+'val') for n in doc.iter(W+'gridSpan')],
        'numbering': [ET.tostring(n, encoding='unicode') for n in doc.iter(W+'numPr')],
        'sections': len(list(doc.iter(W+'sectPr'))),
        'headersFooters': {name: ''.join(root.itertext()) for name, root in xml.items() if name.startswith(('word/header', 'word/footer'))},
    }

if __name__ == '__main__':
    print(json.dumps(inspect(Path(sys.argv[1])), indent=2))
