import { defineSuperDocExtension } from 'superdoc';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { SuperDocRef } from '@superdoc/react';
import 'superdoc/style.css';
import { EditorCore, type EditorSnapshot } from './EditorCore';
import { AutocompleteController, type Suggestion } from './AutocompleteController';
import { FastSuperDocEditor } from './FastSuperDocEditor';
import { scheduleSuperDocWarmup } from './SuperDocRuntime';
import type { EditOp, EditProposal } from '../../../../protocol/src/index';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const user = { name: 'DocPilot Reviewer', email: 'reviewer@example.invalid' };
export function docxFile(bytes: Uint8Array | Blob, name = 'document.docx'): File {
  return new File([bytes instanceof Blob ? bytes : bytes as BlobPart], name, {type:DOCX});
}

/** Export the live engine, including unsaved input; this does not confirm disk storage. */
export async function exportDocx(ref: SuperDocRef): Promise<Uint8Array> {
  const instance = ref.getInstance();
  if (!instance) throw new Error('The editor is still opening the document.');
  const result = await instance.export({ triggerDownload: false });
  if (!(result instanceof Blob)) throw new Error('SuperDoc did not return a DOCX Blob.');
  return new Uint8Array(await result.arrayBuffer());
}

export function SuperDocHost() {
  const ref = useRef<SuperDocRef>(null);
  const [file, setFile] = useState<File>();
  const [ready, setReady] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const [generation, setGeneration] = useState(0);
  const core = useRef<EditorCore | undefined>(undefined);
  const completion = useRef<AutocompleteController | undefined>(undefined);
  const continuationExtension=useMemo(()=>defineSuperDocExtension({id:'docpilot-continuation-lifecycle',activate(ctx){ctx.onMutation({},event=>completion.current?.onMutation(event));}}),[]);
  const [suggestion, setSuggestion] = useState<Suggestion>();
  const [delay, setDelay] = useState(0);
  const delayRef = useRef(delay); delayRef.current = delay;
  const [tracked, setTracked] = useState(false);
  const [card, setCard] = useState<{snapshot:EditorSnapshot; proposal:EditProposal; before:string}>();
  const [changing, setChanging] = useState(false);
  const [operation, setOperation] = useState<EditOp['op']>('replaceText');
  useEffect(() => {
    scheduleSuperDocWarmup();
    return () => completion.current?.dispose();
  }, []);
  useEffect(()=>{
    const clear=()=>completion.current?.invalidate();
    const reposition=()=>completion.current?.reposition();
    window.addEventListener('resize',reposition); window.addEventListener('scroll',reposition,true); window.addEventListener('blur',clear);
    return ()=>{window.removeEventListener('resize',reposition);window.removeEventListener('scroll',reposition,true);window.removeEventListener('blur',clear);};
  },[]);
  async function preview() {
    try {
      const snapshot = await core.current!.snapshot();
      const target = snapshot.targets.filter(t => t.text === 'Check the value').at(-1);
      if (!target) throw new Error('This synthetic qualification action needs a “Check the value” paragraph.');
      const ops: Record<EditOp['op'], EditOp> = {
        replaceText:{op:'replaceText',target:target.handle,text:'Review the released value'},
        setParagraphStyle:{op:'setParagraphStyle',target:target.handle,style:'Heading1'},
        setList:{op:'setList',target:target.handle,kind:'number'},
        insertParagraphAfter:{op:'insertParagraphAfter',target:target.handle,text:'Record the release decision.',style:'Normal'},
        replaceWithTable:{op:'replaceWithTable',target:target.handle,rows:[['Step','Owner'],['Review','Quality lead']]},
      };
      setCard({ snapshot, before:target.text, proposal:{v:1,snapshot:snapshot.id,sources:[],ops:[ops[operation]]} });
    } catch(e) { setError(String(e)); }
  }
  async function apply() {
    if (!card || changing) return;
    setChanging(true); setError('');
    try { await core.current!.apply(card.proposal, tracked); setCard(undefined); }
    catch(e) { setError(String(e)); }
    finally { setChanging(false); }
  }
  async function addHumanComment() {
    setError('');
    try {
      const snapshot = await core.current!.snapshot();
      const target = snapshot.targets.filter(t => t.allowed.length).at(-1);
      if (!target) throw new Error('No ordinary paragraph is available for the comment fixture.');
      await core.current!.doc.comments.create({
        text: 'Additional human review comment', author: 'Second Human Reviewer',
        target: {kind: 'selection', start: {kind: 'text', blockId: target.nativeId, offset: 0}, end: {kind: 'text', blockId: target.nativeId, offset: target.text.length}},
      });
    } catch(e) { setError(String(e)); }
  }
  async function download() {
    if (!ref.current || exporting || core.current?.publicationBlocked) return;
    setExporting(true);
    setError('');
    try {
      completion.current?.invalidate();
      await AutocompleteController.settledFor(ref.current.getInstance());
      const bytes = await exportDocx(ref.current);
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: DOCX }));
      const link = document.createElement('a');
      link.href = url;
      link.download = (file?.name.replace(/\.docx$/i, '') ?? 'document') + '-export.docx';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) { setError(String(e)); }
    finally { setExporting(false); }
  }
  return <main>
    <header><div><h1>DocPilot editor qualification</h1><p>Open a synthetic DOCX, edit it, and export the current bytes.</p></div>
      <label className="file">Open DOCX<input aria-label="Open DOCX" type="file" accept=".docx" onChange={e => {
        const next = e.currentTarget.files?.[0];
        if (next) { completion.current?.dispose(); setCard(undefined); setReady(false); setError(''); setFile(next); setGeneration(x => x + 1); }
      }}/></label>
      <button disabled={!ready || exporting || changing || core.current?.publicationBlocked} onClick={download}>{exporting ? 'Exporting…' : 'Export current DOCX'}</button>
    </header>
    <p role="status" aria-label="Document status">{file ? `${file.name} · ${ready ? 'Ready' : 'Opening…'}` : 'Choose a DOCX to begin.'}</p>
    {error && <p role="alert">{error}</p>}
    <div className="qualification-controls">
      <button disabled={!ready || changing} onMouseDown={e=>e.preventDefault()} onClick={()=>void completion.current?.trigger()}>Suggest continuation</button>
      {completion.current?.manualOnly && <button onClick={()=>{completion.current?.retryAutomatic();setError('');}}>Retry automatic suggestions</button>}
      <label>Fixture response delay (ms)<input type="number" min="0" max="3000" value={delay} onChange={e=>setDelay(Number(e.target.value))}/></label>
      <button disabled={!ready || changing} onClick={()=>void addHumanComment()}>Add human comment fixture</button>
      <button disabled={!ready || changing} onClick={()=>void preview()}>Preview targeted edit</button>
      <label>Qualification operation<select value={operation} onChange={e=>setOperation(e.target.value as EditOp['op'])}>
        <option value="replaceText">Replace text</option><option value="setParagraphStyle">Apply heading</option><option value="setList">Number instruction</option><option value="insertParagraphAfter">Add paragraph</option><option value="replaceWithTable">Insert table</option>
      </select></label>
      <button disabled={!ready || changing} onClick={()=>void core.current?.undo().catch(e=>setError(String(e)))}>Undo DocPilot edit</button>
      <label><input type="checkbox" checked={tracked} onChange={e=>setTracked(e.target.checked)}/>Track AI changes</label>
    </div>
    {card && <aside aria-label="Structured edit preview"><p>Target {card.proposal.ops[0].target} · {card.before}</p>
      {card.proposal.ops.map(op => <div key={op.op}>{op.op==='replaceWithTable'?<table><tbody>{op.rows.map((row,i)=><tr key={i}>{row.map((cell,j)=><td key={j}>{cell}</td>)}</tr>)}</tbody></table>:
        op.op==='setList'?<ol><li>{card.before}</li></ol>:op.op==='setParagraphStyle'?<h2>{card.before}</h2>:<p>{op.text}</p>}</div>)}
      <button disabled={changing} onClick={()=>void apply()}>Accept edit</button><button disabled={changing} onClick={()=>setCard(undefined)}>Reject edit</button></aside>}
    {suggestion && <aside role="status" aria-label="Continuation suggestion" className="suggestion" style={{position:'fixed',left:suggestion.anchor?.left??24,top:suggestion.anchor?.top??240,zIndex:1000}}>{suggestion.suffix}<button onMouseDown={e=>e.preventDefault()} onClick={()=>void completion.current?.accept().catch(e=>setError(String(e)))}>Insert suggestion</button><button onMouseDown={e=>e.preventDefault()} onClick={()=>completion.current?.invalidate()}>Dismiss suggestion</button></aside>}
    <section aria-label="Document editor" className="editor" onBlurCapture={()=>completion.current?.invalidate()} onCompositionStart={()=>completion.current?.composition(true)} onCompositionEnd={()=>completion.current?.composition(false)}
      onPointerDownCapture={e=>{if(changing){e.preventDefault();e.stopPropagation();return;}completion.current?.invalidate();}} onKeyDownCapture={e=>{
        if(changing){e.preventDefault();e.stopPropagation();return;}
        if(e.nativeEvent.isComposing)return;
        if(e.key==='Escape'){completion.current?.invalidate();return;}
        if(e.key==='Enter'&&suggestion){e.preventDefault();e.stopPropagation();void completion.current?.accept().catch(error=>setError(String(error)));return;}
        if(e.ctrlKey&&e.code==='Space'){e.preventDefault();void completion.current?.trigger();return;}
        completion.current?.invalidate();
      }}>
      {file && <FastSuperDocEditor key={generation} ref={ref} document={file} documentMode="editing" user={user} extensions={[continuationExtension]}
        onReady={() => {
          const instance=ref.current!.getInstance()!;
          core.current=new EditorCore(instance,`qualification-${generation}`,'qualification-skill');
          completion.current=new AutocompleteController(instance,`qualification-${generation}`,'qualification-skill',async()=>{await new Promise(resolve=>setTimeout(resolve,delayRef.current));return ' Continue carefully.';},setSuggestion,'fixture:default',setError,setError,(before,after)=>{if(core.current?.instance===instance)core.current.rebaseAfterPreviewRollback(before,after);});
          setReady(true);
        }} onEditorUpdate={()=>completion.current?.input()} onContentError={event => setError(String(event.error))}
        onException={event => setError(JSON.stringify(event))} />}
    </section>
  </main>;
}
