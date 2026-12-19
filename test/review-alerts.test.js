import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const channelId='C00000001';
const token=['xoxb','fictional','fixture'].join('-');
const privacyMarker='Never print this provider response';
const json=body=>({ok:true,json:async()=>body});
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'review-alerts-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const tokenFile=path.join(dir,'token');fs.writeFileSync(tokenFile,token+'\n',{mode:0o600});
 return {channelId,tokenFile};
}
const alerts=()=>import('../src/review-alerts.js');

test('auth preflight checks the bot without a write or returning workspace identity',async t=>{
 const {verifySlackDestination}=await alerts(),cfg=fixture(t);
 let calls=0;
 const result=await verifySlackDestination(cfg,{fetch:async(url,req)=>{
  calls++;assert.equal(url,'https://slack.com/api/auth.test');assert.equal(req.method,'POST');
  assert.equal(req.redirect,'error');assert.ok(req.signal instanceof AbortSignal);
  assert.equal(req.headers.Authorization,'Bearer '+token);assert.equal(req.body,undefined);
  return json({ok:true,user:privacyMarker,team:privacyMarker});
 }});
 assert.equal(calls,1);
 assert.deepEqual(result,{authenticated:true,channelId,postingVerified:false});
});

test('the test post requires explicit approval and contains no Gmail data',async t=>{
 const {postSlackTest}=await alerts(),cfg=fixture(t),posts=[];
 const fetch=async(url,req)=>{posts.push(JSON.parse(req.body));assert.equal(url,'https://slack.com/api/chat.postMessage');return json({ok:true,channel:channelId});};
 await assert.rejects(()=>postSlackTest(cfg,{approved:'yes',fetch}),/explicit approval/i);
 assert.deepEqual(posts,[]);
 assert.deepEqual(await postSlackTest(cfg,{approved:true,fetch}),{posted:true,channelId});
 assert.deepEqual(posts,[{channel:channelId,text:'Gmail solicitation filter: test review alert. No email was processed.',mrkdwn:false,unfurl_links:false,unfurl_media:false}]);
});

test('review posts allow only a review score and safe Gmail ID',async t=>{
 const {postReviewAlert}=await alerts(),cfg=fixture(t),posts=[];
 const fetch=async(url,req)=>{posts.push(JSON.parse(req.body));return json({ok:true,channel:channelId});};
 const result={action:'review',probability:0.8499,id:'ab735c',subject:privacyMarker,body:privacyMarker,from:privacyMarker};
 await assert.rejects(()=>postReviewAlert(cfg,{...result,id:'<@everyone>'},{fetch}),/Gmail message ID/i);
 await assert.rejects(()=>postReviewAlert(cfg,{...result,probability:0.85},{fetch}),/review decision/i);
 await assert.rejects(()=>postReviewAlert(cfg,{...result,action:'routed'},{fetch}),/review decision/i);
 assert.deepEqual(await postReviewAlert(cfg,result,{fetch}),{posted:true,channelId});
 assert.deepEqual(posts,[{channel:channelId,text:'Gmail solicitation review: score 84.99%; Gmail message ID: ab735c',mrkdwn:false,unfurl_links:false,unfurl_media:false}]);
});

test('Slack errors and wrong destinations never expose provider output or token',async t=>{
 const {postSlackTest}=await alerts(),cfg=fixture(t);
 for(const fetch of [async()=>{throw Error(token);},async()=>json({ok:false,error:token}),async()=>json({ok:true,channel:'G00000001',error:token}),async()=>({ok:false,status:302}),async()=>({ok:false,status:429}),async()=>({ok:true,json:async()=>{throw Error(privacyMarker);}})]){
  await assert.rejects(()=>postSlackTest(cfg,{approved:true,fetch}),e=>/Slack/.test(e.message)&&!e.message.includes(token)&&!e.message.includes(privacyMarker));
 }
});

test('exact channel and private regular bot-token file are required before transport',async t=>{
 const {verifySlackDestination,validateSlackConfig}=await alerts(),cfg=fixture(t);
 for(const bad of ['#general','D00000001','c00000001','C00000001\n',' C00000001','C00000001 ','C00000001/']){
  assert.throws(()=>validateSlackConfig({...cfg,channelId:bad}),/exact Slack channel ID/);
 }
 assert.deepEqual(validateSlackConfig({...cfg,channelId:'G00000001'}),{...cfg,channelId:'G00000001'});
 assert.throws(()=>validateSlackConfig({...cfg,tokenFile:'relative'}),/absolute private/);
 assert.throws(()=>validateSlackConfig({...cfg,token}),/only channelId and tokenFile/);
 const fetch=async()=>assert.fail('invalid credential must never hit transport');
 const reject=cfg=>assert.rejects(()=>verifySlackDestination(cfg,{fetch}),e=>/mode 600/.test(e.message)&&!e.message.includes(cfg.tokenFile));
 fs.chmodSync(cfg.tokenFile,0o644);await reject(cfg);fs.chmodSync(cfg.tokenFile,0o600);
 const link=cfg.tokenFile+'.link';fs.symlinkSync(cfg.tokenFile,link);await reject({...cfg,tokenFile:link});
 await reject({...cfg,tokenFile:path.dirname(cfg.tokenFile)});
 await reject({...cfg,tokenFile:cfg.tokenFile+'.missing'});
 fs.writeFileSync(cfg.tokenFile,token+'\n\n');await reject(cfg);
 fs.writeFileSync(cfg.tokenFile,'not-a-bot-token');await reject(cfg);
});
