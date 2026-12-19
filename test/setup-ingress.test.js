import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {prepareIngress} from '../src/setup-ingress.js';
import {webCallbackServer} from '../src/web-auth.js';
import {authorize,SCOPE} from '../src/auth.js';

const baseUrl='https://auth.example.test:8443';
const redirectUri=baseUrl+'/filter-auth/callback';

async function fixture(t, overrides={}) {
 const stateDir=await fs.mkdtemp(path.join(process.env.TMPDIR||os.tmpdir(),'setup-ingress-'));
 t.after(()=>fs.rm(stateDir,{recursive:true,force:true}));
 const output=[];
 return {input:{baseUrl,stateDir,ask:async()=>'',confirm:async()=>true,print:line=>output.push(line),...overrides},output};
}

// Simulate only the TLS edge. The server being verified is a real HTTP socket.
function loopback(url, {listenPort,headers}, {host=url.host,route=url.pathname+url.search,method='GET', extra={}}={}) {
 return new Promise((resolve,reject)=>{
  const req=http.request({hostname:'127.0.0.1',port:listenPort,path:route,method,headers:{...headers,Host:host,...extra},agent:false},res=>{
   res.resume();res.on('end',()=>resolve({status:res.statusCode,headers:res.headers}));
  });
  req.on('error',reject);req.end();
 });
}

async function bound(t, selection, options={}) {
 const listener=await webCallbackServer('private-real-state',{
  ...selection,authorizationUrl:'https://accounts.google.com/?state=private-real-state',deferStart:true,...options,
 });
 t.after(()=>listener.close());
 return listener;
}

test('late hook proves start, callback and clean result through the bound OAuth listener without real secrets',async t=>{
 let confirmations=0;
 const {input}=await fixture(t,{confirm:async()=>{confirmations++;return true;}});
 const routes=[];
 const selection=await prepareIngress(input,{request:async (url,opts)=>{
  if(confirmations===2) routes.push([url,opts.headers]);
  return loopback(url,opts);
 }});
 const listener=await bound(t,selection);
 let codeSettled=false;
 listener.code.then(()=>{codeSettled=true;},()=>{codeSettled=true;});
 const realStart=new URL(listener.startUrl);
 assert.equal((await loopback(realStart,{listenPort:selection.listenPort})).headers.location,'/filter-auth/error');
 await selection.beforeWebLink({...selection,verifyIngress:listener.verifyIngress});
 assert.equal(confirmations,2);
 assert.deepEqual(routes.map(([url])=>url.pathname),['/filter-auth/start','/filter-auth/callback','/filter-auth/result']);
 assert.equal(routes[2][0].search,'');
 assert.ok(routes.every(([url])=>url.origin===baseUrl));
 const wire=JSON.stringify(routes);
 assert.ok(!wire.includes('private-real-state')&&!wire.includes(realStart.searchParams.get('key')));
 assert.equal(codeSettled,false);
 for(const [url,headers] of routes) assert.notEqual((await loopback(url,{headers,listenPort:selection.listenPort})).headers.location,'/filter-auth/result');
 assert.equal((await loopback(routes[2][0],{headers:routes[2][1],listenPort:selection.listenPort})).status,404);
 listener.start();
 assert.equal((await loopback(realStart,{listenPort:selection.listenPort})).headers.location,'https://accounts.google.com/?state=private-real-state');
});

for(const defect of ['wrong Host','wrong prefix','start query','callback query','callback state','callback code','Cookie',
 'start Set-Cookie','callback Set-Cookie','start Location','callback Location','result missing','result dirty','fake result','upstream error']) {
 test(`late ingress rejects ${defect} after the early probe passed`,async t=>{
  let late=false;
  const {input}=await fixture(t);
  const selection=await prepareIngress(input,{request:async (url,opts)=>{
   if(!late)return loopback(url,opts);
   const phase=url.pathname.split('/').at(-1);
   const variant={};
   if(defect==='wrong Host')variant.host='127.0.0.1';
   if(defect==='wrong prefix')variant.route=url.pathname.replace('/filter-auth','')+url.search;
   if(defect===`${phase} query`)variant.route=url.pathname;
   if(phase==='callback') {
    if(defect==='Cookie')variant.extra={Cookie:''};
    if(defect==='callback state'||defect==='callback code') {
     const modified=new URL(url);
     modified.searchParams.delete(defect.split(' ')[1]);
     variant.route=modified.pathname+modified.search;
    }
   }
   if(phase==='result') {
    if(defect==='result missing')variant.route='/unrelated';
    if(defect==='result dirty')variant.route=url.pathname+'?unexpected=1';
    if(defect==='fake result')return {status:200,headers:{'x-filter-probe-proof':opts.headers['x-filter-probe-result']}};
   }
   if(defect==='upstream error')throw Error('sensitive upstream diagnostic');
   const reply=await loopback(url,opts,variant);
   if(defect===`${phase} Set-Cookie`)delete reply.headers['set-cookie'];
   if(defect===`${phase} Location`)delete reply.headers.location;
   return reply;
  }});
  const listener=await bound(t,selection);
  late=true;
  await assert.rejects(selection.beforeWebLink({...selection,verifyIngress:listener.verifyIngress}),{
   message:'OAuth ingress preflight failed on the active route. Check the exact public Host, prefix, queries, cookies, and redirect headers, then rerun setup.',
  });
  assert.equal(listener.active(),false);
  assert.throws(()=>listener.start(),/listener cannot start/);
 });
}

for(const broken of [true,false]) test(`authorizer ${broken?'withholds the link on late route break':'prints only after the late route proof'}`,async t=>{
 const {input}=await fixture(t);
 let late=false, exchanged=0;
 const checked=[];
 const selection=await prepareIngress(input,{request:async (url,opts)=>{
  if(!late)return loopback(url,opts);
  checked.push(url.pathname);
  return loopback(url,opts,broken&&url.pathname.endsWith('/callback')?{route:url.pathname}:{});
 }});
 const oauthClientFile=path.join(input.stateDir,'google.json'),tokenFile=path.join(input.stateDir,'token.json');
 await fs.writeFile(oauthClientFile,JSON.stringify({web:{client_id:'fictional-client',client_secret:'fictional-client-secret',
  auth_uri:'https://accounts.google.com/o/oauth2/auth',token_uri:'https://oauth2.googleapis.com/token',redirect_uris:[redirectUri]}}),{mode:0o600});
 const {beforeWebLink,...settings}=selection;
 const printed=[];
 let webLink;
 const link=new Promise(resolve=>{webLink=resolve;});
 const result=authorize({oauth:{mode:'web',...settings},oauthClientFile,tokenFile},line=>{printed.push(line);webLink(line);},{
  beforeWebLink,timeoutMs:750,
  createAuth:()=>({transporter:{defaults:{}},generateCodeVerifierAsync:async()=>({codeVerifier:'fixture',codeChallenge:'fixture'}),
   generateAuthUrl:({state})=>`https://accounts.google.com/?state=${state}`,setCredentials:()=>{},
   getToken:async ({code})=>{assert.equal(code,'owner-synthetic-code');exchanged++;return {tokens:{scope:SCOPE,refresh_token:'fixture'}};}}),
  createGmail:()=>({users:{getProfile:async()=>({data:{emailAddress:'owner@example.test'}})}}),
 });
 late=true;
 if(broken) {
  await assert.rejects(result);
  assert.deepEqual(checked,['/filter-auth/start','/filter-auth/callback']);
  assert.deepEqual(printed,[]);
  assert.equal(exchanged,0);
  await assert.rejects(fs.access(tokenFile),{code:'ENOENT'});
  return;
 }
 const startUrl=await Promise.race([link,result]);
 assert.deepEqual(checked,['/filter-auth/start','/filter-auth/callback','/filter-auth/result']);
 assert.equal(exchanged,0);
 const start=await loopback(new URL(startUrl),settings);
 const state=new URL(start.headers.location).searchParams.get('state');
 const cookie=start.headers['set-cookie'][0].split(';',1)[0];
 await loopback(new URL(`${redirectUri}?state=${state}&code=owner-synthetic-code`),{...settings,headers:{Cookie:cookie}});
 assert.equal((await loopback(new URL('/filter-auth/result',baseUrl),settings)).status,200);
 assert.deepEqual(await result,{authorized:true,email:'owner@example.test'});
 assert.equal(exchanged,1);
 assert.deepEqual(printed,[startUrl]);
});

test('late capture approval is required before any synthetic traffic; mismatched listener is rejected first',async t=>{
 let confirmations=0, requests=0;
 const {input}=await fixture(t,{confirm:async()=>++confirmations===1});
 const selection=await prepareIngress(input,{request:(url,opts)=>{requests++;return loopback(url,opts);}});
 const listener=await bound(t,selection);
 const options={...selection,verifyIngress:listener.verifyIngress};
 await assert.rejects(selection.beforeWebLink({...options,listenPort:0}),/selected, bound authorization listener/);
 assert.equal(confirmations,1);
 await assert.rejects(selection.beforeWebLink(options),/has not reconfirmed secret-capture safeguards/);
 assert.equal(confirmations,2);
 assert.equal(requests,1);
 assert.equal(listener.active(),false);
});

test('the deferred listener stays inactive through the operator wait and starts a fresh bounded TTL',async t=>{
 let confirmations=0;
 const {input}=await fixture(t,{confirm:async()=>{
  if(++confirmations===2)await delay(60);
  return true;
 }});
 const selection=await prepareIngress(input,{request:loopback});
 const listener=await bound(t,selection,{timeoutMs:40});
 await selection.beforeWebLink({...selection,verifyIngress:listener.verifyIngress});
 assert.equal(listener.active(),false);
 listener.start();
 assert.equal(listener.active(),true);
 await assert.rejects(listener.code,/Authorization timed out/);
 assert.equal(listener.active(),false);
});

test('a hanging late request is aborted and cannot leave a probe armed',async t=>{
 let late=false,signal;
 const {input}=await fixture(t);
 const selection=await prepareIngress(input,{timeoutMs:100,request:(url,opts)=>{
  if(!late)return loopback(url,opts);
  signal=opts.signal;
  return new Promise(()=>{});
 }});
 const listener=await bound(t,selection);
 late=true;
 await assert.rejects(selection.beforeWebLink({...selection,verifyIngress:listener.verifyIngress}),/preflight failed/);
 assert.ok(signal.aborted);
 await assert.rejects(listener.verifyIngress(loopback),/preflight unavailable/);
});

function assertReady(selection,listenPort) {
 const {beforeWebLink,...saved}=selection;
 assert.equal(typeof beforeWebLink,'function');
 assert.deepEqual(saved,{redirectUri,listenPort});
}

test('accepts only proof from the exact public callback and closes its loopback socket',async t=>{
 const {input,output}=await fixture(t);
 let port;
 const result=await prepareIngress(input,{request:async (url,options)=>{
  assert.equal(url.href,redirectUri);
  port=options.listenPort;
  const first=await loopback(url,options);
  assert.equal(first.status,204);
  assert.notEqual(first.headers['x-filter-probe-proof'],options.headers['x-filter-probe']);
  assert.equal((await loopback(url,options)).status,404);
  return first;
 }});
 assertReady(result,port);
 assert.ok(port>=1024&&port<=65535);
 await assert.rejects(loopback(new URL(redirectUri),{listenPort:port}),{code:'ECONNREFUSED'});
 assert.equal(output.length,0);
});

test('hands off one isolated snippet and retries with the same persisted port',async t=>{
 let checks=0, originalPort;
 const {input,output}=await fixture(t,{confirm:async()=>++checks===1});
 const fakeEdge=async (url,options)=>{
  originalPort??=options.listenPort;
  assert.equal(options.listenPort,originalPort);
  return {status:400,headers:{}};
 };
 await assert.rejects(prepareIngress(input,{request:fakeEdge}),/rerun setup/i);
 assert.equal(output.length,1);
 const snippet=path.join(input.stateDir,'filter-auth.nginx.conf');
 assert.ok(output[0].includes(snippet));
 const conf=await fs.readFile(snippet,'utf8');
 assert.match(conf,/location \^~ \/filter-auth\//);
 assert.match(conf,/access_log off;/);
 assert.ok(conf.includes(`proxy_pass http://127.0.0.1:${originalPort};`));
 assert.ok(conf.includes('proxy_set_header Host auth.example.test:8443;'));
 assert.equal((await fs.stat(snippet)).mode&0o777,0o600);
 await assert.rejects(loopback(new URL(redirectUri),{listenPort:originalPort}),{code:'ECONNREFUSED'});
 const resumed=await prepareIngress({...input,baseUrl:undefined,ask:()=>assert.fail('resume must not ask for an origin'),confirm:async()=>true},{request:loopback});
 assertReady(resumed,originalPort);
});

test('an operator can mount the route and retry in the same setup session',async t=>{
 let tries=0, port;
 const {input,output}=await fixture(t);
 const result=await prepareIngress(input,{request:async (url,options)=>{
  port??=options.listenPort;
  assert.equal(options.listenPort,port);
  return ++tries===1?{status:302,headers:{location:'https://unrelated.example.test'}}:loopback(url,options);
 }});
 assert.equal(tries,2);
 assert.equal(output.length,1);
 assertReady(result,port);
});

for(const fail of [null,'test','reload','probe']) test(`isolated nginx adapter ${fail??'success'}`,async t=>{
 const {input,output}=await fixture(t);
 const include=path.join(input.stateDir,'active-include');
 await fs.mkdir(include,{mode:0o700});
 const installed=path.join(include,'gmail-filter-auth.conf');
 const general=path.join(include,'other.conf');
 await fs.writeFile(general,'# untouched');
 const actions=[];
 let attempts=0, confirmations=0, checks=0, reloads=0;
 const options={...input,ask:async()=>include,confirm:async()=>++confirmations<=2||!fail};
 const deps={canRunNginx:async()=>true,runNginx:async (...args)=>{
  actions.push(args);
  if(args[0]==='-t'&&++checks===1){
   assert.match(await fs.readFile(installed,'utf8'),/location \^~ \/filter-auth\//);
   if(fail==='test') throw Error('not safe for output');
  }
  if(args[0]==='-s'&&++reloads===1&&fail==='reload') throw Error('not safe for output');
 },request:async (url,opts)=>{
  if(++attempts===1||fail==='probe') return {status:400};
  return loopback(url,opts);
 }};
 if(fail){
  await assert.rejects(prepareIngress(options,deps),/Rerun setup/);
  await assert.rejects(fs.stat(installed),{code:'ENOENT'});
  assert.equal(output.length,1);
  if(fail!=='test')assert.match(output[0],/rollback reload was requested.*active routes were not verified/);
  assert.deepEqual(actions,fail==='test'?[['-t']]:[['-t'],['-s','reload'],['-t'],['-s','reload']]);
 }else{
  const selection=await prepareIngress(options,deps);
  assert.equal(selection.redirectUri,redirectUri);
  const listener=await bound(t,selection);
  await selection.beforeWebLink({...selection,verifyIngress:listener.verifyIngress});
  await selection.cleanup();
  await selection.cleanup();
  assert.equal(output.length,0);
  assert.deepEqual(actions,[['-t'],['-s','reload']]);
  assert.match(await fs.readFile(installed,'utf8'),/access_log off;/);
 }
 assert.equal(await fs.readFile(general,'utf8'),'# untouched');
});

async function nginxFixture(t,{route=(url,opts)=>loopback(url,opts),command=()=>{},...overrides}={}) {
 const {input,output}=await fixture(t,overrides);
 const include=path.join(input.stateDir,'active-include');
 await fs.mkdir(include,{mode:0o700});
 const installed=path.join(include,'gmail-filter-auth.conf');
 const actions=[];
 let first=true;
 const prepare=()=>prepareIngress({...input,ask:async()=>include},{
  canRunNginx:async()=>true,
  runNginx:async (...args)=>{actions.push(args.join(' '));await command(actions,installed);},
  request:(url,opts)=>{if(first){first=false;return {status:404};}return route(url,opts);},
 });
 return {prepare,installed,actions,output};
}

test('nginx late callback failure removes the installer include and requests a rollback reload',async t=>{
 let late=false;
 const {prepare,installed,actions,output}=await nginxFixture(t,{
  route:(url,opts)=>loopback(url,opts,late&&url.pathname.endsWith('/callback')?{route:url.pathname}:{}),
  command:async (actions,file)=>{
   if(actions.length===3)await assert.rejects(fs.stat(file),{code:'ENOENT'});
  },
 });
 const selection=await prepare();
 await fs.access(installed);
 const listener=await bound(t,selection);
 late=true;
 await assert.rejects(selection.beforeWebLink({...selection,verifyIngress:listener.verifyIngress}),/preflight failed/);
 await assert.rejects(fs.stat(installed),{code:'ENOENT'});
 await selection.cleanup(); // Interactive setup's finally must not reload a second time.
 assert.deepEqual(actions,['-t','-s reload','-t','-s reload']);
 assert.equal(output.length,1);
 assert.match(output[0],/rollback reload was requested.*active routes were not verified/);
 assert.equal(listener.active(),false);
});

test('nginx cleanup is idempotent when setup stops before binding the OAuth listener',async t=>{
 const {prepare,installed,actions,output}=await nginxFixture(t);
 const selection=await prepare();
 await Promise.all([selection.cleanup(),selection.cleanup()]);
 await assert.rejects(fs.stat(installed),{code:'ENOENT'});
 assert.deepEqual(actions,['-t','-s reload','-t','-s reload']);
 assert.equal(output.length,1);
});

test('nginx rolls back when the final secret-capture confirmation is declined',async t=>{
 let confirmations=0,requests=0;
 const {prepare,installed,actions}=await nginxFixture(t,{
  confirm:async()=>++confirmations<3,
  route:(url,opts)=>{requests++;return loopback(url,opts);},
 });
 const selection=await prepare();
 const listener=await bound(t,selection);
 await assert.rejects(selection.beforeWebLink({...selection,verifyIngress:listener.verifyIngress}),/has not reconfirmed/);
 await selection.cleanup();
 await assert.rejects(fs.stat(installed),{code:'ENOENT'});
 assert.equal(requests,1);
 assert.deepEqual(actions,['-t','-s reload','-t','-s reload']);
});

for(const change of ['in-place edit','same-content replacement']) test(`nginx cleanup refuses to remove an include after ${change}`,async t=>{
 const {prepare,installed,actions,output}=await nginxFixture(t);
 const selection=await prepare();
 const original=await fs.readFile(installed,'utf8');
 const changed=change==='in-place edit'?original.replace('access_log off;','access_log yes;'):original;
 if(change==='same-content replacement')await fs.unlink(installed);
 await fs.writeFile(installed,changed);
 await selection.cleanup();
 await selection.cleanup();
 assert.equal(await fs.readFile(installed,'utf8'),changed);
 assert.deepEqual(actions,['-t','-s reload']);
 assert.equal(output.length,1);
 assert.match(output[0],/active configuration could not be verified/);
});

for(const failure of ['-t','-s reload']) test(`nginx cleanup reports rollback failure from ${failure} without masking the preflight error`,async t=>{
 let late=false;
 const {prepare,installed,actions,output}=await nginxFixture(t,{
  route:(url,opts)=>late?{status:502}:loopback(url,opts),
  command:actions=>{if(actions.length>2&&actions.at(-1)===failure)throw Error('private nginx diagnostic');},
 });
 const selection=await prepare();
 const listener=await bound(t,selection);
 late=true;
 await assert.rejects(selection.beforeWebLink({...selection,verifyIngress:listener.verifyIngress}),/preflight failed/);
 await selection.cleanup();
 await assert.rejects(fs.stat(installed),{code:'ENOENT'});
 assert.deepEqual(actions,failure==='-t'?['-t','-s reload','-t']:['-t','-s reload','-t','-s reload']);
 assert.equal(output.length,1);
 assert.match(output[0],/active configuration could not be verified.*operator/);
 assert.doesNotMatch(output[0],/private nginx diagnostic/);
});

test('nginx late failure leaves the already mounted operator include intact',async t=>{
 let late=false;
 const {prepare,installed,actions,output}=await nginxFixture(t,{
  route:(url,opts)=>late?{status:502}:loopback(url,opts),
 });
 await fs.writeFile(installed,'# operator owned');
 const selection=await prepare();
 const listener=await bound(t,selection);
 late=true;
 await assert.rejects(selection.beforeWebLink({...selection,verifyIngress:listener.verifyIngress}),/preflight failed/);
 await selection.cleanup?.();
 assert.equal(await fs.readFile(installed,'utf8'),'# operator owned');
 assert.deepEqual(actions,[]);
 assert.equal(output.length,1); // Operator handoff only, not rollback.
 assert.doesNotMatch(output[0],/rollback/);
});

test('rejects noncanonical origin and nginx syntax before confirmation or networking',async t=>{
 const {input}=await fixture(t,{confirm:()=>assert.fail('confirmation must not run')});
 const request=()=>assert.fail('request must not run');
 for(const baseUrl of ['http://auth.example.test','https://name:secret@auth.example.test','https://@auth.example.test',
  'https://auth.example.test/?','https://auth.example.test/#','https://auth.example.test/path','https://auth.example.test/a/../',
  'https://auth.example.test;evil','https://auth.example.test:443','https://Auth.example.test','https://127.0.0.1','https://[::1]']) {
  await assert.rejects(prepareIngress({...input,baseUrl},{request}),/canonical public HTTPS origin/);
 }
});

test('secret-capture gate requires explicit confirmation before traffic or persisted selection',async t=>{
 let requested=false;
 const {input}=await fixture(t,{confirm:async()=>false});
 await assert.rejects(prepareIngress(input,{request:()=>{requested=true;}}),/secret-capture safeguards/);
 assert.equal(requested,false);
 assert.deepEqual(await fs.readdir(input.stateDir),[]);
});

test('probe rejects wrong Host, methods, query strings, missing and duplicate challenges',async t=>{
 const {input}=await fixture(t);
 const observed=[];
 await prepareIngress(input,{request:async (url,options)=>{
  for(const variant of [{host:'127.0.0.1'}, {method:'POST'}, {route:url.pathname+'?probe=1'},
   {extra:{'x-filter-probe':''}}, {extra:{'x-filter-probe':[options.headers['x-filter-probe'],options.headers['x-filter-probe']]}},
   {extra:{'content-length':'1'}}, {extra:Object.fromEntries(Array.from({length:40},(_,i)=>[`x-extra-${i}`,'x']))}]) observed.push((await loopback(url,options,variant)).status);
  return loopback(url,options);
 }});
 assert.deepEqual(observed,[404,404,404,404,404,404,404]);
});

test('a fake edge that echoes the challenge cannot establish local reachability',async t=>{
 const {input}=await fixture(t);
 await assert.rejects(prepareIngress(input,{canRunNginx:async()=>false,request:async (_url,{headers})=>
  ({status:204,headers:{'x-filter-probe-proof':headers['x-filter-probe']}})}),/no verified route/);
});

test('a hanging request is aborted and the listener closed',async t=>{
 const {input}=await fixture(t);
 const observations=[];
 await assert.rejects(prepareIngress(input,{canRunNginx:async()=>false,timeoutMs:25,request:(_url,{signal,listenPort})=>{
  observations.push({signal,listenPort});
  return new Promise(()=>{});
 }}),/no verified route/);
 assert.equal(observations.length,2);
 for(const {signal,listenPort} of observations){
  assert.ok(signal.aborted);
  await assert.rejects(loopback(new URL(redirectUri),{listenPort}),{code:'ECONNREFUSED'});
 }
});

test('existing Web settings pin the port, and conflicting or occupied ports block setup',async t=>{
 const {input}=await fixture(t);
 const other=http.createServer();
 await new Promise((resolve,reject)=>{other.once('error',reject);other.listen(0,'127.0.0.1',resolve);});
 const listenPort=other.address().port;
 const config={oauth:{mode:'web',redirectUri,listenPort}};
 try {
  await assert.rejects(prepareIngress({...input,existing:config},{request:loopback}),/Could not bind/);
 } finally {await new Promise(resolve=>other.close(resolve));}
 assertReady(await prepareIngress({...input,existing:config},{request:loopback}),listenPort);
 await assert.rejects(prepareIngress({...input,existing:{...config.oauth,listenPort:listenPort===65535?65534:listenPort+1}},{request:loopback}),/port conflicts/);
});

for(const unsafe of ['symlink','occupied']) test(`nginx adapter leaves a ${unsafe} include untouched`,async t=>{
 const {input,output}=await fixture(t);
 const include=path.join(input.stateDir,'real');
 await fs.mkdir(include,{mode:0o700});
 const viaLink=path.join(input.stateDir,'symlink');
 await fs.symlink(include,viaLink);
 const installed=path.join(include,'gmail-filter-auth.conf');
 if(unsafe==='occupied') await fs.symlink('/dev/null',installed);
 await assert.rejects(prepareIngress({...input,ask:async()=>unsafe==='symlink'?viaLink:include},{
  canRunNginx:async()=>true,runNginx:()=>assert.fail('must not run nginx'),request:async()=>({status:400}),
 }),/no verified route/);
 assert.equal(output.length,1);
 if(unsafe==='occupied') assert.equal(await fs.readlink(installed),'/dev/null');
 else assert.deepEqual(await fs.readdir(include),[]);
});
