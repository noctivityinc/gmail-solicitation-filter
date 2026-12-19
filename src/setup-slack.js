import fs from 'node:fs';
import path from 'node:path';
import {atomicJSON,defaultConfig,loadConfig,lock,outsideRepo} from './storage.js';
import {postSlackTest,validateSlackConfig} from './review-alerts.js';

const CHANNEL=/^[CG][A-Z0-9]{8,63}$/;
const cancel='Slack alerts were not configured. Rerun setup to try again.';

export async function setupSlack({io,config,configFile,save,testPost=postSlackTest,expected}){
 const {ask,confirm,print}=io;
 if(config.slack&&(!expected||(config.slack.channelId===expected.channelId&&config.slack.tokenFile===expected.tokenFile))){
  const saved=validateSlackConfig(config.slack);
  print(`Slack review alerts already configured for ${saved.channelId}. No repeat test was sent.`);
  return config;
 }
 if(config.slack&&config.slack.channelId!==expected.channelId)throw Error('A different Slack channel is already configured. No change or test was made.');
 if(!await confirm('Configure Slack review alerts for scores from 70% to below 85%?'))return config;
 print(expected?.tokenFile?'Using the explicitly selected standalone Slack token file.':'Uses this agent’s existing Hermes Slack connection. No new app or token is needed.');
 print('Review alerts contain the score and Gmail message ID, not the sender, subject, or body. Dry-run does not post review alerts.');
 let channelId;
 for(;;){
  channelId=(await ask('Slack destination channel ID (starts with C or G; blank to skip)')).trim();
  if(!channelId)return config;
  if(CHANNEL.test(channelId))break;
  print('Use the exact channel ID from the channel details, not its name.');
 }
 if(!await confirm(`Send one synthetic test alert to Slack channel ${channelId} to verify posting access?`))return config;
 let slack;
 try{
  if(expected&&channelId!==expected.channelId)throw Error();
  if(expected?.tokenFile){
   const tokenFile=outsideRepo(expected.tokenFile);
   const used=[configFile,config.oauthClientFile,config.tokenFile,config.whitelistFile,config.stateDir,config.pubsub?.keyFile,config.model?.keyFile].filter(Boolean).map(outsideRepo);
   if(tokenFile!==path.resolve(expected.tokenFile)||used.includes(tokenFile))throw Error();
   slack=validateSlackConfig({channelId,tokenFile});
  }else{
   slack=validateSlackConfig({channelId});
  }
  const result=await testPost(slack,{approved:true});
  if(result?.posted!==true||result.channelId!==channelId)throw Error();
 }catch{
  throw Error(`${cancel} Check the selected sender, its channel permissions, and the worker’s profile environment.`);
 }
 const next={...config,slack};
 save(next);
 print(`Verified a synthetic Slack alert in ${channelId}.`);
 return next;
}

// Existing installations can opt in without touching Google, Gmail or Jev.
export async function setupSlackOnly({configFile=defaultConfig(),io,testPost,expected}){
 outsideRepo(configFile);
 const installerDir=outsideRepo(`${configFile}.setup`);
 fs.mkdirSync(installerDir,{recursive:true,mode:0o700});
 const dir=fs.lstatSync(installerDir);
 if(!dir.isDirectory()||dir.uid!==process.getuid()||(dir.mode&0o077))throw Error('Use a private installer directory owned by this login (mode 700).');
 const release=lock(path.join(installerDir,'installer'));
 try{
  const config=loadConfig(configFile);
  return await setupSlack({io,config,configFile,testPost,expected,save:next=>atomicJSON(configFile,next)});
 }finally{release();}
}
