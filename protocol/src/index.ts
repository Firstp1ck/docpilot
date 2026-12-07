import * as compiled from './validators.generated';
import answer from '../schemas/answer.json';
import edit from '../schemas/edit-proposal.json';
import completion from '../schemas/completion.json';
import research from '../schemas/research-request.json';
import search from '../schemas/search.json';
import read from '../schemas/read.json';
import skill from '../schemas/skill-draft.json';
import ws from '../schemas/ws-messages.json';
export type EditOp =
 | {op:'replaceText';target:string;text:string}
 | {op:'setParagraphStyle';target:string;style:string}
 | {op:'setList';target:string;kind:'bullet'|'number'}
 | {op:'insertParagraphAfter';target:string;text:string;style:string}
 | {op:'replaceWithTable';target:string;rows:string[][]};
export interface EditProposal {v:1;snapshot:string;sources:string[];ops:EditOp[]}
export interface Completion {v:1;snapshot:string;suffix:string}
export type ResearchRequest={v:1;kind:'search';query:string;limit:number}|{v:1;kind:'read';chunkIds:string[]};
export interface SkillDraft {v:1;kind:'skill-draft';content:string}
export interface Answer {v:1;snapshot:string;text:string;sources:string[]}
export const schemas={answer,'edit-proposal':edit,completion,'research-request':research,search,read,'skill-draft':skill,'ws-messages':ws};
// Precompiled by protocol/generate-validators.mjs: the app's CSP forbids the eval that Ajv's runtime compile() needs.
interface SchemaError {instancePath:string;message?:string}
type Validator=((value:unknown)=>boolean)&{errors?:SchemaError[]|null};
const validators:Record<keyof typeof schemas,Validator>={answer:compiled.answer,'edit-proposal':compiled.editProposal,completion:compiled.completion,'research-request':compiled.researchRequest,search:compiled.search,read:compiled.read,'skill-draft':compiled.skillDraft,'ws-messages':compiled.wsMessages};
const errorsText=(errors:SchemaError[]|null|undefined)=>(errors||[]).map(error=>`data${error.instancePath} ${error.message}`).join(', ')||'No errors';
export function validate(kind:keyof typeof schemas,value:unknown):void {
 const bytes=JSON.stringify(value);
 if(!bytes||new TextEncoder().encode(bytes).length>256*1024)throw new Error('Payload exceeds 256 KiB');
 const validator=validators[kind];
 if(!validator(value))throw new Error(errorsText(validator.errors));
 // JSON permits lone surrogates; neither the editor nor XML does.
 function unicode(v:unknown):void {if(typeof v==='string'&&!v.isWellFormed())throw new Error('Unpaired Unicode surrogate');if(v&&typeof v==='object')Object.values(v).forEach(unicode);}
 unicode(value);
 if(kind==='edit-proposal')for(const op of (value as unknown as EditProposal).ops)if(op.op==='replaceWithTable'&&op.rows.some(row=>row.length!==op.rows[0].length))throw new Error('Table rows must have equal widths');
}
export interface Target {allowed:EditOp['op'][];start:number;end:number;story:string}
export interface ProposalContext {snapshot:string;targets:Record<string,Target>;styles:Set<string>;issuedSources:Set<string>}
export function validateProposal(value:unknown,context:ProposalContext):EditProposal {
 validate('edit-proposal',value);const proposal=value as EditProposal;
 if(proposal.snapshot!==context.snapshot)throw new Error('Stale snapshot');
 if(proposal.sources.some(source=>!context.issuedSources.has(source)))throw new Error('Unissued source');
 const seen=new Set<string>();const targets=new Set<string>();
 for(const op of proposal.ops){
  const target=context.targets[op.target];
  if(!target||!target.allowed.includes(op.op))throw new Error('Unsupported target or operation');
  if('style' in op&&!context.styles.has(op.style))throw new Error('Unknown document style');
  const key=op.target+':'+op.op;if(seen.has(key))throw new Error('Duplicate operation');seen.add(key);targets.add(op.target);
 }
 const handles=[...targets];
 for(let i=0;i<handles.length;i++)for(let j=i+1;j<handles.length;j++){
  const a=context.targets[handles[i]],b=context.targets[handles[j]];
  if(a.story===b.story&&a.start<b.end&&b.start<a.end)throw new Error('Overlapping targets');
 }
 for(const target of targets){const ops=proposal.ops.filter(op=>op.target===target);if(ops.some(op=>op.op==='replaceWithTable')&&ops.length>1)throw new Error('Structural replacement conflicts');if(ops.some(op=>op.op==='insertParagraphAfter')&&ops.length>1)throw new Error('Order-dependent insertion');}
 return proposal;
}
export function coalesceCards(proposal:EditProposal):{id:string;target:string;ops:EditOp[];sources:string[]}[]{
 const groups=new Map<string,EditOp[]>();for(const op of proposal.ops)groups.set(op.target,[...(groups.get(op.target)||[]),op]);
 return [...groups].map(([target,ops],index)=>({id:`${proposal.snapshot}-card-${index}`,target,ops,sources:proposal.sources}));
}
