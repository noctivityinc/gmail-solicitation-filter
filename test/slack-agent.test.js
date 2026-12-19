import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {postSlackTest,postReviewAlert,validateSlackConfig} from '../src/review-alerts.js';

const slack={channelId:'C123456789'};
const home='/example/agent-profile';

test('channel-only alert delegates to the same Hermes profile and sends no token',async()=>{
 assert.deepEqual(validateSlackConfig(slack),slack);
 const posted=await postReviewAlert(slack,{action:'review',id:'example-id',probability:.74},{env:{HERMES_HOME:home},hermesSend:async(args,opts)=>{
  assert.deepEqual(args,['send','--to','slack:C123456789','--file','-','--json']);
  assert.equal(opts.env.HERMES_HOME,home);assert.match(opts.input,/74%.*example-id/);
  return {success:true,platform:'slack',chat_id:slack.channelId,message_id:'1.000001'};
 }});
 assert.deepEqual(posted,{posted:true,channelId:slack.channelId});
});

test('agent delivery refuses implicit default profile, unapproved tests, wrong channel and skipped sends',async()=>{
 const never=()=>assert.fail('Unexpected send');
 await assert.rejects(postSlackTest(slack,{approved:true,env:{},hermesSend:never}),/HERMES_HOME/);
 await assert.rejects(postSlackTest(slack,{env:{HERMES_HOME:home},hermesSend:never}),/approval/);
 for(const result of [{success:true,platform:'slack',chat_id:'C987654321',message_id:'1.000001'},{success:true,platform:'slack',chat_id:slack.channelId,skipped:true,message_id:'1.000001'},{success:true,platform:'slack',chat_id:slack.channelId}]){
  await assert.rejects(postSlackTest(slack,{approved:true,env:{HERMES_HOME:home},hermesSend:async()=>result}),/did not confirm/);
 }
});

test('invokes the configured Hermes CLI as a subprocess without a shell or Slack credentials',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hermes-alert-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 fs.writeFileSync(path.join(dir,'hermes'),`#!/bin/sh
[ "$HERMES_HOME" = '${home}' ] && [ -z "$SLACK_BOT_TOKEN" ] && [ -z "$SLACK_APP_TOKEN" ] || exit 2
[ "$*" = 'send --to slack:C123456789 --file - --json' ] || exit 2
IFS= read -r body || true
[ "$body" = 'Gmail solicitation filter: test review alert. No email was processed.' ] || exit 2
printf '%s\\n' '{"success":true,"platform":"slack","chat_id":"C123456789","message_id":"1.000001"}'
`,{mode:0o700});
 const result=await postSlackTest(slack,{approved:true,env:{PATH:dir,HERMES_HOME:home,SLACK_BOT_TOKEN:'synthetic-unused',SLACK_APP_TOKEN:'synthetic-unused'}});
 assert.deepEqual(result,{posted:true,channelId:slack.channelId});
});
