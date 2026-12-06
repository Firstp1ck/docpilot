// Milestone 0 diagnostic plugin. Never installed into the user's real profile.
declare const Asc: any;
declare const Api: any;
let socket: WebSocket;
let authenticated=false;
let pair: { port: number; clientToken: string; serverToken: string };
function report(type:string, payload:unknown={}) {
  if(authenticated && socket.readyState===WebSocket.OPEN) socket.send(JSON.stringify({v:1,type,payload}));
}
function command(name:string) {
  if(name==='snapshot') Asc.plugin.callCommand(function(){
    try {
      const doc=Api.GetDocument();
      const paragraphs=doc.GetAllParagraphs();
      return {filename:Api.GetFullName(),paragraphs:paragraphs.map(function(p:any){return {id:p.GetParaId(),internalId:p.GetInternalId(),text:p.GetText(),hasRange:typeof p.GetRange==='function'};}),track:doc.IsTrackRevisions(), methods:{getRange:typeof doc.GetRangeBySelect,save:typeof doc.Save,undo:typeof doc.Undo}};
    } catch(e:any){return {error:String(e),stack:e.stack};}
  },false,false,(value:unknown)=>report('snapshot',value));
  else if(name==='export') {
    const start=Date.now();
    Asc.plugin.executeMethod('GetFileToDownload',['docx'],async (value:any)=>{
      report('export-result',{type:typeof value,value:typeof value==='string'?value.slice(0,500):value,elapsed:Date.now()-start});
      if(typeof value==='string' && /^(blob:|data:|file:)/.test(value)) {
        try {const response=await fetch(value); const bytes=new Uint8Array(await response.arrayBuffer()); report('export-bytes',{size:bytes.length,head:Array.from(bytes.slice(0,8))});}catch(e){report('export-fetch-error',String(e));}
      }
    });
  } else if(name==='capabilities') Asc.plugin.callCommand(function(){
    const doc=Api.GetDocument();const p=doc.GetElement(0);
    return {filename:Api.GetFullName(),p:Object.getOwnPropertyNames(Object.getPrototypeOf(p)),doc:Object.getOwnPropertyNames(Object.getPrototypeOf(doc))};
  },false,false,(value:unknown)=>report('capabilities',value));
}
Asc.plugin.init = function(){
  const xhr=new XMLHttpRequest();xhr.open('GET','./pairing.json');
  xhr.onload=()=>{try{
    pair=JSON.parse(xhr.responseText);
    socket=new WebSocket('ws://127.0.0.1:'+pair.port+'/ws');
    socket.onopen=()=>socket.send(JSON.stringify({v:1,type:'hello',clientToken:pair.clientToken,pluginVersion:'0.1.0'}));
    socket.onmessage=event=>{
      const message=JSON.parse(event.data);
      if(!authenticated){if(message.type!=='welcome'||message.serverToken!==pair.serverToken){socket.close();return;}authenticated=true;report('loaded',{origin:location.origin});command('snapshot');return;}
      if(message.type==='probe') command(message.command);
    };
  }catch(e){document.getElementById('status')!.textContent=String(e);}};xhr.send();
  Asc.plugin.createInputHelper();Asc.plugin.getInputHelper().createWindow();
};
Asc.plugin.event_onInputHelperInput = function(data:any){
  report('input-event',data);
};
Asc.plugin.event_onInputHelperClear = function(){ report('input-clear'); };
Asc.plugin.button = function(){Asc.plugin.executeCommand('close','');};
