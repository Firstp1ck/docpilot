"""Independent package and fixture-semantic oracle; never rewrites engine output."""
import json
import posixpath
import sys
from pathlib import Path
from zipfile import ZipFile
from xml.etree import ElementTree as ET

W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
R = '{http://schemas.openxmlformats.org/package/2006/relationships}'
REF = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'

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
    ct = '{http://schemas.openxmlformats.org/package/2006/content-types}'
    overrides = {n.get('PartName', '').lstrip('/').lower(): n.get('ContentType') for n in xml['[Content_Types].xml'].findall(ct+'Override')}
    defaults = {n.get('Extension', '').lower(): n.get('ContentType') for n in xml['[Content_Types].xml'].findall(ct+'Default')}
    def resolve_ct(part_name):
        if part_name.lower() in overrides:
            return overrides[part_name.lower()]
        ext = part_name.rsplit('.', 1)[-1].lower() if '.' in part_name else ''
        return defaults.get(ext)
    roles = {
        'header': 'hdr', 'footer': 'ftr', 'comments': 'comments', 'styles': 'styles',
        'numbering': 'numbering', 'settings': 'settings', 'fontTable': 'fonts',
        'footnotes': 'footnotes', 'endnotes': 'endnotes',
    }
    missing = []
    tables = {}
    graph = []
    for name, root in xml.items():
        if name.endswith('.rels'):
            base = posixpath.dirname(posixpath.dirname(name))
            assert root.tag == R+'Relationships', 'Invalid relationship namespace/root'
            owner = posixpath.join(base, posixpath.basename(name)[:-5]) if name != '_rels/.rels' else ''
            tables[owner] = {}
            for rel in root.findall(R + 'Relationship'):
                if rel.get('TargetMode') == 'External':
                    tables[owner][rel.get('Id')] = (rel.get('Type'), 'external:'+rel.get('Target', ''))
                    continue
                target = rel.get('Target', '').split('#')[0]
                resolved = posixpath.normpath(posixpath.join(base, target)) if not target.startswith('/') else target[1:]
                role = rel.get('Type', '').removeprefix(REF[1:-1]+'/')
                if role in roles:
                    assert resolved in xml and xml[resolved].tag == W+roles[role], f'Wrong target root for {role}'
                    assert resolve_ct(resolved) == f'application/vnd.openxmlformats-officedocument.wordprocessingml.{role}+xml', f'Wrong content type for {role}'
                tables[owner][rel.get('Id')] = (rel.get('Type'), resolved)
                if resolved not in parts:
                    missing.append({'relationshipPart': name, 'target': resolved})
    for part, tree in xml.items():
        if part.endswith('.rels'):
            continue
        owners = {id(n): index for index, section in enumerate(tree.iter(W+'sectPr')) for n in section.iter() if n.tag in (W+'headerReference', W+'footerReference')}
        for node in tree.iter():
            expected = {W+'headerReference': 'header', W+'footerReference': 'footer', W+'hyperlink': 'hyperlink', '{http://schemas.openxmlformats.org/drawingml/2006/main}blip': 'image'}.get(node.tag)
            found = False
            for attr in ['id', 'embed', 'link']:
                identifier = node.get(REF+attr)
                if identifier is None:
                    continue
                found = True
                assert identifier in tables.get(part, {}), f'{part}: missing relationship {identifier}'
                kind, target = tables[part][identifier]
                assert expected is None or kind == REF[1:-1]+'/'+expected, f'{part}: wrong relationship type for {node.tag}'
                graph.append([part, owners.get(id(node)), node.tag, node.get(W+'type'), attr, kind, target])
            if node.tag in [W+'headerReference', W+'footerReference']:
                assert found, 'Missing relationship reference'
    doc = xml['word/document.xml']
    assert doc.tag == W+'document' and doc.find(W+'body') is not None, 'Invalid Word namespace/root/body'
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
        'parts': sorted(parts), 'missingRelationships': missing, 'resolvedRelationships': sorted(graph, key=lambda edge: json.dumps(edge)),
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
        'sectionHeaders': [[index, n.get(W+'type'), tables['word/document.xml'][n.get(REF+'id')][1]] for index, section in enumerate(doc.iter(W+'sectPr')) for n in section.findall(W+'headerReference')],
        'headersFooters': {name: ''.join(root.itertext()) for name, root in xml.items() if name.startswith(('word/header', 'word/footer'))},
    }

if __name__ == '__main__':
    print(json.dumps(inspect(Path(sys.argv[1])), indent=2))
