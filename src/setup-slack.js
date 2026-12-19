import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {atomicJSON,defaultConfig,loadConfig,lock,outsideRepo} from './storage.js';
import {postSlackTest,validateSlackConfig} from './review-alerts.js';

const CHANNEL=/^[CG][A-Z0-9]{8,63}$/;
const BOT=/^xoxb-[A-Za-z0-9-]+$/;
const cancel='Slack alerts were not configured. Rerun setup to try again.';

export async function setupSlack({io,installerDir,config,configFile,save,testPost=postSlackTest}){
 const {ask,confirm,print,secret}=io;
 if(config.slack){
  const saved=validateSlackConfig(config.slack);
  print(`Slack review alerts already configured for ${saved.channelId}. No repeat test was sent.`);
  return config;
 }
 if(!await confirm('Configure Slack review alerts for scores from 70% to below 85%?'))return config;
 print('Use an approved Slack app with the bot scope chat:write. Install it in your workspace and invite it to the destination channel. Slack apps: https://api.slack.com/apps');
 print('Review alerts contain the score and Gmail message ID, not the sender, subject, or body. Dry-run does not post review alerts.');
 let channelId;
 for(;;){
  channelId=(await ask('Slack destination channel ID (starts with C or G; blank to skip)')).trim();
  if(!channelId)return config;
  if(CHANNEL.test(channelId))break;
  print('Use the exact channel ID from the channel details, not its name.');
 }
 const existing=(await ask('Private bot token file absolute path, or Enter to paste the bot token in a hidden prompt')).trim();
 if(!await confirm(`Send one synthetic test alert to Slack channel ${channelId} to verify posting access?`))return config;
 let tokenFile,owned=false;
 try{
  if(existing){
   tokenFile=outsideRepo(existing);
   if(tokenFile!==path.resolve(existing))throw Error();
  }else{
   const token=(await secret('Slack bot token (hidden)')).trim();
   if(token.length>4096||!BOT.test(token))throw Error();
   const dir=outsideRepo(installerDir),info=fs.lstatSync(dir);
   if(dir!==installerDir||!info.isDirectory()||info.uid!==process.getuid()||(info.mode&0o077))throw Error();
   tokenFile=path.join(dir,`slack-bot-${randomUUID()}.key`);
   const fd=fs.openSync(tokenFile,'wx',0o600);owned=true;
   try{fs.writeFileSync(fd,`${token}\n`);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  }
  const used=[configFile,config.oauthClientFile,config.tokenFile,config.whitelistFile,config.stateDir,config.pubsub?.keyFile,config.model?.keyFile].filter(Boolean).map(outsideRepo);
  if(used.includes(tokenFile))throw Error();
  const slack=validateSlackConfig({channelId,tokenFile});
  const result=await testPost(slack,{approved:true});
  if(result?.posted!==true||result.channelId!==channelId)throw Error();
 }catch{
  if(owned)fs.unlinkSync(tokenFile);
  throw Error(`${cancel} Check the bot token, chat:write scope, and channel invitation.`);
 }
 const next={...config,slack:{channelId,tokenFile}};
 // Do not remove a verified token if config persistence fails after its atomic rename.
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
  if(expected&&config.slack&&(config.slack.channelId!==expected.channelId||config.slack.tokenFile!==expected.tokenFile))throw Error('A different Slack destination or token file is already configured. No change or test was made.');
  return await setupSlack({io,installerDir,config,configFile,testPost,save:next=>atomicJSON(configFile,next)});
 }finally{release();}
}
