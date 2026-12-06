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
 for(const change of [{snapshot:'stale'},{sources:['c2']},{ops:[{op:'replaceText',target:'missing',text:'x'}]}])expect(()=>validateProposal({...base,...change},context)).toThrow();
});
it('rejects duplicate operations and overlapping handles',()=>{
 expect(()=>validateProposal({...base,ops:[...base.ops,...base.ops]},context)).toThrow();
 expect(()=>validateProposal({...base,ops:[...base.ops,{op:'replaceText',target:'p3',text:'x'}]},context)).toThrow();
});
it('coalesces text and native list on one target',()=>{
 const p=validateProposal({...base,ops:[...base.ops,{op:'setList',target:'p2',kind:'number'}]},context);expect(coalesceCards(p)).toHaveLength(1);
});
it('rejects nonrectangular tables, huge payloads and lone surrogates',()=>{
 expect(()=>validate('edit-proposal',{...base,ops:[{op:'replaceWithTable',target:'p2',rows:[['a'],['b','c']]}]})).toThrow();
 expect(()=>validate('completion',{v:1,snapshot:'s1',suffix:'x'.repeat(300000)})).toThrow();
 expect(()=>validate('completion',{v:1,snapshot:'s1',suffix:'\ud800'})).toThrow();
});
it('enforces Unicode scalar completion length and rejects paragraph breaks',()=>{
 expect(()=>validate('completion',{v:1,snapshot:'s1',suffix:'😀'.repeat(160)})).not.toThrow();
 for(const suffix of ['😀'.repeat(161),'a\u2028b','a\rb','a\u0001b'])expect(()=>validate('completion',{v:1,snapshot:'s1',suffix})).toThrow();
});
