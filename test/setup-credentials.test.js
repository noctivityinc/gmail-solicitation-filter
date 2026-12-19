import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as auth from '../src/auth.js';
import * as installer from '../src/interactive-setup.js';
import {atomicJSON,readJSON} from '../src/storage.js';

function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'filter-setup-credentials-'));
 t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
 const config={oauthClientFile:path.join(dir,'client.json'),tokenFile:path.join(dir,'token.json')};
 atomicJSON(config.oauthClientFile,{installed:{client_id:'expected-client',client_secret:'synthetic-client-secret',auth_uri:'https://accounts.google.com/o/oauth2/auth',token_uri:'https://oauth2.googleapis.com/token'}});
 atomicJSON(config.tokenFile,{access_token:'do-not-use-cached-bearer',refresh_token:'synthetic-refresh-token',expiry_date:9e15,scope:auth.SCOPE});
 return {config,dir};
}

test('installer checks existing grant with a freshly renewed access token and no persistence',async t=>{
 const {config}=fixture(t), prior=fs.readFileSync(config.tokenFile);
 const events=[];
 const client={transporter:{defaults:{}},setCredentials(value){events.push(value);},async refreshAccessToken(){return {credentials:{access_token:'renewed',refresh_token:'synthetic-refresh-token'}};},async getTokenInfo(token){assert.equal(token,'renewed');return {scopes:[auth.SCOPE]};}};
 const email=await auth.renewedGmailProfile(config,{createAuth:(id,secret)=>{assert.equal(id,'expected-client');assert.equal(secret,'synthetic-client-secret');return client;},createGmail:()=>({users:{async getProfile(options){assert.equal(options.userId,'me');assert.deepEqual(events,[{refresh_token:'synthetic-refresh-token'},{access_token:'renewed'}]);return {data:{emailAddress:'owner@example.com'}};}}})});
 assert.equal(email,'owner@example.com');
 assert.deepEqual(fs.readFileSync(config.tokenFile),prior);
});

test('renewed grant scope mismatch prevents Gmail access and preserves the old token',async t=>{
 const {config}=fixture(t), prior=fs.readFileSync(config.tokenFile);
 await assert.rejects(auth.renewedGmailProfile?.(config,{createAuth:()=>({transporter:{defaults:{}},setCredentials(){},async refreshAccessToken(){return {credentials:{access_token:'renewed',scope:'incorrect-scope'}};}}),createGmail:()=>assert.fail('scope must be checked first')})??Promise.reject(Error('not implemented')),/gmail.modify only/);
 assert.deepEqual(fs.readFileSync(config.tokenFile),prior);
});

test('no-replace JSON commit cannot overwrite a token and cleans up the temporary file',t=>{
 const {config,dir}=fixture(t);
 const previous=readJSON(config.tokenFile);
 assert.throws(()=>atomicJSON(config.tokenFile,{access_token:'next'},{noReplace:true}),{code:'EEXIST'});
 assert.deepEqual(readJSON(config.tokenFile),previous);
 assert.deepEqual(fs.readdirSync(dir).sort(),['client.json','token.json']);
});

test('malformed credential/file errors contain neither file input nor a private path',t=>{
 const {config}=fixture(t), secret='synthetic-malformed-private-material';
 fs.writeFileSync(config.tokenFile,secret);
 assert.throws(()=>readJSON(config.tokenFile),e=>/Invalid JSON/.test(e.message)&&!e.message.includes(secret));
 assert.throws(()=>readJSON(path.join(config.oauthClientFile,secret)),e=>!e.message.includes(secret));
});

test('a supplied key is not accepted on claimed email alone and authenticates the exact key',async t=>{
 const {dir}=fixture(t), keyFile=path.join(dir,'service-account.json');
 const key={type:'service_account',client_email:'runtime@example-project.iam.gserviceaccount.com',private_key:'stand-in-private-key',token_uri:'https://oauth2.googleapis.com/token'};
 atomicJSON(keyFile,key);
 const config={pubsub:{keyFile,subscription:'projects/example-project/subscriptions/test'}};
 const calls=[];
 const createJWT=options=>{calls.push(options);return {transporter:{defaults:{}},email:key.client_email,async authorize(){return {access_token:'fresh-runtime-google-bearer'};}};};
 const verified=await installer.resolveRuntime(config,{prove:true,createJWT});
 assert.equal(verified.principal,`serviceAccount:${key.client_email}`);
 assert.equal(calls[0].key,key.private_key);
 assert.equal(calls[0].email,key.client_email);
 await assert.rejects(installer.resolveRuntime(config,{prove:true,createJWT:options=>({...createJWT(options),async authorize(){throw Error('private-synthetic-google-auth-error');}})}),e=>/service account.*verify|verify.*service account/i.test(e.message)&&!e.message.includes('private-synthetic-google-auth-error'));
});

test('user ADC requires verified Google userinfo for the exact runtime client',async()=>{
 for(const verified_email of [true,false]){
  const config={pubsub:{keyFile:'',subscription:'projects/example-project/subscriptions/test'}};
  const client={async request(options){
   assert.equal(options.url,'https://www.googleapis.com/oauth2/v2/userinfo');
   assert.equal(options.maxRedirects,0);
   return {data:{email:'subject@example.com',verified_email}};
  }};
  const resolution=await installer.resolveRuntime(config,{prove:true,env:{},createGoogleAuth:()=>({async getClient(){return client;}})});
  assert.equal(resolution.client,client);
  assert.equal(resolution.principal,verified_email?'user:subject@example.com':null);
 }
});
