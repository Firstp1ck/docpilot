"""Emit versioned wire schemas and golden fixtures from reusable definitions."""
import json
from pathlib import Path
root=Path(__file__).parent
ID={'type':'string','pattern':'^[A-Za-z0-9_-]{1,64}$'}
TEXT={'type':'string','maxLength':4096,'pattern':'^[^\\u0000-\\u0008\\u000A-\\u001F\\u0085\\u2028\\u2029\\uFFFE\\uFFFF]*$'}
def obj(props,required=None):return {'type':'object','additionalProperties':False,'properties':props,'required':list(props) if required is None else required}
def op(name,fields):return obj({'op':{'const':name},'target':ID,**fields})
ops=[op('replaceText',{'text':TEXT}),op('setParagraphStyle',{'style':ID}),op('setList',{'kind':{'enum':['bullet','number']}}),op('insertParagraphAfter',{'text':TEXT,'style':ID}),op('replaceWithTable',{'rows':{'type':'array','minItems':1,'maxItems':50,'items':{'type':'array','minItems':1,'maxItems':12,'items':TEXT}}})]
proposal=obj({'v':{'const':1},'snapshot':{'type':'string','minLength':1,'maxLength':64},'sources':{'type':'array','maxItems':12,'uniqueItems':True,'items':ID},'ops':{'type':'array','maxItems':64,'items':{'oneOf':ops}}})
completion=obj({'v':{'const':1},'snapshot':ID,'suffix':{**TEXT,'maxLength':160}})
search=obj({'v':{'const':1},'kind':{'const':'search'},'query':{'type':'string','minLength':1,'maxLength':256},'limit':{'type':'integer','minimum':1,'maximum':6}})
read=obj({'v':{'const':1},'kind':{'const':'read'},'chunkIds':{'type':'array','minItems':1,'maxItems':6,'uniqueItems':True,'items':ID}})
skill=obj({'v':{'const':1},'kind':{'const':'skill-draft'},'content':{'type':'string','minLength':1,'maxLength':65536}})
answer=obj({'v':{'const':1},'snapshot':ID,'text':{'type':'string','maxLength':24000},'sources':{'type':'array','maxItems':12,'uniqueItems':True,'items':ID}})
binding={'sessionId':ID,'editorInstanceId':ID,'requestId':ID}
def message(name,fields={},bound=True):return obj({'v':{'const':1},'type':{'const':name},**(binding if bound else {}),**fields})
ws={'oneOf':[
message('hello',{'clientToken':{'type':'string','pattern':'^[a-f0-9]{64}$'},'pluginVersion':{'type':'string','maxLength':32}},False),
message('welcome',{'serverToken':{'type':'string','pattern':'^[a-f0-9]{64}$'}},False),
message('bind',{'workingFilename':{'type':'string','minLength':1,'maxLength':512}}),
message('cancel',{'generation':{'type':'integer','minimum':0}}),
message('proposal',{'skillHash':{'type':'string','pattern':'^[a-f0-9]{64}$'},'proposal':proposal}),
message('completion',{'generation':{'type':'integer','minimum':0},'completion':completion}),
message('error',{'code':ID,'message':{'type':'string','maxLength':512}}),
message('decisionReceipt',{'cardId':ID,'outcome':{'enum':['applied','rejected','unknown','conflict']}}),
message('showPublishDialog'),
]}
for name,schema in {'answer':answer,'edit-proposal':proposal,'completion':completion,'research-request':{'oneOf':[search,read]},'search':search,'read':read,'skill-draft':skill,'ws-messages':ws}.items():
    schema={'$schema':'https://json-schema.org/draft/2020-12/schema','$id':f'https://docpilot.local/protocol/v1/{name}',**schema}
    (root/'schemas'/f'{name}.json').write_text(json.dumps(schema,ensure_ascii=True,indent=2)+'\n')
fixtures=[('answer','valid',{'v':1,'snapshot':'s1','text':'Release approval requires a quality lead.','sources':['c1']}),('answer','invalid',{'v':1,'snapshot':'s1','text':'Unsupported answer','sources':['../../outside']}),('edit-proposal','valid',{'v':1,'snapshot':'s1','sources':[],'ops':[{'op':'replaceText','target':'p2','text':'Review the record.'},{'op':'setList','target':'p2','kind':'number'}]}),('edit-proposal','invalid',{'v':1,'snapshot':'s1','sources':[],'ops':[{'op':'replaceText','target':'p2','text':'a\nb'}]}),('completion','valid',{'v':1,'snapshot':'s1','suffix':' and record the outcome.'}),('completion','invalid',{'v':1,'snapshot':'s1','suffix':'<w:p/>','code':'unexpected'}),('search','valid',{'v':1,'kind':'search','query':'approval exception','limit':6}),('search','invalid',{'v':1,'kind':'search','query':'approval','limit':7}),('read','valid',{'v':1,'kind':'read','chunkIds':['c1']}),('read','invalid',{'v':1,'kind':'read','chunkIds':['c1','c1']}),('skill-draft','valid',{'v':1,'kind':'skill-draft','content':'---\nname: writing-formatting\n---\n## Voice and terminology'}),('skill-draft','invalid',{'v':2,'kind':'skill-draft','content':'draft'}),('ws-messages','valid',{'v':1,'type':'hello','clientToken':'a'*64,'pluginVersion':'0.1.0'}),('ws-messages','invalid',{'v':1,'type':'hello','clientToken':'short','pluginVersion':'0.1.0'})]
for name,result,value in fixtures:(root/'fixtures'/f'{name}.{result}.json').write_text(json.dumps(value,indent=2)+'\n')
