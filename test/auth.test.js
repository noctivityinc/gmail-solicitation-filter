import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import {google} from 'googleapis';
import {authorize,SCOPE,credentials,gmailClient,renewedGmailSession} from '../src/auth.js';
import {main} from '../bin/gmail-filter.js';
import {setup,atomicJSON,readJSON} from '../src/storage.js';

async function fixture(t,mode='web') {
 const dir=fs.mkdtempSync(path.join(process.env.TMPDIR||os.tmpdir(),'filter-oauth-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const config=setup(path.join(dir,'config.json'));
 const listener=net.createServer();await new Promise(r=>listener.listen(0,'127.0.0.1',r));
 const port=listener.address().port;await new Promise(r=>listener.close(r));
 if(mode==='web')config.oauth={mode,redirectUri:'https://auth.example.com/filter-auth/callback',listenPort:port};
 const client={client_id:'synthetic.apps.googleusercontent.com',client_secret:'synthetic-client-secret',auth_uri:'https://accounts.google.com/o/oauth2/auth',token_uri:'https://oauth2.googleapis.com/token'};
 atomicJSON(config.oauthClientFile,{[mode==='web'?'web':'installed']:{...client,redirect_uris:mode==='web'?[config.oauth.redirectUri]:['http://localhost']}});
 let calls=0,exchange;
 const deps={timeoutMs:2000,createAuth:(...args)=>{
  const auth=new google.auth.OAuth2(...args);
  auth.getToken=async options=>{calls++;exchange=options;return {tokens:{scope:SCOPE,refresh_token:'synthetic-refresh',access_token:'synthetic-access'}};};
  return auth;
 },createGmail:auth=>{assert.equal(auth.credentials.access_token,'synthetic-access');return {users:{getProfile:async opts=>{assert.deepEqual(opts,{userId:'me'});return {data:{emailAddress:'owner@example.com'}};}}};}};
 return {config,deps,get calls(){return calls;},get exchange(){return exchange;},local:`http://127.0.0.1:${port}`};
}
function start(f) {
 let printed;const url=new Promise(r=>printed=r), logs=[];
 const result=authorize(f.config,line=>{logs.push(line);printed(line);},f.deps);
 result.catch(()=>{});return {url,result,logs};
}
async function request(f,url,options={}) {
 const u=new URL(url);
 return new Promise((resolve,reject)=>{
  let headers={Host:'auth.example.com',...options.headers};
  if(Array.isArray(headers.Host))headers=Object.entries(headers).flatMap(([key,value])=>(Array.isArray(value)?value:[value]).flatMap(v=>[key,v]));
  const req=http.request(f.local+u.pathname+u.search,{...options,headers},res=>{
   const chunks=[];res.on('data',x=>chunks.push(x));res.on('end',()=>resolve({status:res.statusCode,headers:new Headers(res.headers),text:async()=>Buffer.concat(chunks).toString()}));
  });req.on('error',reject);req.end(options.body);
 });
}
async function begin(f,flow) {
 const startUrl=await Promise.race([flow.url,flow.result]);assert.match(startUrl,/^https:\/\/auth.example.com\/filter-auth\/start\?key=[a-zA-Z0-9_-]+$/);
 const response=await request(f,startUrl);assert.equal(response.status,303);
 const cookie=response.headers.get('set-cookie');assert.match(cookie,/Secure; HttpOnly; SameSite=Lax/);assert.match(cookie,/Path=\/filter-auth\//);
 const googleUrl=new URL(response.headers.get('location'));assert.equal(googleUrl.origin,'https://accounts.google.com');
 assert.equal(googleUrl.searchParams.get('redirect_uri'),f.config.oauth.redirectUri);
 assert.equal(googleUrl.searchParams.get('scope'),SCOPE);assert.equal(googleUrl.searchParams.get('code_challenge_method'),'S256');
 return {startUrl,cookie:cookie.split(';')[0],state:googleUrl.searchParams.get('state'),googleUrl};
}

test('Web authorize enters via HTTPS start, binds browser, exchanges PKCE once and reports Gmail profile',async t=>{
 const f=await fixture(t),flow=start(f),browser=await begin(f,flow);
 const callback=f.config.oauth.redirectUri+'?state='+browser.state+'&code=synthetic-code';
 const response=await request(f,callback,{headers:{Cookie:browser.cookie}});
 assert.equal(response.status,303);assert.equal(response.headers.get('location'),'/filter-auth/result');
 const page=await request(f,'https://auth.example.com'+response.headers.get('location'));
 assert.equal(page.status,200);assert.match(await page.text(),/Authorization complete/);
 assert.deepEqual(await flow.result,{authorized:true,email:'owner@example.com'});
 assert.equal(f.calls,1);assert.equal(f.exchange.code,'synthetic-code');assert.ok(f.exchange.codeVerifier);
 assert.equal(f.exchange.redirect_uri,f.config.oauth.redirectUri);
 assert.equal(readJSON(f.config.tokenFile).refresh_token,'synthetic-refresh');assert.equal(fs.statSync(f.config.tokenFile).mode&0o777,0o600);
 assert.equal(flow.logs.length,1);assert.ok(!flow.logs.join('').includes('synthetic-code'));assert.ok(!flow.logs.join('').includes('synthetic-refresh'));
});

test('Web invalid browser/state/code/method/host/path attempts do not consume the real flow',async t=>{
 const f=await fixture(t),flow=start(f),b=await begin(f,flow);
 const callback=f.config.oauth.redirectUri,good='?state='+b.state+'&code=synthetic-code';
 const invalid=[
  [callback+good,{}], [callback+good,{headers:{Cookie:'wrong=value'}}],
  [callback+good,{headers:{Cookie:b.cookie+'; '+b.cookie}}],
  [callback+'?code=x',{headers:{Cookie:b.cookie}}],
  [callback+'?state=bad&code=x',{headers:{Cookie:b.cookie}}],
  [callback+good+'&state='+b.state,{headers:{Cookie:b.cookie}}],
  [callback+good+'&code=again',{headers:{Cookie:b.cookie}}],
  [callback+'?state='+b.state,{headers:{Cookie:b.cookie}}],
  [callback+good+'&error=denied',{headers:{Cookie:b.cookie}}],
  [callback+good,{method:'POST',headers:{Cookie:b.cookie}}],
  [callback+good,{method:'HEAD',headers:{Cookie:b.cookie}}],
  [callback+good,{headers:{Cookie:b.cookie,'Content-Length':'14'},body:'synthetic-body'}],
  [callback+good,{headers:{Host:'evil.example.com',Cookie:b.cookie,'X-Forwarded-Host':'auth.example.com'}}],
  [callback+good,{headers:{Host:['auth.example.com','evil.example.com'],Cookie:b.cookie}}],
  ['https://auth.example.com/not-auth'+good,{headers:{Cookie:b.cookie}}],
 ];
 for(const [url,opts] of invalid){
  const res=await request(f,url,opts);assert.ok([303,400,404].includes(res.status));
  if(res.status===303)assert.equal(res.headers.get('location'),'/filter-auth/error');
  assert.equal(res.headers.get('cache-control'),'no-store');assert.equal(res.headers.get('referrer-policy'),'no-referrer');
  assert.ok(!(await res.text()).includes('synthetic-code'));assert.equal(f.calls,0);
 }
 assert.equal((await request(f,b.startUrl)).headers.get('location'),'/filter-auth/error');
 const response=await request(f,callback+good,{headers:{Cookie:b.cookie}});assert.equal(response.headers.get('location'),'/filter-auth/result');
 await request(f,'https://auth.example.com/filter-auth/result');await flow.result;assert.equal(f.calls,1);
});

test('Web callback is atomically single use during concurrent exchange; secrets never escape',async t=>{
 const f=await fixture(t),original=f.deps.createAuth;let finish;
 f.deps.createAuth=(...args)=>{const auth=original(...args),get=auth.getToken;auth.getToken=async x=>{await new Promise(r=>finish=r);return get(x);};return auth;};
 const flow=start(f),b=await begin(f,flow),url=f.config.oauth.redirectUri+'?state='+b.state+'&code=synthetic-code';
 assert.equal((await request(f,url,{headers:{Cookie:b.cookie}})).headers.get('location'),'/filter-auth/result');
 const replay=await Promise.all(Array.from({length:4},()=>request(f,url,{headers:{Cookie:b.cookie}})));
 for(const r of replay)assert.equal(r.headers.get('location'),'/filter-auth/error');
 finish();await request(f,'https://auth.example.com/filter-auth/result');await flow.result;assert.equal(f.calls,1);
});

test('Web timeout, late exchange, denial, bad scopes and profile/network errors preserve previous tokens',async t=>{
 for(const kind of ['timeout','hung','late','denied','exchange','scope','refresh','profile'])await t.test(kind,async t=>{
  const f=await fixture(t);f.deps.timeoutMs=kind==='hung'||kind==='late'||kind==='timeout'?150:2000;
  const prior={scope:SCOPE,refresh_token:'prior-refresh'};atomicJSON(f.config.tokenFile,prior);
  const original=f.deps.createAuth;
  f.deps.createAuth=(...args)=>{const auth=original(...args),get=auth.getToken;auth.getToken=async x=>{
   if(kind==='hung')return new Promise(()=>{});
   if(kind==='late')await new Promise(r=>setTimeout(r,300));
   if(kind==='exchange')throw Error('DO_NOT_LOG synthetic-code https://secret.example.com?code=private');
   const result=await get(x);if(kind==='scope')result.tokens.scope+=' extra';if(kind==='refresh')delete result.tokens.refresh_token;return result;
  };return auth;};
  if(kind==='profile')f.deps.createGmail=()=>({users:{getProfile:async()=>{throw Error('DO_NOT_LOG synthetic-access');}}});
  const flow=start(f),b=await begin(f,flow);
  let page;
  if(kind!=='timeout'){
   const suffix=kind==='denied'?'&error=access_denied':'&code=synthetic-code';
   await request(f,f.config.oauth.redirectUri+'?state='+b.state+suffix,{headers:{Cookie:b.cookie}});
   if(!['hung','late'].includes(kind))page=await request(f,'https://auth.example.com/filter-auth/result');
  }
  const settledAt=Date.now();
  await assert.rejects(flow.result,e=>!e.message.includes('DO_NOT_LOG')&&!e.message.includes('synthetic-code')&&/Authorization failed/.test(e.message));
  if(['hung','late'].includes(kind))assert.ok(Date.now()-settledAt<1000,'expired session must tear down promptly');
  if(page)assert.equal(page.status,400);
  if(kind==='late')await new Promise(r=>setTimeout(r,350));
  assert.deepEqual(readJSON(f.config.tokenFile),prior);assert.equal(fs.existsSync(f.config.tokenFile+'.authorize.lock'),false);
 });
});

test('authorization locks canonical token target; lock release allows a fresh attempt',async t=>{
 const f=await fixture(t);f.deps.timeoutMs=100;const flow=start(f);await flow.url;
 await assert.rejects(()=>authorize(f.config,()=>{},f.deps),/locked/);
 await assert.rejects(flow.result,/Authorization failed/);
 const next=start(f);await next.url;await assert.rejects(next.result,/Authorization failed/);
});

test('fresh authorization does not replace a token arriving at the atomic commit point',async t=>{
 const f=await fixture(t), link=fs.linkSync;
 f.deps.requireNewToken=true;
 const competing='{"refresh_token":"other-writer"}\n';
 t.mock.method(fs,'linkSync',(source,target)=>{
  if(target===f.config.tokenFile)fs.writeFileSync(target,competing,{flag:'wx',mode:0o600});
  return link(source,target);
 });
 const flow=start(f),browser=await begin(f,flow);
 await request(f,f.config.oauth.redirectUri+'?state='+browser.state+'&code=synthetic-code',{headers:{Cookie:browser.cookie}});
 assert.equal((await request(f,'https://auth.example.com/filter-auth/result')).status,400);
 await assert.rejects(flow.result,/not replace an existing Gmail token/i);
 assert.equal(fs.readFileSync(f.config.tokenFile,'utf8'),competing);
 assert.ok(fs.readdirSync(path.dirname(f.config.tokenFile)).every(name=>!name.endsWith('.tmp')&&!name.endsWith('.lock')));
});

test('a failed bound-listener Web preflight emits no real link and never exchanges a code',async t=>{
 const f=await fixture(t);
 let visited=false;
 f.deps.beforeWebLink=async ({redirectUri,listenPort,verifyIngress})=>{
  assert.equal(redirectUri,f.config.oauth.redirectUri);
  assert.equal(listenPort,f.config.oauth.listenPort);
  assert.equal(typeof verifyIngress,'function');
  assert.equal((await request(f,redirectUri)).status,303);
  visited=true;
  return false;
 };
 const flow=start(f);
 await assert.rejects(flow.result,/Authorization failed/);
 assert.equal(visited,true);
 assert.deepEqual(flow.logs,[]);
 assert.equal(f.calls,0);
 assert.equal(fs.existsSync(f.config.tokenFile),false);
});

test('Web credentials and doctor enforce client mode, registered redirect and pinned endpoints',async t=>{
 const f=await fixture(t),original=readJSON(f.config.oauthClientFile);
 atomicJSON(path.join(path.dirname(f.config.tokenFile),'config.json'),f.config);
 const output=[];await main(['doctor','--config',path.join(path.dirname(f.config.tokenFile),'config.json')],x=>output.push(JSON.parse(x)));
 assert.equal(output[0].checks.oauthClient,true);assert.equal(output[0].oauthMode,'web');
 for(const changed of [
  {installed:original.web},
  {web:{...original.web,token_uri:'https://evil.example.com/token'}},
  {web:{...original.web,auth_uri:'https://evil.example.com/auth'}},
  {web:{...original.web,redirect_uris:['https://auth.example.com/other/callback']}},
  {web:original.web,installed:original.web},
 ]){atomicJSON(f.config.oauthClientFile,changed);assert.throws(()=>credentials(f.config));}
 fs.writeFileSync(f.config.oauthClientFile,'DO_NOT_LOG synthetic-secret');
 assert.throws(()=>credentials(f.config),e=>!e.message.includes('DO_NOT_LOG'));
 atomicJSON(f.config.oauthClientFile,original);atomicJSON(f.config.tokenFile,{scope:SCOPE,refresh_token:'synthetic-refresh'});
 const gmail=gmailClient(f.config);assert.equal(typeof gmail.users.getProfile,'function');
});

test('real OAuth library token exchange and refresh use pinned endpoint and matching Web client',async t=>{
 const f=await fixture(t),requests=[];
 f.deps.createAuth=(...args)=>{
  const auth=new google.auth.OAuth2(...args);
  auth.transporter.request=async options=>{
   requests.push(options);assert.equal(auth.transporter.defaults.maxRedirects,0);assert.equal(String(options.url),'https://oauth2.googleapis.com/token');
   assert.equal(options.data.get('client_id'),'synthetic.apps.googleusercontent.com');
   assert.equal(options.data.get('client_secret'),'synthetic-client-secret');
   assert.equal(options.data.get('code'),'synthetic-code');
   assert.equal(options.data.get('redirect_uri'),f.config.oauth.redirectUri);
   assert.ok(options.data.get('code_verifier'));
   return {data:{scope:SCOPE,refresh_token:'synthetic-refresh',access_token:'synthetic-access',expires_in:3600}};
  };return auth;
 };
 const flow=start(f),b=await begin(f,flow);
 await request(f,f.config.oauth.redirectUri+'?state='+b.state+'&code=synthetic-code',{headers:{Cookie:b.cookie}});
 await request(f,'https://auth.example.com/filter-auth/result');await flow.result;assert.equal(requests.length,1);
 let refreshes=0;
 const session=await renewedGmailSession(f.config,{createAuth:(...args)=>{
  const auth=new google.auth.OAuth2(...args);
  auth.transporter.request=async options=>{
   assert.equal(auth.transporter.defaults.maxRedirects,0);
   assert.equal(String(options.url),'https://oauth2.googleapis.com/token');
   assert.equal(options.data.get('client_id'),'synthetic.apps.googleusercontent.com');
   assert.equal(options.data.get('client_secret'),'synthetic-client-secret');
   assert.equal(options.data.get('refresh_token'),'synthetic-refresh');
   return {data:{access_token:`synthetic-fresh-${++refreshes}`,scope:SCOPE,expires_in:3600}};
  };return auth;
 },createGmail:auth=>({auth,users:{getProfile:async()=>({data:{emailAddress:'owner@example.com',historyId:'100'}})}})},{runtime:true});
 assert.equal(readJSON(f.config.tokenFile).access_token,'synthetic-access');
 session.enableRuntimeRefresh();
 session.gmail.auth.credentials.expiry_date=1;
 await session.gmail.auth.getAccessToken();assert.equal(readJSON(f.config.tokenFile).access_token,'synthetic-fresh-2');
 assert.equal(readJSON(f.config.tokenFile).refresh_token,'synthetic-refresh');
});

test('Desktop absent and explicit mode keep real ephemeral loopback + PKCE and safe persistence',async t=>{
 for(const explicit of [false,true]){
  const f=await fixture(t,'desktop');if(explicit)f.config.oauth={mode:'desktop'};
  const flow=start(f),url=new URL(await flow.url),callback=url.searchParams.get('redirect_uri');
  assert.match(callback,/^http:\/\/127\.0\.0\.1:\d+\/oauth2callback$/);
  const response=await fetch(callback+'?state='+url.searchParams.get('state')+'&code=synthetic-code');assert.equal(response.status,200);
  assert.deepEqual(await flow.result,{authorized:true,email:'owner@example.com'});assert.equal(f.calls,1);
 }
});

test('guided authorization rejects the wrong mailbox before storing a token',async t=>{
 const f=await fixture(t,'desktop');f.deps.expectedEmail='intended@example.com';
 const flow=start(f),url=new URL(await flow.url),callback=url.searchParams.get('redirect_uri');
 await fetch(callback+'?state='+url.searchParams.get('state')+'&code=synthetic-code');
 await assert.rejects(flow.result,/does not match the requested mailbox/);
 assert.equal(fs.existsSync(f.config.tokenFile),false);
});
