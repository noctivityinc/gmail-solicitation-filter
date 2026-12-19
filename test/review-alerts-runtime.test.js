import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {runOnce} from '../src/runtime.js';
import {setup,atomicJSON,loadDomains} from '../src/storage.js';
import {processMessage} from '../src/filter.js';

const marker='synthetic-private-mail-field';
const channelId='C00000001';
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'review-worker-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const cfg=setup(path.join(dir,'config.json'));
 const tokenFile=path.join(dir,'slack-token');fs.writeFileSync(tokenFile,['xoxb','synthetic','worker'].join('-'),{mode:0o600});
 cfg.slack={tokenFile,channelId};
 const ids=['review','keep','route'];
 const mails=Object.fromEntries(ids.map(id=>[id,{
  id,labelIds:['INBOX','UNREAD'],internalDate:String(Date.now()+10000),raw:Buffer.from(`From: fixture@example.com\r\nMessage-ID: <${id}@example.com>\r\nSubject: Note\r\n\r\n${marker}`).toString('base64url'),
 }]));
 const gmail={users:{getProfile:async()=>({data:{emailAddress:'owner@example.com',historyId:'100'}}),history:{list:async()=>({data:{historyId:'103',history:[{messagesAdded:[...ids,'review'].map(id=>({message:{id}}))}]}})},labels:{list:async()=>({data:{labels:[{id:'sol',name:'Solicitations'}]}})},messages:{list:async()=>({data:{messages:[]}}),get:async({id,fields})=>({data:fields?Object.fromEntries(Object.entries(mails[id]).filter(([key])=>fields.split(',').includes(key))):mails[id]}),modify:async({id,requestBody})=>{mails[id].labelIds=mails[id].labelIds.filter(l=>!requestBody.removeLabelIds.includes(l)).concat(requestBody.addLabelIds);}}}};
 const printed=[],posts=[];
 const run=({apply=true,response={ok:true,channel:channelId}}={})=>runOnce(cfg,{
  gmail,apply,emit:event=>printed.push(event),
  process:id=>processMessage(id,{gmail,apply,loadWhitelist:()=>loadDomains(cfg.whitelistFile),score:async()=>({review:.70,keep:.6999,route:.85})[id]}),
  slackFetch:async(url,{body})=>{posts.push({url,body:JSON.parse(body)});return {ok:true,json:async()=>response};},
 });
 const read=file=>JSON.parse(fs.readFileSync(path.join(cfg.stateDir,file),'utf8'));
 const replay=()=>atomicJSON(path.join(cfg.stateDir,'apply.json'),read('baseline.json'));
 return {cfg,mails,printed,posts,run,read,replay};
}

test('real Gmail review branch posts once, while dry-run and high/lower score decisions never post',async t=>{
 const f=fixture(t);
 await f.run({apply:false});await f.run({apply:false});
 assert.deepEqual(f.posts,[]);assert.equal(f.printed.find(x=>x.id==='review').probability,.70);
 await f.run();await f.run();
 assert.equal(f.posts.length,1);
 assert.equal(f.posts[0].url,'https://slack.com/api/chat.postMessage');
 assert.match(f.posts[0].body.text,/score 70%; Gmail message ID: review$/);
 assert.doesNotMatch(JSON.stringify(f.posts),new RegExp(marker));
 assert.deepEqual(f.mails.review.labelIds,['INBOX','UNREAD']);
 assert.deepEqual(f.mails.route.labelIds,['UNREAD','sol']);
 assert.deepEqual(f.mails.keep.labelIds,['INBOX','UNREAD']);
 f.replay();await f.run();assert.equal(f.posts.length,1,'durable Slack success survives replay of Gmail checkpoint');
});

test('Slack failure is visibly sanitized and never stalls Gmail or records delivery',async t=>{
 const f=fixture(t);
 await f.run();await f.run({response:{ok:false,error:marker}});
 assert.equal(f.posts.length,1);
 const notice=f.printed.find(x=>x.event==='slack-review-alert-failed');
 assert.equal(notice?.id,'review');assert.doesNotMatch(JSON.stringify(notice),new RegExp(marker));
 assert.equal(f.read('apply.json').historyId,'103');
 assert.deepEqual(f.mails.route.labelIds,['UNREAD','sol']);
 await f.run();assert.equal(f.posts.length,1,'normal Gmail redelivery does not queue failed Slack');
 f.replay();await f.run();assert.equal(f.posts.length,2,'a Slack rejection never recorded delivery');
});

test('absent Slack config leaves apply decisions unchanged and never triggers an alert',async t=>{
 const f=fixture(t);delete f.cfg.slack;
 await f.run();await f.run();
 assert.deepEqual(f.posts,[]);
 assert.deepEqual(f.printed.map(x=>x.action),['review','keep','routed']);
});
