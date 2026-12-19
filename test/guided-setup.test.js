import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {cloudShellHandoff, consoleAccessHandoff, inspectGcloud, setupPlan, provisionCloud, parseOptions} from '../src/guided-setup.js';
const project='example-project';
const input={project,mailbox:'owner@example.com',config:'/private/config.json',topic:'gmail-solicitations',subscription:'gmail-solicitations-worker'};

test('three steps by default, with a direct IAM link and no invented sign-in URL',()=>{
 const plan=setupPlan(input,{oauthMode:'web',client:false,token:false,cloudAccess:false});
 assert.deepEqual(plan.steps.map(x=>x.step),[1,2,3]);
 assert.equal(plan.steps[0].links.iam,`https://console.cloud.google.com/iam-admin/iam?project=${project}`);
 assert.match(plan.steps[0].next,/browser/i);
 assert.match(plan.steps[0].cloudShellCommand,/--cloud-shell/);
 assert.match(plan.steps[0].cloudAccessCommand,/--cloud-access/);
 assert.match(plan.steps[1].next,/Web application/);
 assert.equal(plan.steps[1].signInUrl,undefined);
 assert.match(plan.steps[2].next,/dry-run/);
});

test('existing grant is not sent through consent; different topic project fails closed',()=>{
 assert.match(setupPlan(input,{client:true,token:true}).steps[1].next,/reuse/i);
 assert.throws(()=>setupPlan(input,{topic:'projects/a-different-project/topics/topic'}),/project/i);
 assert.throws(()=>parseOptions(['--project',project,'--mailbox','owner@example.com','--provision']),/subscriber/i);
 assert.throws(()=>parseOptions(['--project','other;project','--mailbox','owner@example.com']),/project/i);
});

test('provision uses only explicit project, narrow roles and validates existing subscription topic',()=>{
 const commands=[];
 const state={exists:false,wrong:false};
 function run(args){commands.push(args);const cmd=args.slice(0,3).join(' ');
  if(cmd.endsWith('describe')) return state.exists?{ok:true,data:{topic:`projects/${state.wrong?'other-project':project}/topics/${input.topic}`}}:{ok:false,missing:true};
  if(args.includes('get-iam-policy'))return {ok:true,data:{bindings:[]}};
  return {ok:true};
 }
 const opts={...input,subscriber:'serviceAccount:worker@example-project.iam.gserviceaccount.com'};
 const output=provisionCloud(opts,run);
 assert.equal(output.subscription,`projects/${project}/subscriptions/${input.subscription}`);
 assert.ok(commands.every(a=>a.includes(`--project=${project}`)));
 assert.ok(commands.some(a=>a.includes('--role=roles/pubsub.publisher')));
 assert.ok(commands.some(a=>a.includes('--role=roles/pubsub.subscriber')));
 state.exists=true; state.wrong=true; commands.length=0;
 assert.throws(()=>provisionCloud(opts,run),/subscription.*different topic/i);
 assert.ok(!commands.some(a=>a.includes('add-iam-policy-binding')));
});

test('access denial is not mistaken for missing resource',()=>{
 const calls=[];
 assert.throws(()=>provisionCloud({...input,subscriber:'user:worker@example.com'},args=>{calls.push(args);return args.includes('describe')?{ok:false,missing:false}:{ok:true};}),/topic/i);
 assert.ok(!calls.some(a=>a.includes('create')));
});

test('gcloud preflight distinguishes dependency, sign-in and project access',()=>{
 assert.equal(inspectGcloud(input,()=>({ok:false,notInstalled:true})),'missing');
 assert.equal(inspectGcloud(input,()=>({ok:false})),'unavailable');
 for(const [accounts,allowed,expected] of [
  [[],false,'not-signed-in'],
  [[{account:'agent@example.com',status:'ACTIVE'}],false,'project-not-readable'],
  [[{account:'agent@example.com',status:'ACTIVE'}],true,'project-readable'],
 ]){
  const result=inspectGcloud(input,args=>({version:{ok:true},auth:{ok:true,data:accounts},projects:{ok:allowed}}[args[0]]));
  assert.equal(result,expected);
 }
 assert.equal(inspectGcloud({...input,provisioner:'user:agent@example.com'},args=>{
  if(args[0]==='version')return {ok:true};
  if(args[0]==='auth')return {ok:true,data:[{account:'agent@example.com',status:''}]};
  assert.ok(args.includes('--account=agent@example.com'));return {ok:true};
 }),'project-readable');
});

test('real setup CLI resumes without overwriting config or starting a worker',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'guided-setup-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'config.json');
 const bin=fileURLToPath(new URL('../bin/guided-setup.js',import.meta.url));
 const run=(...extra)=>spawnSync(process.execPath,[bin,'--config',file,'--project',project,'--mailbox',input.mailbox,...extra],{encoding:'utf8',env:{...process.env,PATH:dir},timeout:15000});
 const plan=run();assert.equal(plan.status,0,plan.stderr);
 assert.deepEqual(JSON.parse(plan.stdout).steps.map(x=>x.step),[1,2,3]);
 assert.equal(JSON.parse(plan.stdout).steps[0].gcloudStatus,'missing');
 const missing=run('--provision','--subscriber','user:worker@example.com');
 assert.notEqual(missing.status,0);
 assert.match(missing.stderr,/gcloud\) is not installed.*sdk\/docs\/install/);
 const saved=run('--use-existing');assert.equal(saved.status,0,saved.stderr);
 assert.equal(JSON.parse(saved.stdout).provisioned,false);
 const c=JSON.parse(fs.readFileSync(file));
 assert.equal(c.pubsub.topic,`projects/${project}/topics/${input.topic}`);
 assert.equal(c.apply,false);assert.equal(c.model.provider,'jev');assert.equal(c.model.consent,false);
 assert.equal(JSON.parse(plan.stdout).local.jevConfigured,false);
 assert.match(JSON.parse(plan.stdout).steps[2].jevCommand,/--enable-jev/);
 assert.deepEqual(fs.readdirSync(c.stateDir),[]);
 assert.equal(fs.existsSync(c.tokenFile),false);
 fs.writeFileSync(c.oauthClientFile,JSON.stringify({installed:{project_id:project,client_id:'synthetic.apps.googleusercontent.com',client_secret:'synthetic',auth_uri:'https://accounts.google.com/o/oauth2/auth',token_uri:'https://oauth2.googleapis.com/token'}}),{mode:0o600});
 const remote=JSON.parse(run().stdout);
 assert.equal(remote.local.oauthClientReady,true);
 assert.equal(remote.steps[1].command,undefined);
 const blocked=run('--authorize');
 assert.notEqual(blocked.status,0);
 assert.match(blocked.stderr,/Browser-only remote setup requires Web OAuth/);
 assert.equal(blocked.stdout,'');
 assert.match(JSON.parse(run('--browser','local').stdout).steps[1].command,/--authorize/);
 assert.equal(fs.existsSync(c.tokenFile),false);
 assert.notEqual(run('--verify').status,0);
 assert.notEqual(run('--topic','other-topic','--use-existing').status,0);
 assert.equal(JSON.parse(fs.readFileSync(file)).pubsub.topic,c.pubsub.topic);
});

test('Cloud Shell block runs without remote login, and refuses mismatched subscriptions before granting IAM',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'guided-cloud-shell-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const marker=path.join(dir,'iam-called');
 fs.writeFileSync(path.join(dir,'gcloud'),`#!/bin/sh
[ "$1" = --project=example-project ] || exit 20
case "$*" in
 *'--format=value(topic)'*) printf '%s\\n' "$TEST_TOPIC";;
 *'add-iam-policy-binding'*) printf 'yes\\n' >> "$MARKER";;
esac
`,{mode:0o700});
 const handoff=cloudShellHandoff({...input,subscriber:'user:worker@example.com'});
 assert.equal(handoff.cloudShellUrl,'https://shell.cloud.google.com/');
 assert.doesNotMatch(handoff.block,/ssh|gcloud auth|tmux/);
 const execute=topic=>spawnSync('/bin/bash',['-c',handoff.block],{encoding:'utf8',env:{PATH:`${dir}:/usr/bin:/bin`,MARKER:marker,TEST_TOPIC:topic}});
 assert.notEqual(execute('projects/other-project/topics/another-topic').status,0);
 assert.equal(fs.existsSync(marker),false);
 const good=execute(`projects/${project}/topics/${input.topic}`);
 assert.equal(good.status,0,good.stderr);assert.match(good.stdout,/Cloud setup complete/);
 assert.equal(fs.readFileSync(marker,'utf8'),'yes\nyes\n');
});

test('Console handoff generates project links and resumes with the named account without reenabling APIs',()=>{
 const o={...input,provisioner:'user:agent@example.com',subscriber:'user:worker@example.com',apisEnabled:true};
 const message=consoleAccessHandoff(o);
 assert.match(message,/\/apis\/library\/gmail.googleapis.com\?project=example-project/);
 assert.match(message,/\/apis\/library\/pubsub.googleapis.com\?project=example-project/);
 assert.match(message,/\/iam-admin\/iam\?project=example-project/);
 assert.match(message,/agent@example.com.*roles\/pubsub.admin/);
 assert.throws(()=>consoleAccessHandoff(input),/agent-controlled/);
 const cmd=setupPlan(o).steps[0].afterConsoleGrantCommand;
 assert.match(cmd,/--apis-enabled.*--provisioner 'user:agent@example.com'/);
 const calls=[];
 provisionCloud(o,args=>{calls.push(args);return {ok:true,data:args.includes('describe')?{topic:`projects/${project}/topics/${input.topic}`}:{bindings:[]}};});
 assert.ok(calls.every(args=>args.includes('--account=agent@example.com')&&args[0]==='pubsub'));
});

test('remote browser is the default; Web and explicit Desktop opt-ins are the only fresh link paths',()=>{
 const base=parseOptions(['--project',project,'--mailbox',input.mailbox]);
 assert.equal(base.browser,'remote');
 assert.equal(setupPlan(base,{oauthMode:'desktop',client:true}).steps[1].command,undefined);
 assert.match(setupPlan(base,{oauthMode:'web',client:true}).steps[1].command,/--authorize/);
 for(const browser of ['local','ssh']){
  assert.match(setupPlan({...base,browser},{oauthMode:'desktop',client:true}).steps[1].command,new RegExp(browser));
 }
 assert.equal(setupPlan(base,{oauthMode:'desktop',client:true,token:true}).steps[1].command,undefined);
});

test('legacy setup cannot filter without Jev; activation saves only after synthetic scoring succeeds',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'guided-jev-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const bin=fileURLToPath(new URL('../bin/guided-setup.js',import.meta.url));
 const filter=fileURLToPath(new URL('../bin/gmail-filter.js',import.meta.url));
 const file=path.join(dir,'config.json'),mock=path.join(dir,'mock.mjs'),key=path.join(dir,'jev-api-key');
 fs.writeFileSync(key,'synthetic-jev-key\n',{mode:0o600});
 fs.writeFileSync(mock,`globalThis.fetch=async (url, options)=>{
 if(url!=='https://api.typesafe.ai/v1/systemone'||options.headers.Authorization!=='Bearer synthetic-jev-key'||JSON.parse(options.body).state.sender!=='sales@example.com') throw Error('Unexpected request');
 return new Response(JSON.stringify({answers:{solicitation:{noul:0.91}}}),{status:process.env.TEST_JEV_FAIL==='1'?403:200});
 };`);
 const run=(args,fail='0',exe=bin)=>spawnSync(process.execPath,['--import',mock,exe,'--config',file,...args],{env:{...process.env,PATH:dir,JEV_API_KEY:'',TEST_JEV_FAIL:fail},encoding:'utf8',timeout:15000});
 const base=['--project',project,'--mailbox',input.mailbox];
 assert.equal(run(base).status,0);
 const c=JSON.parse(fs.readFileSync(file));c.model.provider='none';fs.writeFileSync(file,JSON.stringify(c));
 const stopped=run(['watch','--dry-run'],'0',filter);
 assert.match(stopped.stderr,/Jev is required/);
 assert.match(run([...base,'--enable-jev']).stderr,/JEV_API_KEY/);
 const enable=[...base,'--enable-jev','--jev-key-file',key];
 const failed=run(enable,'1');assert.match(failed.stderr,/Jev verification failed/);
 assert.equal(JSON.parse(fs.readFileSync(file)).model.provider,'none');
 const success=run(enable);assert.equal(success.status,0,success.stderr);
 assert.equal(JSON.parse(success.stdout).jevScoringVerified,true);
 assert.doesNotMatch(success.stdout,/synthetic-jev-key/);
 const updated=JSON.parse(fs.readFileSync(file));
 assert.deepEqual(updated,{...c,model:{provider:'jev',consent:true,keyEnv:'JEV_API_KEY',model:'jev-latest',keyFile:key}});
 assert.deepEqual(fs.readdirSync(updated.stateDir),[]);
});
