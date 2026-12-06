import type { SuperDoc } from 'superdoc';
import type { SelectionTarget } from 'superdoc/ui';
import { fingerprint } from './EditorCore';
export interface CaretContext { docId:string; blockId:string; offset:number; preceding:string; following:string; revision:string; target:SelectionTarget; skillHash:string }
export interface Suggestion { suffix:string; context:CaretContext; key:string; anchor?:{left:number;top:number} }
export type CompletionProvider = (context:CaretContext, signal:AbortSignal, manual:boolean) => Promise<string>;
export class AutocompleteController {
  private generation = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private abort?: AbortController;
  private cache = new Map<string,{suffix:string;time:number}>();
  private suggestion?: Suggestion;
  private inserting = false;
  private composing = false;
  private coldTimeouts = 0;
  manualOnly = false;
  constructor(private instance:SuperDoc, private docId:string, private skillHash:string, private provider:CompletionProvider, private changed:(suggestion?:Suggestion)=>void, private providerKey='fixture:default', private failed:(message:string)=>void=()=>{}) {}
  private get doc() { const doc=this.instance.activeEditor?.doc; if(!doc)throw new Error('Document not ready'); return doc; }
  invalidate() { this.generation++; clearTimeout(this.timer); this.abort?.abort(); this.suggestion=undefined; this.changed(); }
  reposition() {
    if(!this.suggestion)return;
    const rect=this.instance.ui.selection.getAnchorRect({placement:'end'});
    if(!rect){this.invalidate();return;}
    this.suggestion={...this.suggestion,anchor:{left:Math.max(8,Math.min(window.innerWidth-520,rect.left)),top:Math.min(window.innerHeight-110,rect.bottom+8)}};
    this.changed(this.suggestion);
  }
  setSkillHash(hash:string) { if(hash!==this.skillHash) { this.skillHash=hash; this.cache.clear(); this.invalidate(); } }
  retryAutomatic() { this.manualOnly=false; this.coldTimeouts=0; this.invalidate(); }
  composition(active:boolean) { this.composing=active; this.invalidate(); }
  input() { this.invalidate(); if(!this.composing&&!this.manualOnly) this.timer=setTimeout(()=>void this.trigger(false),450); }
  async capture():Promise<CaretContext|undefined> {
    const selection=await this.doc.selection.current(); const target=selection.selectionTarget;
    const review=this.instance.ui.selection.getSnapshot();
    if(review.activeCommentIds.length||review.activeChangeIds.length)return;
    if(!selection.empty||!target||target.start.kind!=='text'||target.end.kind!=='text'||target.start.blockId!==target.end.blockId||target.start.offset!==target.end.offset)return;
    const list=await this.doc.blocks.list({nodeIds:[target.start.blockId],includeText:true,limit:1});
    const text=list.blocks[0]?.text; if(text==null)return;
    const offset=target.start.offset;
    return {docId:this.docId,blockId:target.start.blockId,offset,preceding:Array.from(text.slice(0,offset)).slice(-1500).join(''),following:Array.from(text.slice(offset)).slice(0,300).join(''),revision:list.revision,target,skillHash:this.skillHash};
  }
  async trigger(manual=true) {
    this.invalidate(); if(this.composing||this.inserting)return;
    const generation=this.generation;
    let context:CaretContext|undefined;
    try { context=await this.capture(); }
    catch(error) { if(manual)this.failed(String(error));return; }
    if(generation!==this.generation)return;
    if(!context){if(manual)this.failed('Place a caret in ordinary body text to suggest a continuation.');return;}
    const key=await fingerprint({providerModel:this.providerKey,...context});
    if(generation!==this.generation)return;
    const abort=new AbortController(); this.abort=abort;
    let expired=false;
    const deadline=setTimeout(()=>{expired=true;abort.abort();},manual?15000:4000);
    try {
      const hit=this.cache.get(key);
      const suffix=hit&&Date.now()-hit.time<30000?hit.suffix:await Promise.race([this.provider(context,abort.signal,manual),new Promise<never>((_,reject)=>abort.signal.addEventListener('abort',()=>reject(new Error('Completion cancelled')),{once:true}))]);
      if(abort.signal.aborted||generation!==this.generation)return;
      if(!suffix||Array.from(suffix).length>160||/[\u0000-\u0008\u000A-\u001F\u0085\u2028\u2029\uFFFE\uFFFF]/u.test(suffix)||!suffix.isWellFormed())throw new Error('No usable continuation was returned. Try again.');
      const sameCaret=await fingerprint(await this.capture())===await fingerprint(context);
      if(abort.signal.aborted||generation!==this.generation)return;
      if(!sameCaret){if(manual)this.failed('The caret changed. Request another suggestion.');return;}
      this.cache.set(key,{suffix,time:Date.now()}); while(this.cache.size>32)this.cache.delete(this.cache.keys().next().value!);
      const rect=this.instance.ui.selection.getAnchorRect({placement:'end'});
      this.suggestion={suffix,context,key,anchor:rect?{left:Math.max(8,Math.min(window.innerWidth-520,rect.left)),top:Math.min(window.innerHeight-110,rect.bottom+8)}:undefined}; this.changed(this.suggestion); this.coldTimeouts=0;
    } catch(error) {
      if(expired&&!manual&&++this.coldTimeouts>=2){this.manualOnly=true;this.failed('Automatic suggestions paused after two slow responses. Use Suggest continuation or retry automatic suggestions.');}
      if(manual&&(expired||!abort.signal.aborted))this.failed(expired?'The manual suggestion exceeded 15 seconds. Try again.':String(error));
    }
    finally { clearTimeout(deadline); }
  }
  async accept() {
    const suggestion=this.suggestion;
    if(!suggestion||this.inserting)return;
    this.inserting=true; this.invalidate();
    try {
      if(await fingerprint(await this.capture())!==await fingerprint(suggestion.context))return;
      const receipt=await this.doc.insert({target:suggestion.context.target,value:suggestion.suffix,type:'text'},{expectedRevision:suggestion.context.revision});
      if(!receipt.success)throw new Error('Caret changed before insertion. Request another suggestion.');
    } finally { this.inserting=false; }
  }
  dispose() { this.invalidate(); this.cache.clear(); }
}
