#!/usr/bin/env node
import fs from 'node:fs';
import {PubSub} from '@google-cloud/pubsub';
import {authorize,credentials,gmailClient,validateScopes} from '../src/auth.js';
import {atomicJSON,loadConfig,lock,privateFile,readJSON,setup} from '../src/storage.js';
import {cloudShellHandoff,consoleAccessHandoff,gcloud,gmailAuthorizationRoute,parseOptions,provisionCloud,setupPlan} from '../src/guided-setup.js';

async function main(args){
 if(args.includes('--help')||args.includes('-h')){
  console.log('npm run setup:guided -- --project PROJECT_ID --mailbox EMAIL [--config ABSOLUTE_PATH] [--topic ID] [--subscription ID] [--browser remote|local|ssh]\nDefault browser: remote (click-only Web OAuth). Choose local only for a browser on the installation host, or ssh only if the user explicitly opts in to forwarding.\nActions (one per run): --cloud-access --provisioner user:EMAIL|serviceAccount:EMAIL (generate Console handoff); --provision --subscriber user:EMAIL|serviceAccount:EMAIL (add --apis-enabled if the admin already enabled both APIs); --cloud-shell --subscriber TYPE:EMAIL (optional); --use-existing; --authorize; --verify. No action: create missing local config and show the three-step plan.');return;
 }
 if(process.platform!=='linux')throw Error('This release supports Linux only');
 const o=parseOptions(args);
 if(!fs.existsSync(o.config))setup(o.config);
 const config=loadConfig(o.config);
 let client,token=false;
 try{client=credentials(config);}catch{}
 try{privateFile(config.tokenFile);const t=readJSON(config.tokenFile);validateScopes(t?.scope);token=typeof t.refresh_token==='string'&&!!t.refresh_token;}catch{}
 if(client&&client.project_id!==o.project)throw Error('The selected Google project does not match the configured Gmail OAuth client');
 const plan=setupPlan(o,{...config.pubsub,oauthMode:config.oauth?.mode,client:!!client,token,
  cloudAccess:o.action==='plan'&&gcloud(['projects','describe',o.project,`--project=${o.project}`]).ok});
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
  out({...plan,local:{oauthMode:config.oauth?.mode||'desktop',oauthClientReady:!!client,tokenFilePresentAndCompatible:token,oauthClientFile:config.oauthClientFile,modelsDisabled:config.model.provider==='none',applyDisabled:!config.apply,pubsubConfigured:!!(config.pubsub.topic&&config.pubsub.subscription)}});return;
 }
 if(o.action==='provision'||o.action==='use-existing'){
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
 if(!client||!token)throw Error('A compatible OAuth client and mailbox token must be present before verification');
 if(!config.pubsub.topic||!config.pubsub.subscription)throw Error('Set up Cloud resources and configure Pub/Sub first');
 if(config.model.provider!=='none')throw Error('Disable model processing for initial setup verification');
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
 out({step:3,mailboxVerified:true,subscriberConsumePermissionVerified:true,watchStarted:false,next:plan.steps[2].next,baselineCommand:plan.steps[2].baselineCommand,watchCommand:plan.steps[2].watchCommand});
}

main(process.argv.slice(2)).catch(error=>{console.error(JSON.stringify({error:error.response?'Setup API call failed; check the current step and credentials':error.message}));process.exitCode=1;});
