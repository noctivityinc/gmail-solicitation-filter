import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {isDeepStrictEqual} from 'node:util';
import {google} from 'googleapis';
import {SCOPE, authorize, credentials, renewedGmailProfile} from './auth.js';
import {oauthConfig} from './oauth-config.js';
import {modelKey, verifyJev} from './model.js';
import {setupSlack} from './setup-slack.js';
import {atomicData, atomicJSON, defaultConfig, loadConfig, lock, outsideRepo, privateFile, readJSON, setup, validMailbox} from './storage.js';
import {GCLOUD_INSTALL_URL, consoleAccessHandoff, gcloud, parseOptions, provisionCloud, setupPlan} from './guided-setup.js';

const validProject=/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const validResource=/^(?!goog)[a-zA-Z][a-zA-Z0-9._~-]{2,254}$/i;
const validEmail=/^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const validMember=/^(?:user|serviceAccount):[a-zA-Z0-9._+%-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const accountId=/^[A-F0-9]{6}(?:-[A-F0-9]{6}){2}$/;
const gmailError='Gmail profile verification failed. Check the Gmail API and grant. The installer will not replace an existing token; see docs/terminal-setup.md.';
const consumeError='Worker credentials could not verify pubsub.subscriptions.consume on the configured subscription.';
const noSecret='Setup stopped. Rerun the same command to resume.';

function exists(file){return !!fs.lstatSync(file,{throwIfNoEntry:false});}
function requirePrivateDir(dir){
 const s=fs.lstatSync(dir);
 if(!s.isDirectory()||(s.mode&0o077)||s.uid!==process.getuid())throw Error('Use a private, non-symlink config/installer directory owned by this login (mode 700).');
}
function readPrivate(file){
 outsideRepo(file);privateFile(file);
 if(fs.statSync(file).size>128*1024)throw Error('Credential/state file is too large');
 return readJSON(file);
}
function persistNew(file,data){atomicData(file,data,{noReplace:true});}
async function validated(ask, print, prompt, isValid, guidance){
 for(;;){const value=(await ask(prompt)).trim();if(isValid(value))return value;print(guidance);}
}
function inferProject(config){
 const projects=[];
 for(const x of [config.pubsub.topic,config.pubsub.subscription])if(x)projects.push(x.split('/')[1]);
 if(exists(config.oauthClientFile)){
  let client;
  try{const json=readPrivate(config.oauthClientFile);client=json?.web||json?.installed;}catch{throw Error('The configured OAuth client is not a readable private JSON file. Preserve it and correct the configured path before resuming.');}
  if(!validProject.test(client?.project_id||''))throw Error('The configured OAuth client has no valid project ID; correct the private config without discarding existing credentials.');
  projects.push(client.project_id);
 }
 if(projects.some(p=>!validProject.test(p)||p!==projects[0]))throw Error('Configured Gmail OAuth and Pub/Sub projects do not match; use a separate configuration or correct the mismatch before proceeding.');
 return projects[0];
}
async function verifyMailbox(config,mailbox,getProfile){
 let email;
 try{email=await getProfile(config);}catch{throw Error(gmailError);}
 if(typeof email!=='string'||email.toLowerCase()!==mailbox.toLowerCase())throw Error('Authorized Gmail mailbox does not match the expected mailbox. No token was replaced.');
}
function cloudEnvironment(){
 const env={...process.env};
 if(Object.keys(env).some(key=>/^CLOUDSDK_(AUTH_|API_ENDPOINT_OVERRIDES_|CORE_UNIVERSE_DOMAIN$)/.test(key)))throw Error('Remove Cloud CLI authentication or endpoint overrides before selecting a provisioning account.');
 return env;
}
function verifyCloudConfig(run){
 const result=run(['config','list']);
 const obj=v=>v&&typeof v==='object'&&!Array.isArray(v);
 const c=result.data;
 if(!result.ok||!obj(c))throw Error('Cannot verify effective Google Cloud CLI configuration.');
 const active=value=>![null,false,undefined,'','false','False'].includes(value);
 for(const section of ['auth','api_endpoint_overrides']){
  const fields=c[section];
  if(fields!==undefined&&fields!==null&&(!obj(fields)||Object.values(fields).some(active)))throw Error('The selected Cloud CLI profile has authentication or endpoint overrides. Use a normal signed-in profile without overrides.');
 }
 if(Object.entries(c).some(([key,value])=>/^(auth|api_endpoint_overrides)[/.]/.test(key)&&active(value))||
    (active(c.core?.universe_domain)&&c.core.universe_domain!=='googleapis.com'))throw Error('The selected Cloud CLI profile has authentication or endpoint overrides.');
}
function login(env){
 const interactive={...env};delete interactive.CLOUDSDK_CORE_DISABLE_PROMPTS;
 const r=spawnSync('gcloud',['auth','login','--no-launch-browser'],{stdio:'inherit',env:interactive});
 return r.status===0;
}
function projectFromList(item){return validProject.test(item?.projectId||'')&&(!item.lifecycleState||item.lifecycleState==='ACTIVE');}

async function cloudAccount(io,deps,installerDir,state,save){
 const {ask,confirm,print}=io;
 const base=cloudEnvironment();
 const loginDir=path.join(installerDir,'gcloud');
 const privateEnv={...base,CLOUDSDK_CONFIG:loginDir};delete privateEnv.CLOUDSDK_ACTIVE_CONFIG_NAME;
 let isolated=state.cloudLogin==='private';
 let env=isolated?privateEnv:base;
 let run=args=>deps.run(args,env);
 for(;;){
  const version=run(['version']);
  if(version.ok)break;
  print(version.notInstalled?`Google Cloud CLI is missing. Install it on this VM: ${GCLOUD_INSTALL_URL}`:`Google Cloud CLI is present but blocked; fix its execution or configuration on this VM: ${GCLOUD_INSTALL_URL}`);
  if(!await confirm('Retry the Google Cloud CLI check now?'))throw Error(noSecret);
 }
 function list(){
  verifyCloudConfig(run);
  const r=run(['auth','list']);
  if(!r.ok||!Array.isArray(r.data))throw Error('Google Cloud CLI could not list authenticated accounts. Fix its local authentication configuration and rerun.');
  return r.data.filter(a=>validEmail.test(a?.account||''));
 }
 let accounts=list();
 if(isolated&&state.provisioner&&!accounts.some(a=>a.account===state.provisioner))accounts=[];
 if(!accounts.length){
  if(!await confirm('No usable gcloud login. Sign into Google Cloud in an isolated CLI profile on this VM now?'))throw Error(noSecret);
  fs.mkdirSync(loginDir,{recursive:true,mode:0o700});requirePrivateDir(loginDir);
  env=privateEnv;isolated=true;
  print('Open the link from gcloud. If Google supplies a verification code, enter it directly into gcloud in this private terminal only. This is Cloud sign-in, not Gmail consent.');
  save({cloudLogin:'private'});
  if(!await deps.login(env))throw Error('Google Cloud CLI sign-in did not complete. Rerun setup to try again.');
  accounts=list();
  if(!accounts.length)throw Error('No authenticated Google Cloud CLI account found after sign-in.');
 }
 let account=state.provisioner;
 if(account&&!accounts.some(a=>a.account===account))throw Error(`Previously selected Cloud account ${account} is not signed in in the selected CLI profile. Restore its login before resuming.`);
 if(!account){
  if(accounts.length===1){
   account=accounts[0].account;
   if(!await confirm(`Use ${account} as Google Cloud provisioner (not the worker or Gmail identity)?`))throw Error(noSecret);
  }else{
   print(`Authenticated Google Cloud CLI identities: ${accounts.map(a=>a.account).join(', ')}`);
   account=await validated(ask,print,'Google Cloud provisioning account',v=>accounts.some(a=>a.account===v),'Select an account from the displayed list.');
   if(!await confirm(`Use ${account} as the Google Cloud provisioner?`))throw Error(noSecret);
  }
 }
 save({provisioner:account,cloudLogin:isolated?'private':'existing'});
 return {account,run:args=>{
  if(!args.includes(`--account=${account}`))throw Error('Missing selected Cloud account on scoped request.');
  if(!list().some(a=>a.account===account))throw Error('The selected provisioning account is no longer authenticated.');
  return run(args);
 }};
}

async function chooseProject(io,state,save,anchor,account,run){
 const {ask,confirm,print}=io;
 const scoped=(args,project)=>run([...args,`--account=${account}`,...(project?[`--project=${project}`]:[])]);
 let project=state.project||anchor;
 if(project){
  if(!await confirm(`Use the existing setup project ${project}?`))throw Error(noSecret);
 }else{
  const listed=scoped(['projects','list']);
  if(!listed.ok||!Array.isArray(listed.data))throw Error('Cannot list Google Cloud projects with the selected account. Check its Cloud access and rerun.');
  const projects=listed.data.filter(projectFromList).map(p=>p.projectId);
  if(projects.length)print(`Accessible Google Cloud project IDs: ${projects.join(', ')}`);
  else print('No accessible active Google Cloud projects were listed.');
  project=await validated(ask,print,'Google Cloud project ID (enter a listed ID, or type new to create one)',v=>v==='new'||projects.includes(v),'Use a listed project ID or type new.');
  if(project==='new'){
   project=await validated(ask,print,'New project ID (6–30 lowercase letters, numbers or hyphens)',v=>validProject.test(v)&&!projects.includes(v),'Choose an unused valid project ID.');
   if(!await confirm(`Create Google Cloud project ${project} as ${account}?`))throw Error(noSecret);
   if(!scoped(['projects','create',project],project).ok)throw Error('Project creation failed or is not yet visible. Check organization policy or choose an existing project on retry.');
   save({project});
   if(await confirm(`Select an optional billing account to link to new project ${project}? Charges may apply.`)){
    const result=scoped(['billing','accounts','list','--filter=open=true'],project);
    if(!result.ok||!Array.isArray(result.data))throw Error('Cannot list accessible billing accounts; no billing link was attempted. Project was saved for resume.');
    const ids=result.data.filter(a=>a.open===true).map(a=>/^billingAccounts\/(.+)$/.exec(a.name||'')?.[1]).filter(id=>accountId.test(id||''));
    if(!ids.length)print('No open billing accounts were listed; no billing change was made.');
    else{
     print(`Accessible open billing account IDs: ${ids.join(', ')}`);
     const id=await validated(ask,print,'Billing account ID (or press Enter to skip)',v=>!v||ids.includes(v),'Use a listed billing account ID.');
     if(id&&await confirm(`Link billing account ${id} to project ${project}? Charges may apply.`)){
      if(!scoped(['billing','projects','link',project,`--billing-account=${id}`],project).ok)throw Error('Billing link did not complete; use the project Billing Console if needed, then rerun.');
      const info=scoped(['billing','projects','describe',project],project);
      if(!info.ok||info.data?.billingAccountName!==`billingAccounts/${id}`||info.data?.billingEnabled!==true)throw Error('Billing link could not be verified; check the project Billing Console before proceeding.');
     }
    }
   }
  }else if(!await confirm(`Use Google Cloud project ${project}?`))throw Error(noSecret);
 }
 const info=scoped(['projects','describe',project],project);
 if(!info.ok||info.data?.projectId!==project||!projectFromList(info.data))throw Error(`Google Cloud project ${project} is not active and readable as ${account}. Confirm the project IAM/access and retry.`);
 save({project});
 return project;
}

const scopes=['https://www.googleapis.com/auth/cloud-platform','https://www.googleapis.com/auth/pubsub'];
const requestOptions={timeout:15000,maxRedirects:0,retry:false};
async function bounded(operation){
 let timer;
 try{return await Promise.race([operation(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Google credential verification timed out.')),15000);})]);}
 finally{clearTimeout(timer);}
}
export async function resolveRuntime(config,{
 prove=false, env=process.env,
 createJWT=options=>new google.auth.JWT(options), createGoogleAuth=options=>new google.auth.GoogleAuth(options),
 isCompute=client=>client instanceof google.auth.Compute, isJWT=client=>client instanceof google.auth.JWT,
 verifyID=async(idToken,audience)=>(await new google.auth.OAuth2().verifyIdToken({idToken,audience})).getPayload(),
}={}){
 if(Object.keys(env).some(k=>/^(PUBSUB_EMULATOR_HOST|CLOUDSDK_API_ENDPOINT_OVERRIDES_PUBSUB|GOOGLE_CLOUD_UNIVERSE_DOMAIN|GCE_METADATA_(HOST|IP|ROOT)|NODE_GCE_METADATA_.+)$/.test(k)))throw Error('Remove emulator, endpoint and metadata overrides before verifying Pub/Sub runtime access.');
 const {keyFile,subscription}=config.pubsub;
 const adcFile=env.GOOGLE_APPLICATION_CREDENTIALS||env.google_application_credentials;
 let client,doc,file=keyFile||adcFile;
 if(file){
  try{doc=readPrivate(file);if(!doc||typeof doc!=='object'||Array.isArray(doc))throw Error();}
  catch{throw Error('Use a readable private Google runtime credential file outside the repository.');}
 }
 if(keyFile||doc?.type==='service_account'){
  try{
   if(doc?.type!=='service_account'||doc.token_uri!=='https://oauth2.googleapis.com/token'||(doc.universe_domain!==undefined&&doc.universe_domain!=='googleapis.com')||
     typeof doc.client_email!=='string'||!validMember.test(`serviceAccount:${doc.client_email}`)||typeof doc.private_key!=='string'||!doc.private_key)throw Error();
   client=createJWT({email:doc.client_email,key:doc.private_key,keyId:doc.private_key_id,scopes});
   const token=await bounded(()=>client.authorize());
   // A fresh OAuth token exchange authenticates Google's JWT issuer (client email) with this exact key.
   if(client.email!==doc.client_email||typeof token?.access_token!=='string'||!token.access_token)throw Error();
   return {client,principal:`serviceAccount:${client.email}`};
  }catch{throw Error('Google could not verify the selected private service account key.');}
 }
 try{client=await bounded(()=>createGoogleAuth({projectId:subscription.split('/')[1],scopes,...(doc?{credentials:doc}:{})}).getClient());}
 catch{throw Error('Could not load worker Application Default Credentials.');}
 if(!prove)return {client,principal:null};
 try{
  let email,type;
  if(isCompute(client)){
   const audience=`https://pubsub.googleapis.com/setup/${randomUUID()}`;
   const {email:attached,email_verified}=await bounded(async()=>verifyID(await client.fetchIdToken(audience),audience));
   if(email_verified!==true)throw Error();
   email=attached;type='serviceAccount';
  }else if(isJWT(client)&&!client.subject&&client.universeDomain==='googleapis.com'){
   const token=await bounded(()=>client.authorize());
   if(!token?.access_token)throw Error();
   email=client.email;type='serviceAccount';
  }else{
   const {data}=await bounded(()=>client.request({...requestOptions,url:'https://www.googleapis.com/oauth2/v2/userinfo'}));
   if(data?.verified_email!==true||typeof data.email!=='string')throw Error();
   email=data.email;type=email.endsWith('.gserviceaccount.com')?'serviceAccount':'user';
  }
  const principal=`${type}:${email}`;
  return {client,principal:validMember.test(principal)?principal:null};
 }catch{return {client,principal:null};}
}

async function consume(config,runtime){
 const {client}=runtime||await resolveRuntime(config);
 const permission='pubsub.subscriptions.consume';
 const {data}=await bounded(()=>client.request({...requestOptions,method:'POST',
  url:`https://pubsub.googleapis.com/v1/${config.pubsub.subscription}:testIamPermissions`,data:{permissions:[permission]}}));
 if(!Array.isArray(data?.permissions)||!data.permissions.includes(permission))throw Error(consumeError);
}

async function runtimeCredentials(io,deps,configFile,config,state,resources){
 const {ask,print}=io;
 let keyFile=config.pubsub.keyFile||state.runtimeKeyFile||'';
 if(!keyFile&&!state.subscriber){
  const value=(await ask('Runtime credential: press Enter for existing keyless/ADC credentials, or enter an existing private service account key JSON absolute path')).trim();
  if(value){
   try{
    keyFile=value;
    const resolved=outsideRepo(keyFile);
    const used=[configFile,config.oauthClientFile,config.tokenFile,config.stateDir,config.whitelistFile,config.model.keyFile].filter(Boolean).map(outsideRepo);
    if(used.includes(resolved))throw Error();
    readPrivate(keyFile);
   }catch{throw Error('Runtime key must be an existing mode-0600 Google service account JSON outside the repo, distinct from other config files. No key was created.');}
  }
 }
 const runtime=await deps.resolveRuntime({...config,pubsub:{...resources,keyFile}},{prove:true});
 const subscriber=keyFile?runtime.principal:state.subscriber||await validated(ask,print,'Worker ADC subscriber principal (user:EMAIL or serviceAccount:EMAIL; Enter for separately provisioned access)',v=>!v||validMember.test(v),'Enter the principal belonging to the worker runtime credential or press Enter.');
 if(keyFile&&!validMember.test(subscriber||''))throw Error('Google could not verify the selected private service account key.');
 if(runtime.principal&&subscriber&&runtime.principal!==subscriber)throw Error('The claimed worker principal does not match the verified runtime identity. No Cloud IAM was changed.');
 if(state.subscriber&&runtime.principal&&state.subscriber!==runtime.principal)throw Error('The worker runtime principal differs from the previously verified principal.');
 return {keyFile,subscriber:subscriber&&subscriber===runtime.principal?subscriber:null,runtime};
}

function assertResource(collection,result,resources){
 const item=result.data;
 const name=collection==='topics'?resources.topic:resources.subscription;
 if(item?.name!==name)throw Error('Cloud readback did not verify the exact Pub/Sub resource.');
 if(collection==='subscriptions'){
  if(item.topic!==resources.topic)throw Error('Existing subscription uses a different topic; choose another subscription.');
  if(item.detached===true)throw Error('Existing subscription is detached; restore access with an attached pull subscription in a separate configuration.');
  if(['pushConfig','bigqueryConfig','cloudStorageConfig','bigtableConfig'].some(key=>{
   const v=item[key];return v!=null&&(typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==0);
  }))throw Error('Existing subscription is not a pull subscription; choose another subscription.');
 }
}
class CloudMetadataAccessError extends Error {}
function describeResources(run,account,project,resources,{required=false}={}){
 const existing=new Set();
 for(const [collection,name] of [['topics',resources.topic],['subscriptions',resources.subscription]]){
  const result=run(['pubsub',collection,'describe',name,`--project=${project}`,`--account=${account}`]);
  if(result.missing){
   if(required)throw Error(`Configured Pub/Sub ${name} was not found. Restore the exact topic/subscription outside setup or use a separate config; setup will not reprovision it.`);
   continue;
  }
  if(!result.ok)throw new CloudMetadataAccessError(`Cannot read Pub/Sub metadata for ${name}. Ask an administrator to grant ${account} pubsub.${collection}.get on that resource, then rerun setup.`);
  assertResource(collection,result,resources);
  existing.add(name);
 }
 return existing;
}

async function cloudStep(io,deps,configFile,config,installerDir,state,save,update,anchor){
 async function finish(resources,keyFile,runtime){
  const next={...config,pubsub:{...config.pubsub,...resources,keyFile}};
  try{await deps.consume(next,runtime);}catch{throw Error(`${consumeError} Check the ADC/key used by the worker, have an authorized administrator grant the required access if needed, and rerun.`);}
  if(!isDeepStrictEqual(config.pubsub,next.pubsub))update(next);
  io.print('Verified pull subscription metadata and worker Pub/Sub consume permission.');
  return next;
 }
 function target(project,topic,subscription){
  const options=parseOptions(['--project',project,'--mailbox',state.mailbox,'--topic',topic,'--subscription',subscription,'--config',configFile]);
  const plan=setupPlan(options,config.pubsub);
  return {options,resources:{topic:plan.topic,subscription:plan.subscription}};
 }
 const knownTopic=config.pubsub.topic?.split('/')[3]||state.topic;
 const knownSub=config.pubsub.subscription?.split('/')[3]||state.subscription;
 const pinnedProject=state.project||anchor;
 const checkpoint=resources=>({version:1,delivery:'pull',...resources});
 const configured=!!(config.pubsub.topic&&config.pubsub.subscription);
 const {account,run}=await cloudAccount(io,deps,installerDir,state,save);
 if(pinnedProject&&knownTopic&&knownSub){
  const {resources}=target(pinnedProject,knownTopic,knownSub);
  const previouslyProvisioned=isDeepStrictEqual(state.pubsubMetadata,checkpoint(resources))&&typeof state.runtimeKeyFile==='string';
  if(configured||previouslyProvisioned){
   describeResources(run,account,pinnedProject,resources,{required:true});
   const keyFile=configured?config.pubsub.keyFile:config.pubsub.keyFile||state.runtimeKeyFile;
   save({topic:knownTopic,subscription:knownSub,runtimeKeyFile:keyFile,pubsubMetadata:checkpoint(resources)});
   return finish(resources,keyFile);
  }
 }
 if(state.pubsubMetadata!==undefined)throw Error('Saved Pub/Sub resource selection no longer matches the private setup state. Restore the selected resources/config or use a separate config; setup will not reprovision them.');
 const project=await chooseProject(io,state,save,anchor,account,run);
 const suffix=randomUUID().slice(0,8);
 const select=async(prompt,fallback)=>await validated(io.ask,io.print,`${prompt} (Enter for ${fallback})`,v=>!v||validResource.test(v),'Use a valid Pub/Sub resource ID, not a full path.')||fallback;
 const topic=knownTopic||await select('Pub/Sub topic ID',`gmail-solicitations-${suffix}`);
 const subscription=knownSub||await select('Pub/Sub subscription ID',`gmail-solicitations-worker-${suffix}`);
 const {options,resources}=target(project,topic,subscription);
 save({topic,subscription});
 io.print('Cloud provisioning and Pub/Sub runtime use separate credentials. On a VM, existing attached service-account ADC is preferred; gcloud login does not configure ADC. No key will be generated.');
 const {keyFile,subscriber,runtime}=await runtimeCredentials(io,deps,configFile,config,state,resources);
 if(!subscriber){
  const separatelyProvisioned='Worker ADC identity was not verified for automatic IAM changes. Have an authorized administrator provision the selected topic, pull subscription and access separately; rerun for read-only verification.';
  let existing;
  try{existing=describeResources(run,account,project,resources);}catch(error){if(error instanceof CloudMetadataAccessError)throw Error(separatelyProvisioned);throw error;}
  if(existing.size!==2)throw Error(separatelyProvisioned);
  if(!await io.confirm(`Confirm these existing resources belong to this installation: ${[...existing].join(', ')}`))throw Error(noSecret);
  if(!await io.confirm('Verify separately provisioned Pub/Sub access without any Cloud changes?'))throw Error(noSecret);
  save({runtimeKeyFile:keyFile,pubsubMetadata:checkpoint(resources)});
  return finish(resources,keyFile,runtime);
 }
 const provisioner=`${account.endsWith('.gserviceaccount.com')?'serviceAccount':'user'}:${account}`;
 if(!validMember.test(provisioner))throw Error('The selected Google Cloud provisioning account is not a supported user or service account.');
 const provision={...options,subscriber,provisioner,verifyWrites:true,apisEnabled:true};
 const scoped=args=>run([...args,`--project=${project}`,`--account=${account}`]);
 const apis=['gmail.googleapis.com','pubsub.googleapis.com'];
 const checkApis=()=>{
  const list=scoped(['services','list','--enabled','--filter=config.name:(gmail.googleapis.com pubsub.googleapis.com)']);
  return list.ok&&Array.isArray(list.data)&&apis.every(api=>list.data.some(v=>v.config?.name===api));
 };
 if(!checkApis()){
  if(!await io.confirm(`Enable the Gmail and Pub/Sub APIs in ${project} as ${account}?`))throw Error(noSecret);
  if(scoped(['services','enable',...apis]).ok){
   if(!checkApis())throw Error('Cloud readback did not verify the Gmail and Pub/Sub APIs.');
  }else{
   io.print(consoleAccessHandoff(provision));
   if(!await io.confirm('Continue after the administrator verified both APIs are enabled and granted the requested access?'))throw Error(noSecret);
  }
 }
 let existing;
 try{existing=describeResources(run,account,project,resources);}catch(error){
  if(!(error instanceof CloudMetadataAccessError))throw error;
  io.print(consoleAccessHandoff(provision));
  if(!await io.confirm('Retry metadata verification after the administrator grants the requested access?'))throw error;
  existing=describeResources(run,account,project,resources);
 }
 if(existing.size&&!await io.confirm(`Confirm these existing resources belong to this installation and may be reused: ${[...existing].join(', ')}`))throw Error(noSecret);
 if(!await io.confirm(`Create or reuse ${topic} and pull subscription ${subscription} in ${project}, with Gmail's publisher and ${subscriber} as subscription subscriber?`))throw Error(noSecret);
 function guardedRun(args){
  const result=run(args);
  const [api,collection,action,name]=args;
  if(api==='pubsub'&&result.ok){
   if(action==='create')existing.add(name);
   if(action==='describe'){
    if(!existing.has(name))throw Error('A previously absent Pub/Sub resource appeared. Rerun to verify its ownership before reuse.');
    assertResource(collection,result,resources);
   }
  }
  return result;
 }
 try{provisionCloud(provision,guardedRun);}
 catch(error){
  // A project administrator may be able to enable the APIs without granting broad privileges.
  if(!/^Cloud provisioning stopped: (enable Gmail and Pub\/Sub APIs|read |create |grant )/.test(error.message))throw error;
  io.print(error.message);
  io.print(consoleAccessHandoff(provision));
  if(!await io.confirm('Retry after the administrator verified both APIs are enabled and granted the requested access?'))throw Error(noSecret);
  provisionCloud({...provision,apisEnabled:true},guardedRun);
 }
 save({runtimeKeyFile:keyFile,subscriber,pubsubMetadata:checkpoint(resources)});
 return finish(resources,keyFile,runtime);
}

function allowedBase(value){
 try{const url=new URL(value);return (value===url.origin||value===`${url.origin}/`)&&url.protocol==='https:'&&url.hostname.includes('.')&&!url.hostname.endsWith('.')&&!/^\d+(?:\.\d+){3}$/.test(url.hostname)&&!url.port;}catch{return false;}
}
function oauthInstructions(project,mailbox,redirect){
 const google='https://console.cloud.google.com/auth', q=`?project=${project}`;
 return [
  `If Google Auth Platform is not set up, open Branding: ${google}/branding${q}. Click Get started and finish app name, support and contact information.`,
  `Audience: ${google}/audience${q}. For organization-only Workspace use Internal if eligible; for External in Testing, use Add users and add ${mailbox} as a test user. External Testing grants generally expire after 7 days.`,
  `Data Access: ${google}/scopes${q}. Click Add or remove scopes and add only ${SCOPE} for Gmail. Save.`,
  `Clients: ${google}/clients${q}. Select the intended Web client or Create client → Web application. Under Authorized redirect URIs, add exactly ${redirect} and save. Download the updated JSON.`,
 ].join('\n');
}
function compatibleClient(config,project){try{return credentials(config).project_id===project;}catch{return false;}}
async function gmailStep(io,deps,config,installerDir,project,mailbox,update){
 if(exists(config.tokenFile)){
  await verifyMailbox(config,mailbox,deps.profile);
  io.print('Verified existing Gmail grant.');
  return config;
 }
 const baseUrl=await validated(io.ask,io.print,'Approved HTTPS base URL on this VM (origin only, e.g. https://auth.example.com), or press Enter to stop',v=>!v||allowedBase(v),'Enter an approved HTTPS DNS origin without a path, query, credentials or custom port.');
 if(!baseUrl)throw Error('Fresh Gmail consent needs an approved HTTPS route on this VM. No OAuth link was generated.');
 const origin=new URL(baseUrl).origin, redirect=`${origin}/filter-auth/callback`;
 const prior=config.oauth?.mode==='web'?config.oauth:undefined;
 if(prior&&prior.redirectUri!==redirect&&!await io.confirm(`Use ${redirect} instead of the configured Web OAuth redirect for this fresh grant? The existing client file will not be overwritten.`))throw Error(noSecret);
 const {redirectUri,listenPort,cleanup,beforeWebLink}=await deps.ingress({baseUrl:origin,stateDir:installerDir,ask:io.ask,confirm:io.confirm,print:io.print,existing:prior?.redirectUri===redirect?prior:undefined});
 try{
  if(redirectUri!==redirect||typeof beforeWebLink!=='function')throw Error('The ingress did not supply verification for this exact callback. No OAuth link was generated.');
  let next={...config,oauth:{mode:'web',redirectUri,listenPort}};
  oauthConfig(next);
  if(!compatibleClient(next,project)){
   io.print(oauthInstructions(project,mailbox,redirect));
   const originalExists=exists(config.oauthClientFile);
   const destination=originalExists?path.join(installerDir,`oauth-web-${randomUUID()}.json`):config.oauthClientFile;
   if(originalExists&&!await io.confirm('Preserve the current OAuth client and use a separate private Web client file for this install?'))throw Error(noSecret);
   io.print(`Have the installer operator place the downloaded JSON in a private mode-0600 file on this VM. The installer will store its copy at ${JSON.stringify(destination)}.`);
   for(;;){
    const source=(await io.ask('OAuth client JSON absolute private path on this VM (or Enter to stop)')).trim();
    if(!source)throw Error(noSecret);
    let data;
    try{
     if(!compatibleClient({...next,oauthClientFile:source},project))throw Error();
     // Copy only a bounded, verified Google Web client from the approved external file.
     data=readPrivate(source);
    }catch{io.print(`Use a private mode-0600 Google Web client JSON for ${project} with the exact redirect URI ${redirect}. Never paste JSON into this terminal.`);continue;}
    if(outsideRepo(source)!==outsideRepo(destination)){
     requirePrivateDir(path.dirname(destination));
     persistNew(destination,JSON.stringify(data,null,2)+'\n');
    }
    next={...next,oauthClientFile:destination};
    break;
   }
  }
  if(!compatibleClient(next,project))throw Error('The saved Web client could not be verified.');
  if(exists(config.tokenFile))throw Error('A Gmail token appeared during setup; rerun to verify it without replacing it.');
  update(next);
  io.print(`Open the next private link in your browser, choose ${mailbox}, and approve the Gmail permission. Do not copy the link or any browser code into chat.`);
  await deps.authorize(next,io.print,{expectedEmail:mailbox,requireNewToken:true,beforeWebLink});
  await verifyMailbox(next,mailbox,deps.profile);
  io.print('Verified Gmail mailbox.');
  return next;
 }finally{if(cleanup)await cleanup();}
}

async function jevStep(io,deps,config,installerDir,update,configFile){
 const {print,confirm,secret}=io;
 const old=config.model;
 const model=old.provider==='jev'?{...old}:{provider:'jev',keyEnv:'JEV_API_KEY',model:'jev-latest'};
 let hasKey=false;
 try{modelKey(model);hasKey=true;}catch{}
 if((!model.consent||!hasKey)&&!await confirm('Approve Jev (TypeSafe SystemOne) for unresolved mail? It receives sender, subject and a limited body (not attachments); quoted text may contain secrets and usage may incur charges. Setup sends only a fictional example.'))throw Error('Jev consent is required; no worker was started.');
 model.consent=true;
 async function check(candidate){
  try{await deps.jev(candidate);}catch{throw Error('Jev verification failed. Check the key, model and TypeSafe API access. No mailbox content was sent.');}
 }
 function saveModel(candidate){
  if(!isDeepStrictEqual(old,candidate))update({...config,model:candidate});
  if(!isDeepStrictEqual(loadConfig(configFile).model,candidate))throw Error('The verified Jev model settings were not observed in the saved config.');
 }
 if(hasKey){
  await check(model);
  saveModel(model);
 }else{
  print('Create or retrieve an approved Jev key at https://console.typesafe.ai/keys. Enter it only in this hidden terminal prompt.');
  const key=(await secret('Jev API key (hidden)')).trim();
  if(!/^[!-~]{1,4096}$/.test(key))throw Error('Missing or invalid Jev key. No key was saved.');
  // Verify in memory with the existing verifier. No subprocess runs while the temporary
  // environment value exists, and the value is removed even if verification fails.
  const name=`JEV_SETUP_${randomUUID().replaceAll('-','').toUpperCase()}`;
  process.env[name]=key;
  try{await check({...model,keyEnv:name,keyFile:undefined});}finally{delete process.env[name];}
  const keyFile=path.join(installerDir,`jev-key-${randomUUID()}`);
  persistNew(keyFile,key);
  try{saveModel({...model,keyFile});}catch(error){
   // A rename may have succeeded before fsync failed. Preserve a key referenced by config.
   if(loadConfig(configFile).model.keyFile!==keyFile)fs.unlinkSync(keyFile);
   throw error;
  }
 }
 print('Verified Jev scoring on fictional mail.');
}

export async function runSetup({configFile=defaultConfig(),io,deps={},revisitSlack=false}){
 try{return await install({configFile,io,deps,revisitSlack});}
 catch(error){
  if(error?.code==='EEXIST')throw Object.assign(Error('A private setup file or lock already exists.'),{code:'EEXIST'});
  if(error?.syscall||error?.path||error?.code==='ERR_INVALID_ARG_VALUE')throw Error('Cannot safely access a required private setup file or directory. Check paths, ownership and permissions.');
  throw error;
 }
}
async function install({configFile,io,deps,revisitSlack}){
 if(process.platform!=='linux'||Number(process.versions.node.split('.')[0])<22)throw Error('Terminal setup requires Linux and Node.js 22 or later.');
 deps={run:gcloud,login,profile:renewedGmailProfile,resolveRuntime,consume,authorize,jev:verifyJev,slackSetup:setupSlack,ingress:async options=>(await import('./setup-ingress.js')).prepareIngress(options),...deps};
 outsideRepo(configFile);
 const configDir=path.dirname(configFile);
 fs.mkdirSync(configDir,{recursive:true,mode:0o700});requirePrivateDir(configDir);
 const installerDir=`${configFile}.setup`;
 outsideRepo(installerDir);fs.mkdirSync(installerDir,{recursive:true,mode:0o700});requirePrivateDir(installerDir);
 const release=lock(path.join(installerDir,'installer'));
 try{
  if(!exists(configFile))setup(configFile);
  let config=loadConfig(configFile);
  const anchor=inferProject(config);
  const stateFile=path.join(installerDir,'resume.json');
  const state=exists(stateFile)?readPrivate(stateFile):{};
  const validOptional=(name,check)=>state[name]===undefined||(typeof state[name]==='string'&&check(state[name]));
  if(!state||typeof state!=='object'||Array.isArray(state)||!validOptional('project',v=>validProject.test(v))||!validOptional('mailbox',validMailbox)||
     !validOptional('provisioner',v=>validEmail.test(v)&&v.length<=254)||!validOptional('cloudLogin',v=>['private','existing'].includes(v))||
     !validOptional('subscriber',v=>validMember.test(v))||!validOptional('topic',v=>validResource.test(v))||!validOptional('subscription',v=>validResource.test(v))||
     !validOptional('runtimeKeyFile',v=>!v||path.isAbsolute(v)))throw Error('Invalid private installer resume state.');
  if(anchor&&state.project&&anchor!==state.project)throw Error('Saved installer project does not match the configured OAuth or Pub/Sub project.');
  const save=fields=>{Object.assign(state,fields);atomicJSON(stateFile,state);};
  if(state.mailbox&&config.expectedMailbox&&state.mailbox.toLowerCase()!==config.expectedMailbox.toLowerCase())throw Error('Saved installer mailbox does not match the private config. Restore the expected mailbox or use a separate configuration.');
  let mailbox=state.mailbox||config.expectedMailbox;
  if(!mailbox){
   mailbox=await validated(io.ask,io.print,'Expected Gmail mailbox address',validMailbox,'Use the intended Gmail address, not the Cloud provisioning account unless they are the same.');
   if(!await io.confirm(`Use ${mailbox} as the expected Gmail mailbox?`))throw Error(noSecret);
  }
  const existingGrant=exists(config.tokenFile);
  if(existingGrant){await verifyMailbox(config,mailbox,deps.profile);io.print('Verified existing Gmail grant.');}
  if(!state.mailbox)save({mailbox});
  if(anchor&&!state.project)save({project:anchor});
  const update=next=>{atomicJSON(configFile,next);loadConfig(configFile);};
  const pinMailbox=()=>{
   if(config.expectedMailbox===undefined){config={...config,expectedMailbox:mailbox};update(config);}
  };
  if(existingGrant)pinMailbox();
  config=await cloudStep(io,deps,configFile,config,installerDir,state,save,update,anchor);
  if(!existingGrant)config=await gmailStep(io,deps,config,installerDir,state.project,state.mailbox,update);
  pinMailbox();
  await jevStep(io,deps,config,installerDir,update,configFile);
  config=loadConfig(configFile);
  if(!config.slack&&(revisitSlack||state.slackReviewed!==true)){
   await deps.slackSetup({io,installerDir,config,configFile,save:update});
   save({slackReviewed:true});
  }else if(config.slack)io.print(`Slack review destination retained: ${config.slack.channelId}.`);
  if(config.apply)io.print('This existing config has apply enabled; setup left it unchanged. Use an explicit --dry-run for testing.');
  io.print('Ready for dry-run. No worker, Gmail watch, mailbox filtering or apply mode was started. Coordinate watch ownership and use explicit --dry-run separately.');
 }finally{release();}
}
