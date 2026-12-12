import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';

const context = vm.createContext({TextDecoder, Uint8Array,
  Gio: {}, GLib: {find_program_in_path:()=> '/usr/bin/pactl', file_get_contents:()=>[true,new TextEncoder().encode('machine')],
    get_user_runtime_dir:()=>'/run/user/1', get_host_name:()=> 'host', get_user_name:()=> 'user',
    timeout_add:()=> 1, Source:{remove:()=>{}}}});
vm.runInContext(readFileSync(new URL('../src/pactlIdentity.js',import.meta.url),'utf8')
  .replace(/^import .*;\n/gm,'').replace(/^export /gm,'')+'\nglobalThis.PactlIdentity = PactlIdentity;',context);
const {processIdentities,PactlIdentity} = context;
const local = {runtime:'/run/user/1',host:'host',user:'user',machine:'machine'};
const info = {server_string:'unix:/run/user/1/pulse/native',server_name:'Pulse',cookie:'cookie',host_name:'host',user_name:'user'};
const input = (index=4, overrides={}) => ({index,properties:{
  'application.process.id':'12','application.process.binary':'vivaldi-bin',
  'application.process.host':'host','application.process.user':'user',
  'application.process.machine_id':'machine','application.name':'Vivaldi','media.name':'Playback',...overrides}});

test('automatically uses the executable found on PATH without an environment opt-in',async()=>{
  const calls=[];
  const client=new PactlIdentity(()=>{},async(args,pending,program)=>{
    calls.push(program);
    return args[0]==='list'?[input()]:info;
  });
  await client.refresh();
  assert.equal(client.identities.size,1);
  assert.deepEqual(calls,Array(3).fill('/usr/bin/pactl'));
  client.destroy();
});
test('missing executable retains baseline without reads or a timer',async()=>{
  const find=context.GLib.find_program_in_path;
  context.GLib.find_program_in_path=()=>null;
  let client;
  try {
    client=new PactlIdentity(()=>assert.fail('unexpected change'),()=>assert.fail('unexpected command'));
  } finally { context.GLib.find_program_in_path=find; }
  await client.refresh();
  assert.equal(client._timer,0);
  assert.equal(client.identities.size,0);
  client.destroy();
});

test('only a shared process in the same local server context groups',()=>{
  const ids=processIdentities([input(),input(8)],info,local);
  assert.equal(ids.size,2);
  assert.equal(ids.get(4).key,ids.get(8).key);
  for(const override of [{'application.process.id':'13'}, {'application.process.binary':'other'}])
    assert.notEqual(ids.get(4).key,processIdentities([input(4,override)],info,local).get(4).key);
  assert.notEqual(ids.get(4).key,processIdentities([input()],{...info,cookie:'other'},local).get(4).key);
});
test('missing identity, remote context, duplicate indexes and unusable JSON stay separate',()=>{
  for(const field of ['application.process.id','application.process.binary','application.process.host','application.process.user','application.process.machine_id'])
    assert.equal(processIdentities([input(4,{[field]:''})],info,local).size,0);
  for(const override of [{server_string:'tcp:host'}, {host_name:'other'}, {user_name:'other'}, {cookie:''}])
    assert.equal(processIdentities([input()],{...info,...override},local).size,0);
  for(const data of [null,{},[input(),input()],[{index:'4',properties:input().properties}]])
    assert.equal(processIdentities(data,info,local).size,0);
});
test('async snapshot rejects changing servers, read failures, invalidation and disable',async()=>{
  let changed=0;
  const responses=[info,[input()],info];
  const client=new PactlIdentity(()=>changed++,async()=>responses.shift());
  await client.refresh();
  assert.equal(client.identities.size,1);
  client._read=async()=>{throw Error('missing CLI or invalid JSON or timeout');};
  await client.refresh();
  assert.equal(client.identities.size,0);
  const changing=[info,[input()],{...info,cookie:'new'}];
  client._read=async()=>changing.shift();
  await client.refresh();
  assert.equal(client.identities.size,0);
  let release;
  client._read=()=>new Promise(resolve=>release=resolve);
  const running=client.refresh();
  client.invalidate();
  client.destroy();
  client._read=async args=>args[0]==='list'?[input()]:info;
  release(info);
  await running;
  assert.equal(client.identities.size,0);
  assert.equal(changed,4);
});
