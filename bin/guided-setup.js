#!/usr/bin/env node
import fs from 'node:fs';
import {PubSub} from '@google-cloud/pubsub';
import {authorize,credentials,gmailClient,validateScopes} from '../src/auth.js';
import {atomicJSON,loadConfig,lock,outsideRepo,privateFile,readJSON,setup} from '../src/storage.js';
import {requireJev,verifyJev} from '../src/model.js';
import {cloudShellHandoff,consoleAccessHandoff,gmailAuthorizationRoute,inspectGcloud,parseOptions,provisionCloud,setupPlan} from '../src/guided-setup.js';

async function main(args){
 if(args.includes('--help')||args.includes('-h')){
  console.log('npm run setup:guided -- --project PROJECT_ID --mailbox EMAIL [--config ABSOLUTE_PATH] [--topic ID] [--subscription ID] [--browser remote|local|ssh]\nDefault browser: remote (click-only Web OAuth). Choose local only for a browser on the installation host, or ssh only if the user explicitly opts in to forwarding.\nActions (one per run): --cloud-access --provisioner user:EMAIL|serviceAccount:EMAIL; --provision --subscriber TYPE:EMAIL [--apis-enabled]; --cloud-shell --subscriber TYPE:EMAIL; --use-existing; --authorize; --enable-jev [--jev-key-file ABSOLUTE_PRIVATE_PATH] (after approval for model processing); --verify. No action: create missing local config and show the three-step plan.');return;
 }
 if(process.platform!=='linux')throw Error('This release supports Linux only');
 const o=parseOptions(args);
 if(!fs.existsSync(o.config))setup(o.config);
 const config=loadConfig(o.config);
 let client,token=false;
 try{client=credentials(config);}catch{}
 try{privateFile(config.tokenFile);const t=readJSON(config.tokenFile);validateScopes(t?.scope);token=typeof t.refresh_token==='string'&&!!t.refresh_token;}catch{}
 if(client&&client.project_id!==o.project)throw Error('The selected Google project does not match the configured Gmail OAuth client');
 const gcloudStatus=['plan','provision'].includes(o.action)?inspectGcloud(o):undefined;
 const plan=setupPlan(o,{...config.pubsub,oauthMode:config.oauth?.mode,client:!!client,token,gcloudStatus});
 const out=value=>console.log(JSON.stringify(value,null,2));
 if(o.action==='cloud-access'){
  console.log(consoleAccessHandoff(o));
  console.log(`\nAgent only after the administrator saves the grant: ${plan.steps[0].afterConsoleGrantCommand}`);
  return;
 }
 if(o.action==='cloud-shell'){
  const handoff=cloudShellHandoff(o);
  console.log(`Cloud Shell: ${handoff.cloudShellUrl}\n${handoff.instructions.map((line,i)=>`${i+1}. ${line}`).join('\n')}\n\n\`\`\`sh\n${handoff.block}\n\`\`\`\n\nAgent only after success: ${plan.steps[0].useExistingCommand}`);
  return;
 }
 if(o.action==='plan'){
  let jevConfigured=false;try{requireJev(config.model);jevConfigured=true;}catch{}
  out({...plan,local:{oauthMode:config.oauth?.mode||'desktop',oauthClientReady:!!client,tokenFilePresentAndCompatible:token,oauthClientFile:config.oauthClientFile,jevRequired:true,jevConfigured,jevScoringVerified:false,applyDisabled:!config.apply,pubsubConfigured:!!(config.pubsub.topic&&config.pubsub.subscription)}});return;
 }
 if(o.action==='provision'||o.action==='use-existing'){
  if(o.action==='provision'&&['missing','unavailable','auth-check-failed','not-signed-in'].includes(gcloudStatus))throw Error([plan.steps[0].next,gcloudStatus==='missing'?plan.steps[0].links.installGcloud:''].filter(Boolean).join(' '));
  const release=lock(o.config+'.guided');
  try{
   const target=o.action==='provision'?provisionCloud(o):{topic:plan.topic,subscription:plan.subscription};
   const current=loadConfig(o.config);setupPlan(o,current.pubsub);
   atomicJSON(o.config,{...current,pubsub:{...current.pubsub,...target}});
   out({step:1,provisioned:o.action==='provision',savedResourceIds:true,...target,next:'Configure the worker’s existing Pub/Sub credentials if needed, then continue to Gmail sign-in or verification.'});
  }finally{release();}
  return;
 }
 if(o.action==='authorize'){
  if(token)throw Error('A compatible token file exists. Verify it first; use the documented reauthorization procedure if replacement is necessary.');
  const route=gmailAuthorizationRoute(o,{client:!!client,oauthMode:config.oauth?.mode});
  if(!route.ready)throw Error(route.next);
  if(!process.stdout.isTTY)throw Error('Run --authorize in a private interactive terminal, not captured output');
  out(await authorize(config,link=>console.log(link),{expectedEmail:o.mailbox}));return;
 }
 if(o.action==='enable-jev'){
  const release=lock(o.config+'.guided');
  try{
   const current=loadConfig(o.config);
   const model={provider:'jev',consent:true,keyEnv:current.model.provider==='jev'?current.model.keyEnv:'JEV_API_KEY',model:current.model.provider==='jev'?current.model.model:'jev-latest'};
   const keyFile=o['jev-key-file']||(current.model.provider==='jev'?current.model.keyFile:undefined);
   if(keyFile){
    const actual=outsideRepo(keyFile);
    const used=[o.config,current.oauthClientFile,current.tokenFile,current.stateDir,current.whitelistFile,current.pubsub.keyFile].filter(Boolean).map(outsideRepo);
    if(used.includes(actual))throw Error('Jev key file must be distinct from other runtime files');
    model.keyFile=actual;
   }
   await verifyJev(model);
   atomicJSON(o.config,{...current,model});
   out({step:3,jevScoringVerified:true,syntheticOnly:true,next:'Run --verify to confirm full setup. No watch or filtering was started.'});
  }finally{release();}
  return;
 }
 requireJev(config.model);
 if(!client||!token)throw Error('A compatible OAuth client and mailbox token must be present before verification');
 if(!config.pubsub.topic||!config.pubsub.subscription)throw Error('Set up Cloud resources and configure Pub/Sub first');
 let profile;
 try{profile=await gmailClient(config).users.getProfile({userId:'me'},{timeout:15000});}catch{throw Error('Gmail profile verification failed; check API enablement and the Gmail grant');}
 if(profile.data.emailAddress?.toLowerCase()!==o.mailbox.toLowerCase())throw Error('Authorized Gmail mailbox does not match the requested mailbox');
 if(config.pubsub.keyFile)privateFile(config.pubsub.keyFile);
 const pubsub=new PubSub(config.pubsub.keyFile?{keyFilename:config.pubsub.keyFile}:{});
 try{
  const permission='pubsub.subscriptions.consume';
  let grants;
  try{[grants]=await pubsub.subscription(config.pubsub.subscription).iam.testPermissions([permission],{timeout:15000,retry:null});}catch{throw Error('Subscriber verification failed; check the worker’s credentials and the subscription');}
  if(!grants[permission])throw Error('Worker credentials lack pubsub.subscriptions.consume on the target subscription');
 }finally{await pubsub.close();}
 await verifyJev(config.model);
 out({step:3,mailboxVerified:true,subscriberConsumePermissionVerified:true,jevScoringVerified:true,watchStarted:false,next:'Setup verified. Run dry-run only after approval and watch-owner coordination.',baselineCommand:plan.steps[2].baselineCommand,watchCommand:plan.steps[2].watchCommand});
}

main(process.argv.slice(2)).catch(error=>{console.error(JSON.stringify({error:error.response?'Setup API call failed; check the current step and credentials':error.message}));process.exitCode=1;});
