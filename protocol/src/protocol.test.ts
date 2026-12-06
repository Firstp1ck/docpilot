import { describe,it,expect } from 'vitest';
import {readFileSync,readdirSync} from 'node:fs';
import {validate,validateProposal,coalesceCards,schemas,type ProposalContext} from './index';
describe('golden protocol v1',()=>{
 for(const name of readdirSync(new URL('../fixtures/',import.meta.url))){
  const [kind,validity]=name.split('.');const value=JSON.parse(readFileSync(new URL('../fixtures/'+name,import.meta.url),'utf8'));
  it(name,()=>{if(validity==='valid')expect(()=>validate(kind as keyof typeof schemas,value)).not.toThrow();else expect(()=>validate(kind as keyof typeof schemas,value)).toThrow();});
 }
});
const base={v:1,snapshot:'s1',sources:[],ops:[{op:'replaceText',target:'p2',text:'Review the record.'}]};
const context:ProposalContext={snapshot:'s1',targets:{p2:{allowed:['replaceText','setList','replaceWithTable'],start:4,end:9,story:'body'},p3:{allowed:['replaceText'],start:8,end:12,story:'body'}},styles:new Set(['Heading1']),issuedSources:new Set(['c1'])};
it('rejects stale snapshots, unknown targets and unissued citations',()=>{
 expect(()=>validateProposal(base,context)).not.toThrow();
 for(const [change,error] of [
  [{snapshot:'stale'},'Stale snapshot'],
  [{sources:['c2']},'Unissued source'],
  [{ops:[{op:'replaceText',target:'missing',text:'x'}]},'Unsupported target or operation'],
 ] as const)expect(()=>validateProposal({...base,...change},context)).toThrow(error);
});
it('rejects duplicate operations and overlapping handles',()=>{
 expect(()=>validateProposal({...base,ops:[...base.ops,...base.ops]},context)).toThrow('Duplicate operation');
 expect(()=>validateProposal({...base,ops:[...base.ops,{op:'replaceText',target:'p3',text:'x'}]},context)).toThrow('Overlapping targets');
});
it('coalesces text and native list on one target',()=>{
 const p=validateProposal({...base,sources:['c1'],ops:[...base.ops,{op:'setList',target:'p2',kind:'number'}]},context);
 expect(coalesceCards(p)).toEqual([{
  id:expect.any(String),target:'p2',sources:['c1'],ops:[
   {op:'replaceText',target:'p2',text:'Review the record.'},
   {op:'setList',target:'p2',kind:'number'},
  ],
 }]);
});
it('rejects nonrectangular tables, huge payloads and lone surrogates',()=>{
 expect(()=>validate('edit-proposal',{...base,ops:[{op:'replaceWithTable',target:'p2',rows:[['a'],['b','c']]}]})).toThrow('Table rows must have equal widths');
 // Each operation meets the schema limits; only the combined wire size exceeds 256 KiB.
 expect(()=>validate('edit-proposal',{...base,ops:Array.from({length:64},(_,i)=>({op:'replaceText',target:`p${i}`,text:'x'.repeat(4096)}))})).toThrow('Payload exceeds 256 KiB');
 expect(()=>validate('completion',{v:1,snapshot:'s1',suffix:'\ud800'})).toThrow('Unpaired Unicode surrogate');
});
it('enforces Unicode scalar completion length and rejects paragraph breaks',()=>{
 expect(()=>validate('completion',{v:1,snapshot:'s1',suffix:'😀'.repeat(160)})).not.toThrow();
 for(const suffix of ['😀'.repeat(161),'a\u2028b','a\rb','a\u0001b'])expect(()=>validate('completion',{v:1,snapshot:'s1',suffix})).toThrow();
});
