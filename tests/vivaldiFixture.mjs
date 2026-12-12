import {spawn} from 'node:child_process';
import {readFileSync, writeFileSync, existsSync, unlinkSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import http from 'node:http';

if (!existsSync('/run/.containerenv')) throw Error('Run this fixture inside the isolated test container.');
if (existsSync('/tmp/vivaldi-profile/DevToolsActivePort')) unlinkSync('/tmp/vivaldi-profile/DevToolsActivePort');

const evidence = process.env.OK_MIXER_TEST_EVIDENCE || '/evidence';
const titles = ['Amber silent tab', 'Cobalt silent tab'];
const server = http.createServer((req, res) => {
  if (req.url === '/silence.wav') {
    res.setHeader('Content-Type', 'audio/wav');
    res.end(readFileSync('/tmp/silence.wav'));
  } else {
    const title = titles[req.url.includes('cobalt') ? 1 : 0];
    res.setHeader('Content-Type', 'text/html');
    res.end(`<title>${title}</title><h1>${title}</h1>`);
  }
});
server.listen(8765, '127.0.0.1');
const browser = spawn('/opt/vivaldi/vivaldi-bin', [
  '--ozone-platform=headless', '--no-sandbox', '--disable-gpu',
  '--disable-background-networking', '--no-first-run', '--no-default-browser-check',
  '--remote-debugging-port=0', '--autoplay-policy=no-user-gesture-required',
  '--user-data-dir=/tmp/vivaldi-profile', 'about:blank'], {stdio:'inherit'});
let port;
for (let i=0;i<80;i++) {
  try { port = readFileSync('/tmp/vivaldi-profile/DevToolsActivePort', 'utf8').split('\n')[0]; break; }
  catch { await delay(250); }
}
const info = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
const socket = new WebSocket(info.webSocketDebuggerUrl);
await new Promise(resolve => socket.onopen=resolve);
let seq=0;
const pending = new Map();
socket.onmessage = e => {
  const msg=JSON.parse(e.data);
  if (msg.id) { pending.get(msg.id)?.(msg); pending.delete(msg.id); }
};
async function call(method, params={}, sessionId) {
  const id=++seq;
  const result=new Promise(resolve => pending.set(id, resolve));
  socket.send(JSON.stringify({id,method,params,sessionId}));
  const msg=await Promise.race([result,delay(10000).then(()=>{throw Error(method);})]);
  if(msg.error) throw Error(JSON.stringify(msg.error));
  return msg.result;
}
const sessions=[];
for (const [i, slug] of ['amber','cobalt'].entries()) {
  const {targetId}=await call('Target.createTarget',{url:'about:blank'});
  const {sessionId}=await call('Target.attachToTarget',{targetId,flatten:true});
  sessions.push(sessionId);
  await call('Page.navigate',{url:`http://127.0.0.1:8765/${slug}`},sessionId);
  await delay(500);
  const result=await call('Runtime.evaluate',{expression:
    `globalThis.ctx=new AudioContext(); globalThis.osc=ctx.createOscillator(); globalThis.gain=ctx.createGain(); gain.gain.value=0; osc.connect(gain).connect(ctx.destination); osc.start(); ctx.resume(); ({title:document.title,state:ctx.state})`,returnByValue:true},sessionId);
  console.log('WEB AUDIO',titles[i],JSON.stringify(result));
}
writeFileSync(`${evidence}/browser-ready.json`,JSON.stringify({version:info.Browser,titles}));
let media=false;
const exited=new Promise(resolve=>browser.on('exit',resolve));
while (!existsSync('/tmp/quit-browser')) {
  if (!media && existsSync('/tmp/media-phase')) {
    for(const [i,sessionId] of sessions.entries()) {
      const result=await call('Runtime.evaluate',{expression:
        `ctx.close(); globalThis.audio=new Audio('/silence.wav'); audio.loop=true; globalThis.playError=null; navigator.mediaSession.metadata=new MediaMetadata({title:'Declared track ${i+1}',artist:'Silent artist',album:'Silent album'}); audio.play().catch(error=>playError=String(error)); ({title:document.title,track:navigator.mediaSession.metadata.title})`,returnByValue:true},sessionId);
      console.log('HTML AUDIO',JSON.stringify(result));
    }
    await delay(2000);
    for (const sessionId of sessions) console.log('HTML STATUS',JSON.stringify(await call('Runtime.evaluate',{
      expression:'({paused:audio.paused,readyState:audio.readyState,networkState:audio.networkState,currentTime:audio.currentTime,error:playError,code:audio.error?.code})',returnByValue:true},sessionId)));
    media=true;
    writeFileSync(`${evidence}/media-ready`,'ready');
  }
  if (media && existsSync('/tmp/webaudio-phase')) {
    for(const sessionId of sessions) await call('Runtime.evaluate',{expression:
      `audio.pause(); globalThis.ctx=new AudioContext(); globalThis.osc=ctx.createOscillator(); globalThis.gain=ctx.createGain(); gain.gain.value=0; osc.connect(gain).connect(ctx.destination); osc.start(); ctx.resume(); ctx.state`,returnByValue:true},sessionId);
    media=false;
    writeFileSync(`${evidence}/webaudio-restored`,'ready');
  }
  await delay(500);
}
socket.send(JSON.stringify({id:++seq,method:'Browser.close'}));
await exited;
socket.close();
server.close();
console.log('FULL BROWSER EXIT');
