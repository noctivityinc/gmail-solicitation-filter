import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';

const API='https://slack.com/api/';
const TIMEOUT_MS=5000;
const PRIVATE_TOKEN_ERROR='Slack token must be a bot token in a regular, owner-owned mode 600 file.';

export function validateSlackConfig(slack){
 if(!slack||typeof slack!=='object'||Array.isArray(slack)||Object.keys(slack).some(key=>!['channelId','tokenFile'].includes(key)))throw Error('Slack configuration must contain only channelId and tokenFile.');
 if(typeof slack.channelId!=='string'||!/^[CG][A-Z0-9]{8,63}(?![\s\S])/.test(slack.channelId))throw Error('Use an exact Slack channel ID beginning with C or G.');
 if(slack.tokenFile!==undefined&&(typeof slack.tokenFile!=='string'||!path.isAbsolute(slack.tokenFile)||/[\x00-\x1f\x7f]/.test(slack.tokenFile)))throw Error('Slack tokenFile must be an absolute private file path.');
 return {channelId:slack.channelId,...(slack.tokenFile===undefined?{}:{tokenFile:slack.tokenFile})};
}

function readBotToken(file){
 let fd;
 try{
  // Inspect and read the same descriptor. Never follow a leaf symlink or block opening a FIFO.
  fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  const stat=fs.fstatSync(fd);
  if(!stat.isFile()||(stat.mode&0o7777)!==0o600||stat.uid!==process.getuid())throw Error();
  const buffer=Buffer.alloc(4097),size=fs.readSync(fd,buffer);
  if(size>4096)throw Error();
  const token=buffer.toString('utf8',0,size).replace(/\r?\n$/,'');
  if(!/^xoxb-[a-zA-Z0-9-]+(?![\s\S])/.test(token))throw Error();
  return token;
 }catch{throw Error(PRIVATE_TOKEN_ERROR);}
 finally{if(fd!==undefined)fs.closeSync(fd);}
}

async function slackRequest(method,token,body,fetcher){
 let response;
 try{
  response=await fetcher(API+method,{
   method:'POST',redirect:'error',signal:AbortSignal.timeout(TIMEOUT_MS),
   headers:{Authorization:`Bearer ${token}`,...(body?{'Content-Type':'application/json'}:{})},
   ...(body?{body:JSON.stringify(body)}:{}),
  });
 }catch{throw Error('Slack request failed or timed out.');}
 if(response?.status===429)throw Error('Slack rate limited the request.');
 if(response?.ok!==true)throw Error('Slack returned an unsuccessful HTTP response.');
 let result;
 try{result=await response.json();}catch{throw Error('Slack returned an unreadable response.');}
 if(result?.ok!==true)throw Error('Slack rejected the request. Check bot credentials, channel access and chat:write.');
 return result;
}

// auth.test confirms the token only. With chat:write alone, only a test post checks this destination.
export async function verifySlackDestination(slack,{fetch=globalThis.fetch}={}){
 const {channelId,tokenFile}=validateSlackConfig(slack);
 if(!tokenFile)return {channelId,postingVerified:false,transport:'hermes'};
 await slackRequest('auth.test',readBotToken(tokenFile),undefined,fetch);
 return {authenticated:true,channelId,postingVerified:false};
}

function runHermes(args,{env,input}){
 return new Promise((resolve,reject)=>{
  const child=execFile('hermes',args,{env,timeout:45000,maxBuffer:65536,encoding:'utf8'},(error,stdout)=>{
   if(error){reject(Error(error.code==='ENOENT'?'Hermes CLI is not installed or on this worker’s PATH.':'The agent’s Slack connection did not deliver the message. Check the configured profile and channel access.'));return;}
   try{resolve(JSON.parse(stdout));}catch{reject(Error('Hermes returned no structured Slack delivery confirmation.'));}
  });
  child.stdin.on('error',()=>{});child.stdin.end(input);
 });
}

async function post(slack,text,{fetch=globalThis.fetch,env=process.env,hermesSend=runHermes}={}){
 const {channelId,tokenFile}=validateSlackConfig(slack);
 if(!tokenFile){
  if(typeof env.HERMES_HOME!=='string'||!path.isAbsolute(env.HERMES_HOME)||/[\x00-\x1f\x7f]/.test(env.HERMES_HOME))throw Error('Set HERMES_HOME to this agent’s existing Hermes profile in the worker environment; no Slack token is needed.');
  const childEnv={...env};delete childEnv.SLACK_BOT_TOKEN;delete childEnv.SLACK_APP_TOKEN;
  const result=await hermesSend(['send','--to',`slack:${channelId}`,'--file','-','--json'],{env:childEnv,input:text});
  if(result?.success!==true||result.skipped||result.error||result.platform!=='slack'||result.chat_id!==channelId||typeof result.message_id!=='string'||!result.message_id)throw Error('Hermes did not confirm delivery to the exact configured Slack channel.');
  return {posted:true,channelId};
 }
 const result=await slackRequest('chat.postMessage',readBotToken(tokenFile),{
  channel:channelId,text,mrkdwn:false,unfurl_links:false,unfurl_media:false,
 },fetch);
 if(result.channel!==channelId)throw Error('Slack response did not confirm the exact configured channel.');
 return {posted:true,channelId};
}

export async function postSlackTest(slack,{approved=false,...transport}={}){
 if(approved!==true)throw Error('A Slack test post requires explicit approval.');
 return post(slack,'Gmail solicitation filter: test review alert. No email was processed.',transport);
}

const scoreFormat=new Intl.NumberFormat('en',{style:'percent',maximumFractionDigits:2,roundingMode:'trunc'});
export async function postReviewAlert(slack,{action,id,probability},transport){
 if(action!=='review'||typeof probability!=='number'||!Number.isFinite(probability)||probability<.70||probability>=.85)throw Error('Slack alert requires an in-band review decision.');
 // Only allow opaque ID characters with no Slack markup, URLs, escaping or mention syntax.
 if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,128}(?![\s\S])/.test(id))throw Error('Slack review alert requires a valid Gmail message ID.');
 const text=`Gmail solicitation review: score ${scoreFormat.format(probability)}; Gmail message ID: ${id}`;
 return post(slack,text,transport);
}
