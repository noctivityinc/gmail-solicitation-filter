import fs from 'node:fs';
import path from 'node:path';
import {PubSub} from '@google-cloud/pubsub';
import {renewedGmailSession} from './auth.js';
import {atomicJSON,readJSON,loadDomains,lock,privateFile,validMailbox} from './storage.js';
import {initialize,sync,renewWatch,notificationHandler,validateState} from './sync.js';
import {processMessage} from './filter.js';
import {scoreEmail} from './model.js';
import {postReviewAlert} from './review-alerts.js';
const print=value=>console.log(JSON.stringify(value));
function readState(file){if(fs.existsSync(file))privateFile(file);return readJSON(file);}
function prepare(config){fs.mkdirSync(config.stateDir,{recursive:true,mode:0o700});const s=fs.lstatSync(config.stateDir);if(!s.isDirectory()||s.isSymbolicLink()||(s.mode&0o077))throw Error('stateDir must be a private directory (mode 700)');return lock(path.join(config.stateDir,'runner'));}
async function notifyReview(config,id,decision,emit,fetch){
 const file=path.join(config.stateDir,'review-alerts.json');
 let stage='read-delivery-state';
 try{
  const delivered=readState(file)??[];
  if(!Array.isArray(delivered)||delivered.some(id=>typeof id!=='string'))throw Error('Invalid delivery state');
  if(delivered.includes(id))return;
  stage='post';
  await postReviewAlert(config.slack,{id,action:decision.action,probability:decision.probability},{fetch});
  stage='save-delivery-state';
  atomicJSON(file,[...delivered,id].slice(-10000));
 }catch{
  // Slack is best-effort. Never stall the Gmail checkpoint or expose provider/file errors.
  emit({event:'slack-review-alert-failed',id,stage});
 }
}
async function session(config,options){
 const authorized=options.gmail?null:await renewedGmailSession(config,options.gmailAuth,{runtime:true});
 const gmail=options.gmail||authorized.gmail,emit=options.emit||print,apply=options.apply===true;
 const baselineFile=path.join(config.stateDir,'baseline.json');const prior=readState(baselineFile);
 const startedAt=authorized?.startedAt??Date.now();
 const profile=authorized?authorized.profile:(await gmail.users.getProfile({userId:'me'})).data;
 if(!validMailbox(profile?.emailAddress))throw Error('Could not verify the renewed Gmail profile.');
 if(config.expectedMailbox!==undefined&&profile.emailAddress.toLowerCase()!==config.expectedMailbox.toLowerCase())throw Error('Authorized Gmail mailbox does not match the expected mailbox. Check the configured grant.');
 const baseline=await initialize({users:{getProfile:()=>({data:profile})}},prior,x=>atomicJSON(baselineFile,x),()=>startedAt);
 if(profile.emailAddress!==baseline.emailAddress)throw Error('Checkpoint belongs to a different mailbox; use a separate configuration');
 const file=path.join(config.stateDir,apply?'apply.json':'dry-run.json');
 const state=readState(file)||structuredClone(baseline);validateState(state);
 if(state.emailAddress!==baseline.emailAddress||state.startedAt!==baseline.startedAt)throw Error('Checkpoint and baseline disagree');
 authorized?.enableRuntimeRefresh();
 const process=options.process||((id)=>processMessage(id,{gmail,apply,loadWhitelist:()=>loadDomains(config.whitelistFile),score:email=>scoreEmail(email,config.model)}));
 const handle=async id=>{
  let m;try{m=(await gmail.users.messages.get({userId:'me',id,format:'full',fields:'id,labelIds,internalDate'})).data;}catch(e){if(Number(e.code||e.status)===404)return;throw e;}
  if(!m.labelIds?.includes('INBOX'))return;
  if(typeof m.internalDate!=='string'||!/^\d+$/.test(m.internalDate)||!Number.isSafeInteger(Number(m.internalDate)))throw Error('Missing or invalid Inbox internalDate; retry required');
  // No historic backfill, including recovery scans or label-added history events.
  if(Number(m.internalDate)<=baseline.startedAt)return;
  const decision=await process(id);
  emit(decision);
  if(apply&&config.slack!==undefined&&decision?.action==='review')await notifyReview(config,id,decision,emit,options.slackFetch);
 };
 const runSync=()=>sync(gmail,state,handle,x=>atomicJSON(file,x),{reconcileMs:config.reconcileSeconds*1000});
 return {gmail,baseline,runSync,initialized:!prior,emit};
}
export async function runOnce(config,options={}){
 const release=prepare(config);
 try{const s=await session(config,options);if(s.initialized)return {initialized:true,mode:options.apply?'apply':'dry-run',message:'Baseline saved; no historic scan'};return {...await s.runSync(),mode:options.apply?'apply':'dry-run'};}finally{release();}
}
export async function startWatch(config,options={}){
 if(!config.pubsub?.topic||!config.pubsub?.subscription)throw Error('Watch requires Pub/Sub topic and subscription');
 if(config.pubsub.keyFile)privateFile(config.pubsub.keyFile);
 const release=prepare(config);let pubsub,subscription,timer,stopping=false,chain=Promise.resolve(),resolveClosed;
 const closed=new Promise(resolve=>{resolveClosed=resolve;});
 let failure=false;
 const emit=options.emit||print;
 function enqueue(job){const next=chain.then(()=>{if(stopping)throw Error('Watcher is stopping');return job();});chain=next.catch(()=>emit({event:'retry-pending'}));return next;}
 async function close(){if(stopping)return closed;stopping=true;clearInterval(timer);try{if(subscription)await subscription.close();await chain;if(pubsub)await pubsub.close();}finally{release();resolveClosed({failed:failure});}return closed;}
 try{
 const s=await session(config,options);const watchFile=path.join(config.stateDir,'watch.json');let previous=readState(watchFile);
 const renew=async()=>{previous=await renewWatch(s.gmail,config,previous,x=>atomicJSON(watchFile,x));};
 await renew();
 pubsub=options.pubsub||new PubSub(config.pubsub.keyFile?{keyFilename:config.pubsub.keyFile}:{});
 subscription=pubsub.subscription(config.pubsub.subscription,{flowControl:{maxMessages:1,allowExcessMessages:false},streamingOptions:{maxStreams:1}});
 const handler=notificationHandler(s.baseline.emailAddress,()=>enqueue(s.runSync));
 subscription.on('message',handler);
 subscription.on('error',()=>{failure=true;emit({event:'subscription-error'});close().catch(()=>{});});
 await enqueue(s.runSync);
 let periodicPending=false;
 timer=setInterval(()=>{if(periodicPending||stopping)return;periodicPending=true;enqueue(async()=>{await renew();await s.runSync();}).catch(()=>{}).finally(()=>{periodicPending=false;});},config.reconcileSeconds*1000);
 emit({event:'watching',mode:options.apply?'apply':'dry-run',reconcileSeconds:config.reconcileSeconds});
 return {close,closed};
 }catch(error){await close();throw error;}
}
