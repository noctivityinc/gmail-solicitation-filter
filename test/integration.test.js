import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {runOnce,startWatch} from '../src/runtime.js';
import {setup,atomicJSON} from '../src/storage.js';
import {parseArgs} from '../bin/gmail-filter.js';
import {processMessage} from '../src/filter.js';
const tmp=t=>{const dir=fs.mkdtempSync(path.join(process.env.TMPDIR||os.tmpdir(),'integration-test-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;};
test('CLI --dry-run overrides --apply, rejects malformed options',()=>{
 const a=parseArgs(['watch','--apply','--dry-run']);assert.equal(a.dryRun,true);
 for(const args of [['run','--config'],['run','--config','/one','--config','/two'],['doctor','--apply'],['whitelist','list','unexpected']])assert.throws(()=>parseArgs(args));
});
test('full offline runtime to Gmail label mutation, checkpoint persistence and duplicate replay',async t=>{
 const c=setup(path.join(tmp(t),'config.json'));const modifications=[],output=[];let now=Date.now()+10000;
 const mails={pitch:{id:'pitch',internalDate:String(now),labelIds:['INBOX','UNREAD','STARRED'],raw:fs.readFileSync('examples/pitch.eml').toString('base64url')},customer:{id:'customer',internalDate:String(now),labelIds:['INBOX','UNREAD'],raw:fs.readFileSync('examples/customer.eml').toString('base64url')}};
 const gmail={users:{getProfile:async()=>({data:{emailAddress:'owner@example.com',historyId:'100'}}),history:{list:async()=>({data:{historyId:'102',history:[{messagesAdded:[{message:{id:'pitch'}},{message:{id:'customer'}},{message:{id:'pitch'}}]}]}})},labels:{list:async()=>({data:{labels:[{id:'sol',name:'Solicitations'}]}})},messages:{list:async()=>({data:{messages:[]}}),get:async({id})=>({data:mails[id]}),modify:async({id,requestBody})=>{modifications.push(requestBody);mails[id].labelIds=mails[id].labelIds.filter(l=>!requestBody.removeLabelIds.includes(l)).concat(requestBody.addLabelIds);return {data:mails[id]};}}}};
 await runOnce(c,{gmail,emit:x=>output.push(x)}); // establish baseline, no network beyond fake profile
 await runOnce(c,{gmail,emit:x=>output.push(x)});assert.equal(modifications.length,0);assert.equal(output[0].action,'would-route');
 await runOnce(c,{gmail,apply:true,emit:x=>output.push(x)});assert.equal(modifications.length,1);assert.deepEqual(mails.pitch.labelIds,['UNREAD','STARRED','sol']);assert.deepEqual(mails.customer.labelIds,['INBOX','UNREAD']);
 await runOnce(c,{gmail,apply:true,emit:x=>output.push(x)});assert.equal(modifications.length,1);
 const state=JSON.parse(fs.readFileSync(path.join(c.stateDir,'apply.json')));assert.equal(state.historyId,'102');assert.deepEqual(state.processedIds.sort(),['customer','pitch']);
});
test('actual Gmail SENT current message is never classified or mutated',async()=>{
 const gmail={users:{messages:{get:async()=>({data:{labelIds:['INBOX','SENT'],raw:Buffer.from('From: owner@example.com\r\nMessage-ID: <self@example.com>\r\n\r\nWe offer marketing. Book a call.').toString('base64url')}})}}};
 assert.equal((await processMessage('self',{gmail,loadWhitelist:()=>[]})).reason,'sent-message');
});
test('watch rejects public-readable Pub/Sub key before connecting',async t=>{
 const c=setup(path.join(tmp(t),'config.json'));const key=path.join(path.dirname(c.tokenFile),'pubsub-key.json');atomicJSON(key,{type:'service_account'});fs.chmodSync(key,0o644);
 c.pubsub={topic:'projects/example/topics/inbox',subscription:'projects/example/subscriptions/inbox',keyFile:key};
 await assert.rejects(()=>startWatch(c,{gmail:{}}),/Sensitive file/);
});
