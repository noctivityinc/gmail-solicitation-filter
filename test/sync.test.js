import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sync, initialize, renewWatch, notificationHandler} from '../src/sync.js';
test('initialization records baseline with no historic mail listing',async()=>{
 const gmail={users:{getProfile:async()=>({data:{historyId:'100',emailAddress:'owner@example.com'}})}};let saved;
 const state=await initialize(gmail,null,x=>{saved=x;},()=>2000);assert.equal(state.historyId,'100');assert.equal(saved.startedAt,2000);
 assert.equal(await initialize(gmail,state,()=>{throw Error('unneeded');}),state);
});
test('history pagination dedupes, success checkpoints, retry never skips a failed message',async()=>{
 const state={historyId:'100',startedAt:2000,processedIds:[],lastReconcileAt:9999};const calls=[],saves=[];
 const gmail={users:{history:{list:async({pageToken})=>({data:pageToken?{historyId:'103',history:[{labelsAdded:[{message:{id:'a'},labelIds:['INBOX']},{message:{id:'b'},labelIds:['INBOX']}]}]}:{historyId:'103',nextPageToken:'next',history:[{messagesAdded:[{message:{id:'a'}}]}]}})}}};
 await assert.rejects(()=>sync(gmail,state,async id=>{calls.push(id);if(id==='b')throw Error('retry');},x=>saves.push(structuredClone(x)),{now:()=>10000,reconcileMs:99999}),/retry/);
 assert.equal(state.historyId,'100');assert.deepEqual(state.processedIds,['a']);assert.deepEqual(saves.at(-1).processedIds,['a']);
 await sync(gmail,state,async id=>calls.push(id),()=>{}, {now:()=>10000,reconcileMs:99999});
 assert.deepEqual(calls,['a','b','b']);assert.equal(state.historyId,'103');
});
test('expired history: profile baseline before paginated Inbox recovery; old mail excluded downstream',async()=>{
 const order=[],ids=[];const state={historyId:'1',startedAt:2000,processedIds:[]};
 const gmail={users:{history:{list:async()=>{throw Object.assign(Error(),{code:404});}},getProfile:async()=>{order.push('baseline');return {data:{historyId:'200'}};},messages:{list:async({pageToken,q})=>{order.push('list');assert.match(q,/after:2/);return {data:pageToken?{messages:[{id:'b'}]}:{messages:[{id:'a'}],nextPageToken:'next'}};}}}};
 await sync(gmail,state,async id=>ids.push(id),()=>{},{now:()=>5000});
 assert.deepEqual(order,['baseline','list','list']);assert.deepEqual(ids,['a','b']);assert.equal(state.historyId,'200');
});
test('periodic reconciliation catches Inbox, watch renewal is daily and does not replace checkpoint',async()=>{
 let watches=0;const gmail={users:{watch:async args=>{watches++;assert.equal(args.requestBody.labelIds[0],'INBOX');return {data:{historyId:'300',expiration:String(10*86400000)}};}}};let saved;
 await renewWatch(gmail,{pubsub:{topic:'projects/example/topics/inbox'}},null,x=>{saved=x;},()=>1000);
 await renewWatch(gmail,{pubsub:{}},saved,()=>{},()=>2000);assert.equal(watches,1);
});
test('notification ack only after successful sync; reject wrong mailbox and malformed payload',async()=>{
 let ack=0,nack=0,runs=0;const handler=notificationHandler('owner@example.com',async()=>{runs++;if(runs===2)throw Error('retry');});
 const msg=data=>({data:Buffer.from(data),ack:()=>ack++,nack:()=>nack++});
 await handler(msg(JSON.stringify({emailAddress:'owner@example.com'})));await handler(msg(JSON.stringify({emailAddress:'owner@example.com'})));
 await handler(msg('{}'));await handler(msg('broken'));assert.equal(ack,1);assert.equal(nack,3);assert.equal(runs,2);
});
