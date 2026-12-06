import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, copyFile, cp, chmod } from 'node:fs/promises';
import { openSync, closeSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { WebSocketServer } from 'ws';
const argument=(name,fallback)=>{const i=process.argv.indexOf(name);return i<0?fallback:process.argv[i+1];};
const testCase=argument('--case','qualification');
const fixture=argument('--fixture','memo');
if(!['qualification','native-save','native-discard'].includes(testCase))throw new Error('Supported --case: qualification, native-save, native-discard');
if(!['memo','vendor-empty','human-review','duplicate-paragraphs','nested-numbering','merged-table','header-footer'].includes(fixture))throw new Error('Unknown --fixture');
const repo=path.resolve(import.meta.dirname,'../..');
const root=await mkdtemp(path.join(process.env.TMPDIR || '/mnt/SSD_NVME_4TB/Development/Build/tmp','docpilot-host-'));
await chmod(root,0o700);
const home=path.join(root,'home');
for(const dir of [home,'data','config','cache','runtime']) await mkdir(path.isAbsolute(dir)?dir:path.join(root,dir),{recursive:true,mode:0o700});
const display=':'+String(220+crypto.randomInt(0,500));
const env={...process.env,HOME:home,XDG_DATA_HOME:path.join(root,'data'),XDG_CONFIG_HOME:path.join(root,'config'),XDG_CACHE_HOME:path.join(root,'cache'),XDG_RUNTIME_DIR:path.join(root,'runtime'),DISPLAY:display,XAUTHORITY:path.join(root,'Xauthority'),QT_QPA_PLATFORM:'xcb',LANG:'en_US.UTF-8'};
delete env.WAYLAND_DISPLAY; delete env.DBUS_SESSION_BUS_ADDRESS; delete env.SESSION_MANAGER;
const children=[];const events=[];let connected;
const report={root,display,host:'/usr/bin/desktopeditors',testCase,fixture,events,assertions:[],status:'running'};
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function run(cmd,args){return execFileSync(cmd,args,{env,encoding:'utf8',timeout:15000,stdio:['ignore','pipe','pipe']});}
function start(cmd,args,name){const fd=openSync(path.join(root,name+'.log'),'w');const p=spawn(cmd,args,{env,detached:true,stdio:['ignore',fd,fd]});closeSync(fd);children.push(p);return p;}
async function waitFor(test,seconds,label){const end=Date.now()+seconds*1000;while(Date.now()<end){const result=test();if(result)return result;await delay(100);}throw new Error('Timeout: '+label);}
function check(ok,label){report.assertions.push({label,passed:!!ok});if(!ok)throw new Error(label);}
let server;
try {
  run('python3',[path.join(repo,'tests/fixtures/generate.py'),path.join(root,'fixtures')]);
  const working=path.join(root,'docpilot-test-session-memo.docx');
  const original=fixture==='vendor-empty'?'/opt/onlyoffice/desktopeditors/converter/empty/en-US/new.docx':path.join(root,'fixtures',fixture+'.docx');
  await copyFile(original,working);
  report.sourceHash=crypto.createHash('sha256').update(await readFile(working)).digest('hex');
  const pluginDir=path.join(env.XDG_DATA_HOME,'onlyoffice/desktopeditors/data/sdkjs-plugins/{D0C91070-5EED-4000-8000-000000000001}');
  await cp(path.join(repo,'plugins/docpilot/dist'),pluginDir,{recursive:true});
  server=new WebSocketServer({host:'127.0.0.1',port:0,path:'/ws',maxPayload:256*1024});
  await new Promise(resolve=>server.once('listening',resolve));
  const pair={port:server.address().port,clientToken:crypto.randomBytes(32).toString('hex'),serverToken:crypto.randomBytes(32).toString('hex')};
  await writeFile(path.join(pluginDir,'pairing.json'),JSON.stringify(pair),{mode:0o600});
  server.on('connection',(ws)=>{
    ws.on('close',(code)=>events.push({v:1,type:'socket-close',code,time:Date.now()}));
    let authed=false;
    ws.on('message',bytes=>{
      const message=JSON.parse(bytes.toString());
      if(!authed){if(message.type!=='hello'||message.clientToken!==pair.clientToken){ws.close(1008);return;}authed=true;ws.send(JSON.stringify({v:1,type:'welcome',serverToken:pair.serverToken}));connected=ws;return;}
      events.push({...message,time:Date.now()});
      console.log('HOST EVENT',message.type,JSON.stringify(message.payload ?? {}).slice(0,1000));
    });
  });
  await writeFile(env.XAUTHORITY,'',{mode:0o600});
  run('xauth',['-f',env.XAUTHORITY,'add',display,'.',crypto.randomBytes(16).toString('hex')]);
  start('Xvnc',[display,'-geometry','1440x1000','-depth','24','-localhost','-SecurityTypes','None','-rfbport','-1','-rfbunixpath',path.join(root,'vnc.sock'),'-nolisten','tcp','-auth',env.XAUTHORITY],'xvnc');
  await waitFor(()=>{try{return run('xdpyinfo',[]).includes('dimensions:');}catch{return false;}},10,'private Xvnc ready');
  start('dbus-run-session',['--','/usr/bin/desktopeditors','--single-window-app',working],'editor');
  await delay(5000);
  run('magick',['import','-window','root',path.join(root,'00-before-search.png')]);
  report.windowTree=run('xwininfo',['-root','-tree']);
  const window=await waitFor(()=>{try{return run('xdotool',['search','--onlyvisible','--name','ONLYOFFICE|docpilot-test-session']).trim().split('\n')[0];}catch{return '';}},20,'editor window');
  run('xdotool',['windowsize',window,'1440','1000']);run('xdotool',['windowmove',window,'0','0']);run('xdotool',['windowfocus','--sync',window]);
  await delay(5000);
  run('magick',['import','-window','root',path.join(root,'01-open.png')]);
  // The installed background variation starts after the host opens the document.
  try{await waitFor(()=>connected,35,'authenticated plugin connection');}
  catch(error){run('magick',['import','-window','root',path.join(root,'02-no-connection.png')]);throw error;}
  check(events.some(e=>e.type==='loaded'),'Plugin loaded and mutually authenticated over loopback');
  const snap=await waitFor(()=>events.find(e=>e.type==='snapshot'),10,'snapshot');
  check(!snap.payload.error,'Snapshot API succeeds');
  check(snap.payload.filename.includes('docpilot-test-session-memo'),'GetFullName identifies managed working document');
  connected.send(JSON.stringify({type:'probe',command:'capabilities'}));
  await waitFor(()=>events.find(e=>e.type==='capabilities'),10,'command capabilities');
  if(testCase==='native-save'||testCase==='native-discard') {
    const marker='DOC PILOT FINAL UNSAVED 7319';
    run('xdotool',['mousemove','600','350','click','1']);
    run('xdotool',['key','--clearmodifiers','ctrl+End']);
    run('xdotool',['type','--clearmodifiers','--delay','20',marker]);
    await delay(600);
    run('magick',['import','-window','root',path.join(root,'04-unsaved-marker.png')]);
    connected.send(JSON.stringify({type:'probe',command:'snapshot'}));
    await delay(300);
    const received=events.filter(e=>e.type==='snapshot').at(-1);
    check(received.payload.paragraphs.some(p=>p.text.includes(marker)),'Final keystroke exists in live editor');
    if(testCase==='native-save')run('xdotool',['key','--clearmodifiers','ctrl+s']);
    await delay(800);
    run('xdotool',['key','--clearmodifiers','ctrl+w']);
    await delay(800);
    run('magick',['import','-window','root',path.join(root,'05-close-result.png')]);
    if(testCase==='native-discard'){
      // Native ONLYOFFICE save/discard prompt: the No button is inspected in this capture.
      run('xdotool',['key','--clearmodifiers','Right','Return']);
      await delay(600);
      run('magick',['import','-window','root',path.join(root,'06-discard-result.png')]);
    }
    report.nativeSavedMarker=run('python3',['-c','import sys,zipfile; print("DOC PILOT FINAL UNSAVED 7319" in zipfile.ZipFile(sys.argv[1]).read("word/document.xml").decode())',working]).trim()==='True';
    check(report.nativeSavedMarker===(testCase==='native-save'),'Native saved bytes distinguish save from discard');
    report.status='probe-complete';
    report.qualification='Native UI smoke only; no verified plugin save/close acknowledgement';
  } else {
  connected.send(JSON.stringify({type:'probe',command:'export'}));
  try{await waitFor(()=>events.find(e=>e.type==='export-result'),20,'current document export acknowledgement');}
  catch(error){report.exportTimeout=String(error);}
  run('magick',['import','-window','root',path.join(root,'03-probe.png')]);
  report.status=report.exportTimeout?'blocked':'probe-complete';
  report.qualification=report.exportTimeout?'GetFileToDownload failed: no current DOCX export acknowledgement':'Export callback observed; remaining host gates are not yet implemented';
  }
  report.originalUnchanged=crypto.createHash('sha256').update(await readFile(original)).digest('hex')===report.sourceHash;
  check(report.originalUnchanged,'Source bytes remain unchanged');
  console.log('HOST EVIDENCE',root);
  if(report.status==='blocked')process.exitCode=1;
} catch(error){report.status='failed';report.error=String(error);console.error(error);process.exitCode=1;}
finally {
  for(const child of children.reverse()){try{process.kill(-child.pid,'SIGTERM');}catch{}}
  await delay(500);
  for(const child of children){try{process.kill(-child.pid,'SIGKILL');}catch{}}
  if(server){for(const client of server.clients)client.terminate();await new Promise(resolve=>server.close(resolve));}
  await writeFile(path.join(root,'report.json'),JSON.stringify(report,null,2));
  console.log('HOST REPORT',path.join(root,'report.json'));
}
