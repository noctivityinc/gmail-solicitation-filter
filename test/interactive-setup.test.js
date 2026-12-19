import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {runSetup} from '../src/interactive-setup.js';
import {atomicJSON, loadConfig, readJSON} from '../src/storage.js';
import {authorize as googleAuthorize, SCOPE} from '../src/auth.js';
import {verifyJev} from '../src/model.js';

const mailbox='owner@example.com';
const project='example-project';
const topic=`projects/${project}/topics/gmail-solicitations`;
const subscription=`projects/${project}/subscriptions/gmail-solicitations-worker`;
const redirectUri='https://auth.example.com/filter-auth/callback';
const key='fake-jev-key-never-printed';

function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'filter-terminal-setup-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const configFile=path.join(dir,'config.json');
 const source=path.join(dir,'downloaded.json');
 atomicJSON(source,{web:{project_id:project,client_id:'fake',client_secret:'fake',auth_uri:'https://accounts.google.com/o/oauth2/auth',token_uri:'https://oauth2.googleapis.com/token',redirect_uris:[redirectUri]}});
 const calls=[],output=[],policies=new Map();
 let topicCreated=false,subscriptionCreated=false,apisEnabled=false;
 const io={
  ask:async prompt=>{
   calls.push(['ask',prompt]);
   if(/Gmail mailbox/.test(prompt))return mailbox;
   if(/Google Cloud project/.test(prompt))return project;
   if(/Pub\/Sub topic ID/.test(prompt))return topic.split('/').at(-1);
   if(/Pub\/Sub subscription ID/.test(prompt))return subscription.split('/').at(-1);
   if(/Runtime credential/.test(prompt))return '';
   if(/subscriber principal/.test(prompt))return 'serviceAccount:runtime@example-project.iam.gserviceaccount.com';
   if(/HTTPS base URL/.test(prompt))return 'https://auth.example.com';
   if(/OAuth client JSON/.test(prompt))return source;
   throw Error(`Unexpected prompt: ${prompt}`);
  },
  confirm:async prompt=>{calls.push(['approve',prompt]);return true;},
  secret:async()=>{calls.push(['secret']);return key;},
  print:text=>output.push(text),
 };
 const deps={
  slackSetup:async({config})=>config,
  run(args){
   calls.push(['gcloud',...args]);
   const cmd=args.slice(0,2).join(' ');
   if(cmd==='version')return {ok:true};
   if(cmd==='config list')return {ok:true,data:{core:{account:'some-other-active@example.com'}}};
   if(cmd==='auth list')return {ok:true,data:[{account:'provisioner@example.com',status:'ACTIVE'}]};
   if(cmd==='projects list')return {ok:true,data:[{projectId:project,lifecycleState:'ACTIVE'}]};
   if(cmd==='projects describe')return {ok:true,data:{projectId:project,lifecycleState:'ACTIVE'}};
   if(cmd==='services enable'){apisEnabled=true;return {ok:true};}
   if(cmd==='services list')return {ok:true,data:(apisEnabled?['gmail.googleapis.com','pubsub.googleapis.com']:[]).map(name=>({config:{name}}))};
   if(cmd==='pubsub topics'&&args[2]==='describe')return topicCreated?{ok:true,data:{name:topic}}:{missing:true};
   if(cmd==='pubsub topics'&&args[2]==='create'){topicCreated=true;return {ok:true};}
   if(cmd==='pubsub subscriptions'&&args[2]==='describe')return subscriptionCreated?{ok:true,data:{name:subscription,topic}}:{missing:true};
   if(cmd==='pubsub subscriptions'&&args[2]==='create'){subscriptionCreated=true;return {ok:true};}
   if(cmd.startsWith('pubsub ')&&args[2]==='get-iam-policy')return {ok:true,data:{bindings:policies.get(args[3])||[]}};
   if(cmd.startsWith('pubsub ')&&args[2]==='add-iam-policy-binding'){
    policies.set(args[3],[{members:[args[4].slice('--member='.length)],role:args[5].slice('--role='.length)}]);
    return {ok:true};
   }
   throw Error(`Unexpected gcloud call: ${args.join(' ')}`);
  },
  resolveRuntime:async()=>({principal:'serviceAccount:runtime@example-project.iam.gserviceaccount.com'}),
  consume:async config=>{assert.equal(config.pubsub.subscription,subscription);calls.push(['consume']);},
  profile:async config=>{assert.equal(readJSON(config.tokenFile).scope,SCOPE);calls.push(['profile']);return mailbox;},
  ingress:async options=>{assert.equal(options.baseUrl,'https://auth.example.com');calls.push(['ingress']);return {redirectUri,listenPort:8765,beforeWebLink:async()=>true,cleanup:async()=>calls.push(['cleanup'])};},
  authorize:async(config,print,options)=>{
   assert.equal(options.expectedEmail,mailbox);assert.equal(config.oauth.redirectUri,redirectUri);assert.equal(typeof options.beforeWebLink,'function');
   calls.push(['authorize']);print('synthetic private link');atomicJSON(config.tokenFile,{scope:SCOPE,refresh_token:'fake'});
  },
  jev:model=>verifyJev(model,async (url,request)=>{
   calls.push(['jev']);assert.equal(model.consent,true);
   assert.equal(url,'https://api.typesafe.ai/v1/systemone');
   assert.equal(request.headers.Authorization,`Bearer ${key}`);
   assert.equal(JSON.parse(request.body).state.sender,'sales@example.com');
   return new Response(JSON.stringify({answers:{solicitation:{noul:0.9}}}));
  }),
 };
 return {dir,io,deps,configFile,calls,output};
}

test('fresh interactive workflow reaches verified dry-run readiness without starting an app',async t=>{
 const {io,deps,configFile,calls,output}=fixture(t);
 await runSetup({configFile,io,deps});
 const config=loadConfig(configFile);
 assert.equal(config.apply,false);
 assert.equal(config.pubsub.topic,topic);
 assert.equal(config.expectedMailbox,mailbox);
 assert.equal(config.oauth.redirectUri,redirectUri);
 assert.equal(config.model.consent,true);
 assert.equal(fs.statSync(config.model.keyFile).mode&0o777,0o600);
 assert.ok(calls.find(c=>c[1]==='services'&&c.includes(`--project=${project}`)&&c.includes('--account=provisioner@example.com')));
 const actions=calls.map(c=>c[0]);
 assert.ok(actions.indexOf('ingress')<actions.indexOf('authorize'));
 assert.ok(actions.indexOf('authorize')<actions.indexOf('cleanup'));
 assert.ok(actions.includes('profile')&&actions.includes('consume')&&actions.includes('jev'));
 assert.deepEqual(fs.readdirSync(config.stateDir),[]);
 assert.match(output.join('\n'),/Ready for dry-run/);
 assert.doesNotMatch(output.join('\n'),new RegExp(key));
});

test('a Cloud write that was not observed on readback blocks all following steps',async t=>{
 const {io,deps,configFile,output}=fixture(t);
 const run=args=>args[2]==='get-iam-policy'?{ok:true,data:{bindings:[]}}:deps.run(args);
 const no=()=>assert.fail('Cloud verification must succeed first');
 await assert.rejects(runSetup({configFile,io,deps:{...deps,run,consume:no,ingress:no,jev:no}}),/Cloud readback did not verify/);
 assert.equal(loadConfig(configFile).pubsub.subscription,'');
 assert.doesNotMatch(output.join('\n'),/Ready for dry-run/);
});

test('provisioned Cloud resources are freshly described before retrying the failed runtime permission check',async t=>{
 const {io,deps,configFile,calls}=fixture(t);
 await assert.rejects(runSetup({configFile,io,deps:{...deps,consume:async()=>{throw Error('IAM has not propagated');}}}),/could not verify pubsub\.subscriptions\.consume/);
 assert.equal(loadConfig(configFile).pubsub.subscription,'');
 calls.length=0;
 await runSetup({configFile,io,deps});
 assert.equal(loadConfig(configFile).pubsub.subscription,subscription);
 const described=calls.findIndex(c=>c.slice(1,5).join(' ')===`pubsub subscriptions describe ${subscription}`);
 assert.ok(described>=0&&described<calls.findIndex(c=>c[0]==='consume'));
 assert.ok(!calls.some(c=>c.includes('enable')||c.includes('create')||c.includes('add-iam-policy-binding')));
});

test('a compatible installation rechecks Gmail, Pub/Sub metadata, subscriber and Jev without changes or prompts',async t=>{
 const {io,deps,configFile,calls,output}=fixture(t);
 await runSetup({configFile,io,deps});
 calls.length=0;output.length=0;
 const no=()=>assert.fail('No provisioning, consent, ingress or secret intake on resume');
 await runSetup({configFile,io:{...io,ask:no,secret:no,confirm:no},deps:{...deps,authorize:no,ingress:no}});
 assert.deepEqual(calls.filter(c=>c[0]!=='gcloud').map(c=>c[0]).sort(),['consume','jev','profile']);
 assert.ok(calls.some(c=>c.slice(1,5).join(' ')===`pubsub subscriptions describe ${subscription}`));
 assert.ok(!calls.some(c=>c.includes('enable')||c.includes('create')||c.includes('add-iam-policy-binding')));
 assert.match(output.join('\n'),/Ready for dry-run/);
});

test('denied Jev verification preserves the prior config and leaves no durable key or worker state',async t=>{
 const {io,deps,configFile,output}=fixture(t);
 const jev=model=>verifyJev(model,async()=>new Response(null,{status:401}));
 await assert.rejects(runSetup({configFile,io,deps:{...deps,jev}}),/Jev verification failed/);
 const config=loadConfig(configFile);
 assert.equal(config.model.consent,false);
 assert.equal(config.model.keyFile,undefined);
 assert.ok(!fs.readdirSync(`${configFile}.setup`).some(name=>name.includes('jev')));
 assert.deepEqual(fs.readdirSync(config.stateDir),[]);
 assert.doesNotMatch(output.join('\n'),/Ready for dry-run/);
});

test('the real authorizer in installer mode refuses to replace a token under its existing lock',async t=>{
 const {io,deps,configFile}=fixture(t);
 await runSetup({configFile,io,deps});
 const config=loadConfig(configFile);
 const saved=fs.readFileSync(config.tokenFile);
 await assert.rejects(googleAuthorize(config,()=>assert.fail('No sign-in link'),{
  requireNewToken:true, createAuth:()=>assert.fail('No new OAuth exchange'),
 }),/not replace an existing Gmail token/i);
 assert.deepEqual(fs.readFileSync(config.tokenFile),saved);
});

test('invalid answers are rejected, including a non-HTTPS route and an OAuth client from another project',async t=>{
 const {dir,io,deps,configFile,output}=fixture(t);
 const wrong=path.join(dir,'wrong.json');
 const other=readJSON(path.join(dir,'downloaded.json'));
 other.web.project_id='unrelated-project';
 atomicJSON(wrong,other);
 const invalid={mailbox:'owner@',project:'--project=other',ingress:'http://auth.example.com',client:wrong};
 const print=io.print;
 const attempt=async prompt=>{
  const item=[[/Gmail mailbox/,'mailbox'],[/Google Cloud project/,'project'],[/HTTPS base URL/,'ingress'],[/OAuth client JSON/,'client']].find(([re])=>re.test(prompt));
  if(item&&Object.hasOwn(invalid,item[1])){const v=invalid[item[1]];delete invalid[item[1]];return v;}
  return io.ask(prompt);
 };
 await runSetup({configFile,io:{...io,print,ask:attempt},deps});
 assert.match(output.join('\n'),/Use the intended Gmail address/);
 assert.match(output.join('\n'),/Use a listed project ID/);
 assert.match(output.join('\n'),/Enter an approved HTTPS DNS origin/);
 assert.match(output.join('\n'),/Use a private mode-0600 Google Web client/);
});

test('the command rejects piped setup before reading credentials or writing config',async t=>{
 const {configFile}=fixture(t);
 const {spawnSync}=await import('node:child_process');
 const cli=new URL('../bin/setup.js',import.meta.url);
 const result=spawnSync(process.execPath,[cli.pathname,'--config',configFile],{input:'not-a-terminal\n',encoding:'utf8'});
 assert.equal(result.status,1);
 assert.match(result.stderr,/private interactive terminal/);
 assert.equal(fs.existsSync(configFile),false);
});

test('missing and blocked CLI are distinguished, then setup resumes without collecting a Cloud code',async t=>{
 const {io,deps,configFile,output}=fixture(t);
 let versions=0, signedIn=false;
 const run=(args,env)=>{
  if(args[0]==='version'&&++versions<=2)return {ok:false,notInstalled:versions===1};
  if(args.slice(0,2).join(' ')==='auth list'){
   if(!signedIn)return {ok:true,data:[]};
   assert.equal(env.CLOUDSDK_CONFIG,path.join(`${configFile}.setup`,'gcloud'));
  }
  return deps.run(args);
 };
 await runSetup({configFile,io,deps:{...deps,run,login:async env=>{
  assert.equal(fs.statSync(env.CLOUDSDK_CONFIG).mode&0o777,0o700);
  signedIn=true;return true;
 }}});
 assert.match(output.join('\n'),/Google Cloud CLI is missing/);
 assert.match(output.join('\n'),/Google Cloud CLI is present but blocked/);
 assert.match(output.join('\n'),/directly into gcloud/);
});

test('a mismatched existing Gmail grant stops without launching OAuth or requesting a model key',async t=>{
 const {io,deps,configFile,output}=fixture(t);
 await runSetup({configFile,io,deps});
 const config=loadConfig(configFile), prior=fs.readFileSync(config.tokenFile);
 output.length=0;
 const no=()=>assert.fail('Do not reach any provisioning, ingress, consent or key steps');
 await assert.rejects(runSetup({configFile,io:{...io,ask:no,secret:no,confirm:no},deps:{...deps,run:no,ingress:no,authorize:no,jev:no,profile:async()=> 'other@example.com'}}),/does not match the expected mailbox/);
 assert.deepEqual(fs.readFileSync(config.tokenFile),prior);
 assert.doesNotMatch(output.join('\n'),/Ready for dry-run/);
});

test('a consented OpenAI installation explicitly consents to Jev and persists the verified model',async t=>{
 const {io,deps,configFile,calls}=fixture(t);
 await runSetup({configFile,io,deps});
 const previous=loadConfig(configFile);
 atomicJSON(configFile,{...previous,model:{provider:'openai',consent:true,keyEnv:'OPENAI_API_KEY',model:'existing-openai'}});
 const old=process.env.JEV_API_KEY;process.env.JEV_API_KEY=key;
 t.after(()=>{if(old===undefined)delete process.env.JEV_API_KEY;else process.env.JEV_API_KEY=old;});
 calls.length=0;
 await runSetup({configFile,io,deps});
 assert.ok(!calls.some(c=>c.includes('enable')||c.includes('create')||c.includes('add-iam-policy-binding')));
 assert.ok(calls.some(c=>c[0]==='approve'&&c[1].startsWith('Approve Jev')));
 assert.deepEqual(loadConfig(configFile).model,{provider:'jev',consent:true,keyEnv:'JEV_API_KEY',model:'jev-latest'});
});

test('effective gcloud impersonation or credential and endpoint overrides block provisioning',async t=>{
 for(const config of [{auth:{impersonate_service_account:'fake-secret-value'}},{auth:{credential_file_override:'fake-secret-value'}},{api_endpoint_overrides:{pubsub:'fake-secret-value'}}]){
  const {io,deps,configFile,calls,output}=fixture(t);
  const run=args=>args[0]==='config'?{ok:true,data:config}:deps.run(args);
  await assert.rejects(runSetup({configFile,io,deps:{...deps,run}}),e=>/overrides/.test(e.message)&&!e.message.includes('fake-secret-value'));
  assert.ok(!calls.some(c=>c.includes('enable')||c.includes('add-iam-policy-binding')));
  assert.doesNotMatch(output.join('\n'),/fake-secret-value/);
 }
});

test('unproven or mismatched ADC principals do not result in any automatic role grant',async t=>{
 for(const principal of [null,'user:other@example.com']){
  const {io,deps,configFile,calls}=fixture(t);
  await assert.rejects(runSetup({configFile,io,deps:{...deps,resolveRuntime:async()=>({principal})}}),/worker.*identity|principal.*match/i);
  assert.ok(!calls.some(c=>c.includes('enable')||c.includes('add-iam-policy-binding')));
 }
});

test('configured consume access cannot stand in for read-only topic and pull type verification',async t=>{
 const {io,deps,configFile,calls,output}=fixture(t);
 await runSetup({configFile,io,deps});
 fs.unlinkSync(path.join(`${configFile}.setup`,'resume.json'));
 calls.length=0;output.length=0;
 const run=args=>args.slice(0,3).join(' ')==='pubsub subscriptions describe'?{ok:true,data:{name:subscription,topic,pushConfig:{pushEndpoint:'https://other.example.com'}}}:deps.run(args);
 await assert.rejects(runSetup({configFile,io,deps:{...deps,run}}),/not a pull subscription/i);
 assert.ok(!calls.some(c=>c.includes('add-iam-policy-binding')));
 assert.doesNotMatch(output.join('\n'),/Ready for dry-run/);
});

test('a saved Pub/Sub checkpoint cannot mask unavailable or changed remote subscription metadata',async t=>{
 for(const [result,expected] of [
  [{ok:false},/pubsub\.subscriptions\.get/],
  [{missing:true},/Restore .*subscription/],
  [{ok:true,data:{name:'wrong',topic}},/exact Pub\/Sub resource/],
  [{ok:true,data:{name:subscription,topic:'other'}},/different topic/],
  [{ok:true,data:{name:subscription,topic,bigqueryConfig:{table:'example'}}},/not a pull subscription/],
  [{ok:true,data:{name:subscription,topic,detached:true}},/detached/],
 ]){
  const {io,deps,configFile,calls,output}=fixture(t);
  await runSetup({configFile,io,deps});
  calls.length=0;output.length=0;
  const run=args=>args.slice(0,4).join(' ')===`pubsub subscriptions describe ${subscription}`?result:deps.run(args);
  await assert.rejects(runSetup({configFile,io,deps:{...deps,run}}),expected);
  assert.ok(!calls.some(c=>c[0]==='consume'||c[0]==='jev'||c.includes('enable')||c.includes('create')||c.includes('add-iam-policy-binding')));
  assert.doesNotMatch(output.join('\n'),/Ready for dry-run/);
 }
});

test('configuration parse failures do not print synthetic sensitive input',async t=>{
 const {io,deps,configFile,output}=fixture(t);
 const synthetic='SENSITIVE_SYNTHETIC_DATA';
 fs.writeFileSync(configFile,synthetic,{mode:0o600});
 await assert.rejects(runSetup({configFile,io,deps}),e=>/invalid json/i.test(e.message)&&!e.message.includes(synthetic));
 assert.doesNotMatch(output.join('\n'),new RegExp(synthetic));
});

test('interactive CLI redacts malformed JSON on stderr in a real PTY',async t=>{
 const {configFile}=fixture(t);
 const synthetic='"private-synthetic-credential" trailing input';
 fs.writeFileSync(configFile,synthetic,{mode:0o600});
 const {spawnSync}=await import('node:child_process');
 const shellQuote=value=>`'${value.replaceAll("'","'\\''")}'`;
 const command=[process.execPath,new URL('../bin/setup.js',import.meta.url).pathname,'--config',configFile].map(shellQuote).join(' ');
 const result=spawnSync('script',['-qec',command,'/dev/null'],{input:'',encoding:'utf8',timeout:15000});
 if(result.error?.code==='ENOENT')return t.skip('Linux util-linux script command unavailable');
 assert.equal(result.status,1);
 assert.match(result.stdout,/Invalid JSON in private file/);
 assert.doesNotMatch(result.stdout+result.stderr,/private-synthetic-credential|trailing input/);
});

test('separate fresh configs can select disjoint proposed IDs without touching Cloud resources',async t=>{
 const proposed=[];
 for(let i=0;i<2;i++){
  const {io,deps,configFile,calls}=fixture(t);
  const ask=prompt=>/Pub\/Sub (topic|subscription) ID/.test(prompt)?'':io.ask(prompt);
  const resolveRuntime=async config=>{proposed.push(config.pubsub);throw Error('synthetic stop after choosing the resource IDs');};
  await assert.rejects(runSetup({configFile,io:{...io,ask:async p=>ask(p)},deps:{...deps,resolveRuntime}}),/synthetic stop/);
  assert.ok(!calls.some(c=>c.includes('enable')||c.includes('create')||c.includes('add-iam-policy-binding')));
 }
 assert.notEqual(proposed[0].topic,proposed[1].topic);
 assert.notEqual(proposed[0].subscription,proposed[1].subscription);
});

test('separately provisioned access can be verified read-only when ADC identity is unavailable',async t=>{
 const {configFile,io,deps,calls}=fixture(t);
 await runSetup({configFile,io,deps});
 const configured=loadConfig(configFile);
 atomicJSON(configFile,{...configured,pubsub:{topic:'',subscription:'',keyFile:''}});
 fs.unlinkSync(path.join(`${configFile}.setup`,'resume.json'));
 calls.length=0;
 await runSetup({configFile,io,deps:{...deps,resolveRuntime:async()=>({principal:null})}});
 assert.ok(calls.some(c=>c[0]==='approve'&&c[1].includes('belong to this installation')));
 assert.ok(calls.some(c=>c[0]==='consume'));
 assert.ok(!calls.some(c=>c.includes('enable')||c.includes('create')||c.includes('add-iam-policy-binding')));
 assert.deepEqual(loadConfig(configFile).pubsub,configured.pubsub);
});

test('post-provision consume checks use the exact runtime client and exact subscription',async t=>{
 const {configFile,io,deps}=fixture(t);
 const requests=[];
 const client={async request(options){requests.push(options);return {data:{permissions:['pubsub.subscriptions.consume']}};}};
 const {consume,...fixtures}=deps;
 await runSetup({configFile,io,deps:{...fixtures,resolveRuntime:async()=>({client,principal:'serviceAccount:runtime@example-project.iam.gserviceaccount.com'})}});
 assert.equal(requests.length,1);
 assert.equal(requests[0].url,`https://pubsub.googleapis.com/v1/${subscription}:testIamPermissions`);
 assert.deepEqual(requests[0].data,{permissions:['pubsub.subscriptions.consume']});
});
