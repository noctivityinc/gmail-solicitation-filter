import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {setupSlack,setupSlackOnly} from '../src/setup-slack.js';
import {setup,loadConfig} from '../src/storage.js';

function fixture(t,answers,approvals){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'setup-slack-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const printed=[],saved=[],posted=[];
 return {dir,printed,saved,posted,io:{ask:async()=>answers.shift(),confirm:async()=>approvals.shift(),print:line=>printed.push(line),secret:async()=>assert.fail('Setup must not ask for a Slack token')},save:value=>saved.push(value),testPost:async(slack,opts)=>{
  assert.equal(opts.approved,true);assert.equal(slack.tokenFile,undefined);
  posted.push(slack.channelId);return {posted:true,channelId:slack.channelId};
 }};
}

test('interactive Slack setup verifies the selected channel before persisting',async t=>{
 const f=fixture(t,['C123456789',''],[true,true]);
 const result=await setupSlack({io:f.io,installerDir:f.dir,config:{},save:f.save,testPost:f.testPost});
 assert.deepEqual(f.posted,['C123456789']);assert.equal(result.slack.channelId,'C123456789');
 assert.deepEqual(f.saved,[result]);assert.deepEqual(result.slack,{channelId:'C123456789'});assert.deepEqual(fs.readdirSync(f.dir),[]);
 assert.doesNotMatch(f.printed.join('\n'),/xoxb-synthetic-bot/);
});

test('declining or failing the test does not persist a Slack destination or token',async t=>{
 for(const approved of [false,true]){
  const f=fixture(t,['C123456789',''],[true,approved]);
  const promise=setupSlack({io:f.io,installerDir:f.dir,config:{},save:f.save,testPost:async()=>{throw Error('synthetic');}});
  if(approved)await assert.rejects(promise,/not configured/);else assert.deepEqual(await promise,{});
  assert.deepEqual(f.saved,[]);assert.deepEqual(fs.readdirSync(f.dir),[]);
 }
});

test('Slack-only adds the destination to an existing install without touching other configuration',async t=>{
 const f=fixture(t,['C123456789',''],[true,true]);
 const configFile=path.join(f.dir,'config.json');
 const before=setup(configFile);
 await setupSlackOnly({io:f.io,configFile,testPost:f.testPost});
 const {slack,...after}=loadConfig(configFile);
 assert.equal(slack.channelId,'C123456789');assert.deepEqual(after,before);
 assert.deepEqual(fs.readdirSync(before.stateDir),[]);
});
