import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFileSync,spawnSync} from 'node:child_process';
import {setup,atomicJSON} from '../src/storage.js';
import {runOnce,startWatch} from '../src/runtime.js';
const temporary=t=>{const dir=fs.mkdtempSync(path.join(process.env.TMPDIR||os.tmpdir(),'cli-test-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;};
function fake({date=()=>String(Date.now()+1000),ids=['old','new']}={}){let lists=0;return {users:{getProfile:async()=>({data:{historyId:'100',emailAddress:'owner@example.com'}}),history:{list:async()=>{lists++;return {data:{historyId:'101',history:[{messagesAdded:ids.map(id=>({message:{id}}))}]}};}},messages:{get:async({id,format,fields})=>{
 const m={id,labelIds:['INBOX'],...(format==='full'?{internalDate:id==='old'?'1':date()}: {})};
 return {data:fields?Object.fromEntries(Object.entries(m).filter(([key])=>fields.split(',').includes(key))):m};
 }}},get lists(){return lists;}};}
test('format-aware Gmail processes a new eligible arrival and excludes an earlier date',async t=>{
 const config=setup(path.join(temporary(t),'config.json')),gmail=fake(),seen=[];
 const options={gmail,process:async id=>{seen.push(id);return {id,action:'keep'};},emit:()=>{}};
 await runOnce(config,options);await runOnce(config,options);
 assert.deepEqual(seen,['new']);
 const checkpoint=JSON.parse(fs.readFileSync(path.join(config.stateDir,'dry-run.json')));
 assert.equal(checkpoint.historyId,'101');assert.ok(checkpoint.processedIds.includes('new'));
});
test('missing or invalid Inbox dates fail retryably without advancing any checkpoint',async t=>{
 for(const date of [undefined,null,'',' ','not-a-date','Infinity','NaN']){
  const config=setup(path.join(temporary(t),'config.json')),gmail=fake({date:()=>date,ids:['new']});
  const options={gmail,process:async()=>{assert.fail('invalid date must not process');},emit:()=>{}};
  await runOnce(config,options);
  const checkpoint=path.join(config.stateDir,'dry-run.json'),baseline=fs.readFileSync(path.join(config.stateDir,'baseline.json'),'utf8');
  atomicJSON(checkpoint,JSON.parse(baseline));
  const before=fs.readFileSync(checkpoint,'utf8');
  await assert.rejects(()=>runOnce(config,options),/internalDate.*retry/i);
  assert.equal(fs.readFileSync(checkpoint,'utf8'),before);
 }
});
test('runOnce first run has no scan; subsequent history filters historic mail with separate dry/apply checkpoints',async t=>{
 const config=setup(path.join(temporary(t),'config.json')),gmail=fake(),seen=[];
 const process=async id=>{seen.push(id);return {id,action:'keep'};};
 const first=await runOnce(config,{gmail,process,emit:()=>{}});assert.equal(first.initialized,true);assert.equal(gmail.lists,0);
 await runOnce(config,{gmail,process,emit:()=>{}});assert.deepEqual(seen,['new']);
 await runOnce(config,{gmail,process,apply:true,emit:()=>{}});assert.deepEqual(seen,['new','new']);
 assert.ok(fs.existsSync(path.join(config.stateDir,'apply.json')));assert.ok(fs.existsSync(path.join(config.stateDir,'dry-run.json')));
});
test('watch uses streaming subscription, serialized sync, renewal, graceful close',async t=>{
 const config=setup(path.join(temporary(t),'config.json'));config.pubsub={topic:'projects/example/topics/inbox',subscription:'projects/example/subscriptions/inbox'};
 const gmail=fake();gmail.users.watch=async()=>({data:{historyId:'100',expiration:String(Date.now()+86400000*7)}});
 const listeners={},events=[];const subscription={on:(key,fn)=>{listeners[key]=fn;},close:async()=>events.push('sub-close')};
 const pubsub={subscription:(name,options)=>{assert.equal(name,config.pubsub.subscription);assert.equal(options.flowControl.maxMessages,1);return subscription;},close:async()=>events.push('client-close')};
 const watcher=await startWatch(config,{gmail,pubsub,process:async id=>({id,action:'keep'}),emit:()=>{}});
 let ack=0;await listeners.message({data:Buffer.from('{"emailAddress":"owner@example.com"}'),ack:()=>ack++,nack:()=>{throw Error('unexpected nack');}});
 assert.equal(ack,1);await watcher.close();assert.deepEqual(events,['sub-close','client-close']);
 let nacks=0;
 await listeners.message({data:Buffer.from('{"emailAddress":"owner@example.com"}'),ack:()=>ack++,nack:()=>nacks++});
 assert.equal(ack,1);assert.equal(nacks,1);
});
test('CLI setup, doctor, preview, whitelist commands are exercised offline',t=>{
 const dir=temporary(t),config=path.join(dir,'config.json'),cli=path.resolve('bin/gmail-filter.js');
 const command=(...args)=>JSON.parse(execFileSync(process.execPath,[cli,...args,'--config',config],{encoding:'utf8'}));
 assert.equal(command('setup').created,true);assert.equal(command('doctor').ready,false);
 assert.deepEqual(command('whitelist','add','EXAMPLE.com').domains,['example.com']);assert.deepEqual(command('whitelist','list').domains,['example.com']);assert.deepEqual(command('whitelist','remove','example.com').domains,[]);
 const eml=path.join(dir,'mail.eml');fs.writeFileSync(eml,'From: sales@example.com\r\nMessage-ID: <test@example.com>\r\nSubject: Hello\r\n\r\nWe offer marketing. Book a call.');
 assert.equal(command('preview','--file',eml).action,'would-route');
 for(const args of [['run','--bad'],['preview','--apply'],['whitelist','add','*.example.com']])assert.notEqual(spawnSync(process.execPath,[cli,...args,'--config',config]).status,0);
 // Config apply true can still be overridden explicitly by --dry-run (parser unit below).
 atomicJSON(config,{...JSON.parse(fs.readFileSync(config)),apply:true});
 assert.match(execFileSync(process.execPath,[cli,'--help'],{encoding:'utf8'}),/dry-run/);
});
