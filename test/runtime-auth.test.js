import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {google} from 'googleapis';
import {SCOPE,renewedGmailProfile,renewedGmailSession} from '../src/auth.js';
import {runOnce,startWatch} from '../src/runtime.js';
import {atomicJSON,readJSON,setup} from '../src/storage.js';

function fixture(t,{email='owner@example.com',scopes=[SCOPE],fail=false}={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'filter-runtime-auth-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const config=setup(path.join(dir,'config.json'));
 atomicJSON(config.oauthClientFile,{installed:{client_id:'synthetic-client',client_secret:'synthetic-secret',auth_uri:'https://accounts.google.com/o/oauth2/auth',token_uri:'https://oauth2.googleapis.com/token'}});
 atomicJSON(config.tokenFile,{access_token:'cached',refresh_token:'saved-exact',expiry_date:9e15});
 const calls=[];
 const dependencies={createAuth:(id,secret)=>{
  const auth=new google.auth.OAuth2(id,secret);
  auth.transporter.request=async options=>{
   const url=String(options.url);calls.push(url);
   if(url==='https://oauth2.googleapis.com/token'){
    assert.equal(options.data.get('client_id'),'synthetic-client');
    assert.equal(options.data.get('client_secret'),'synthetic-secret');
    assert.equal(options.data.get('refresh_token'),'saved-exact');
    if(fail)throw Error('synthetic failure');
    return {data:{access_token:'renewed',expires_in:3600}};
   }
   if(url==='https://oauth2.googleapis.com/tokeninfo'){
    assert.equal(new Headers(options.headers).get('authorization'),'Bearer renewed');
    return {data:{scope:scopes.join(' '),expires_in:3600}};
   }
   assert.equal(new Headers(options.headers).get('authorization'),'Bearer renewed');
   if(url.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/profile')){
    const fields=(options.params?.fields||new URL(url).searchParams.get('fields')||'').split(',');
    return {data:Object.fromEntries(Object.entries({emailAddress:email,historyId:'100'}).filter(([key])=>fields.includes(key)))};
   }
   if(url.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/history'))return {data:{historyId:'101'}};
   assert.fail(`Unexpected request ${url}`);
  };
  return auth;
 }};
 return {config,dependencies,calls,baseline:path.join(config.stateDir,'baseline.json')};
}

test('setup-verified scope-less grant starts the worker; profile and history use the renewed bearer',async t=>{
 const {config,dependencies,calls,baseline}=fixture(t);
 const prior=fs.readFileSync(config.tokenFile);
 assert.equal(await renewedGmailProfile(config,dependencies),'owner@example.com');
 assert.deepEqual(fs.readFileSync(config.tokenFile),prior);
 assert.equal((await runOnce(config,{gmailAuth:dependencies})).initialized,true);
 assert.equal(readJSON(baseline).historyId,'100');
 assert.equal((await runOnce(config,{gmailAuth:dependencies})).historyId,'101');
 assert.equal(calls.filter(url=>url.endsWith('/token')).length,3);
});

test('worker stops before creating a baseline for a wrong mailbox or unverified grant',async t=>{
 for(const [options,expected] of [[{email:'wrong@example.com'},/does not match the expected mailbox/],[{scopes:[SCOPE,'extra']},/gmail.modify only/],[{fail:true},/Could not renew saved Gmail grant/]]){
  const {config,dependencies,baseline}=fixture(t,options);
  config.expectedMailbox='owner@example.com';
  const prior=fs.readFileSync(config.tokenFile);
  await assert.rejects(runOnce(config,{gmailAuth:dependencies}),expected);
  assert.equal(fs.existsSync(baseline),false);
  assert.deepEqual(fs.readFileSync(config.tokenFile),prior);
 }
});

test('an active worker neither uses a broadened renewal nor overwrites a replaced token',async t=>{
 const scopes=[SCOPE];
 const {config,dependencies}=fixture(t,{scopes});
 const session=await renewedGmailSession(config,dependencies,{runtime:true});
 session.enableRuntimeRefresh();
 const auth=session.gmail.context._options.auth;
 auth.credentials.expiry_date=1;
 const original=fs.readFileSync(config.tokenFile);
 scopes.push('extra');
 await assert.rejects(auth.getAccessToken(),/gmail.modify only/);
 assert.deepEqual(fs.readFileSync(config.tokenFile),original);
 scopes.pop();
 const replacement={refresh_token:'other-writer'};
 atomicJSON(config.tokenFile,replacement);
 assert.equal((await auth.getAccessToken()).token,'renewed');
 assert.deepEqual(readJSON(config.tokenFile),replacement);
});

test('watch preserves an existing manual baseline when the renewed mailbox differs',async t=>{
 const {config,dependencies,baseline,calls}=fixture(t,{email:'other@example.com'});
 atomicJSON(baseline,{historyId:'100',emailAddress:'owner@example.com',startedAt:1000,processedIds:[]});
 const prior=fs.readFileSync(baseline);
 config.pubsub={topic:'projects/example-project/topics/example',subscription:'projects/example-project/subscriptions/example'};
 await assert.rejects(startWatch(config,{gmailAuth:dependencies,pubsub:{subscription:()=>assert.fail('must not subscribe')}}),/Checkpoint belongs to a different mailbox/);
 assert.deepEqual(fs.readFileSync(baseline),prior);
 assert.ok(calls.every(url=>!/\/watch|\/history/.test(url)));
});
