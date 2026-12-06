"""Reproducible synthetic OPC packages. No customer text or vendor templates."""
import sys
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
from xml.sax.saxutils import escape
W='http://schemas.openxmlformats.org/wordprocessingml/2006/main'
R='http://schemas.openxmlformats.org/package/2006/relationships'
O='http://schemas.openxmlformats.org/officeDocument/2006/relationships/'
def p(text): return '<w:p><w:r><w:t xml:space="preserve">'+escape(text)+'</w:t></w:r></w:p>'
def generate(root):
    root.mkdir(parents=True,exist_ok=True)
    bodies={
      'memo': p('DocPilot qualification memo')+p('Check the value')+p('Check the value')+p('Final unsaved keystroke: '),
      'ai-notes': p('Document with notes')+'<w:p><w:r><w:t>Read the notes</w:t><w:footnoteReference w:id="1"/><w:endnoteReference w:id="2"/></w:r></w:p>'+p('Continue here'),
      'duplicate-paragraphs':p('Check the value')+p('Release')+p('Check the value'),
      'nested-numbering':'<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>First step</w:t></w:r></w:p><w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Nested step</w:t></w:r></w:p>',
      'merged-table':'<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>'+p('Merged heading')+'</w:tc></w:tr><w:tr><w:tc>'+p('A')+'</w:tc><w:tc>'+p('B')+'</w:tc></w:tr></w:tbl>',
      'human-review':'<w:p><w:commentRangeStart w:id="0"/><w:del w:id="1" w:author="Human Reviewer" w:date="2026-01-01T00:00:00Z"><w:r><w:delText>obsolete value</w:delText></w:r></w:del><w:ins w:id="2" w:author="Human Reviewer" w:date="2026-01-01T00:00:00Z"><w:r><w:t>reviewed value</w:t></w:r></w:ins><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p>'+p('Check the value')+p('Check the value'),
      'header-footer':p('First section')+'<w:p><w:pPr><w:sectPr><w:type w:val="nextPage"/></w:sectPr></w:pPr></w:p>'+p('Second section'),
    }
    for name,body in bodies.items():
        parts={'word/styles.xml':f'<w:styles xmlns:w="{W}"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style></w:styles>',
        'word/numbering.xml':f'<w:numbering xmlns:w="{W}"><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="multilevel"/>'+''.join(f'<w:lvl w:ilvl="{i}"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%{i+1}."/></w:lvl>' for i in range(2))+'</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>'}
        rels=[('rStyles','styles','styles.xml'),('rNum','numbering','numbering.xml')]
        sect='<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>'
        if name=='human-review':
            parts['word/comments.xml']=f'<w:comments xmlns:w="{W}"><w:comment w:id="0" w:author="Human Reviewer" w:date="2026-01-01T00:00:00Z">'+p('Keep this human comment')+'</w:comment></w:comments>'
            rels.append(('rComments','comments','comments.xml'))
        if name=='header-footer':
            for kind in ['header','footer']:
                tag={'header':'hdr','footer':'ftr'}[kind]
                parts[f'word/{kind}1.xml']=f'<w:{tag} xmlns:w="{W}">'+p(f'Protected {kind}')+f'</w:{tag}>'
                rels.append((f'r{kind}',kind,f'{kind}1.xml'))
                sect=f'<w:{kind}Reference w:type="default" r:id="r{kind}"/>'+sect
        if name=='ai-notes':
            for kind,note_id,text in [('footnote',1,'Footnote context: 42 microlitres'),('endnote',2,'Endnote context: retain the units')]:
                parts[f'word/{kind}s.xml']=f'<w:{kind}s xmlns:w="{W}"><w:{kind} w:id="{note_id}">'+p(text)+f'</w:{kind}></w:{kind}s>'
                rels.append((f'r{kind}',f'{kind}s',f'{kind}s.xml'))
        parts['word/document.xml']=f'<w:document xmlns:w="{W}" xmlns:r="{O[:-1]}"><w:body>'+body+f'<w:sectPr>{sect}</w:sectPr></w:body></w:document>'
        parts['word/_rels/document.xml.rels']=f'<Relationships xmlns="{R}">'+''.join(f'<Relationship Id="{rid}" Type="{O}{kind}" Target="{target}"/>' for rid,kind,target in rels)+'</Relationships>'
        parts['_rels/.rels']=f'<Relationships xmlns="{R}"><Relationship Id="rDoc" Type="{O}officeDocument" Target="word/document.xml"/></Relationships>'
        ct={'document':'document.main','styles':'styles','numbering':'numbering','comments':'comments','header1':'header','footer1':'footer','footnotes':'footnotes','endnotes':'endnotes'}
        parts['[Content_Types].xml']='<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'+''.join(f'<Override PartName="/{path}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.{ct[Path(path).stem]}+xml"/>' for path in parts if path.startswith('word/') and path.endswith('.xml'))+'</Types>'
        with ZipFile(root/f'{name}.docx','w') as z:
            for path,data in sorted(parts.items()):
                info=ZipInfo(path,(2026,1,1,0,0,0)); info.compress_type=ZIP_DEFLATED
                z.writestr(info,data.encode())
    (root/'corrupt.docx').write_bytes(b'PK\x03\x04invalid truncated archive')
    (root/'encrypted.docx').write_bytes(bytes.fromhex('d0cf11e0a1b11ae1')+b'Synthetic encrypted compound-file negative fixture')
if __name__=='__main__': generate(Path(sys.argv[1]) if len(sys.argv)>1 else Path(__file__).parent/'docx')
