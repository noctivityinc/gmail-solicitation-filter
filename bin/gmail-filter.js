#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {defaultConfig,setup,loadConfig,loadDomains,updateDomains,privateFile,readJSON} from '../src/storage.js';
import {parseMessage,classify} from '../src/filter.js';
import {authorize,validateScopes,credentials} from '../src/auth.js';
import {runOnce,startWatch} from '../src/runtime.js';
import {requireJev,modelKey} from '../src/model.js';
const HELP=`Gmail solicitation filter — Linux / Node.js >=22

Usage: gmail-solicitation-filter COMMAND [options]
  setup                 Create external private configuration (offline)
  doctor                Check local prerequisites (offline)
  authorize             OAuth only: Desktop loopback or configured Web HTTPS
  preview --file MAIL    Deterministic .eml preview (offline; no relationships/model)
  run                   One history sync; first run only records baseline
  watch                 StreamingPull + daily watch renewal + reconciliation
  whitelist list | add DOMAIN | remove DOMAIN
  help

Options:
  --config PATH         Absolute config path outside repository
  --apply               Explicit mailbox label changes (run/watch only)
  --dry-run             Force no mailbox label changes, overriding config.apply
  --file PATH           Local .eml input for preview only
  --help                Show this help

Defaults: dry-run; Jev consent and a key are required for mailbox filtering; no historical backfill. Review decisions are
JSON stdout. watch registers/renews Gmail watch even in dry-run, but never
changes message labels without apply. Config/model consent changes need restart;
whitelist reloads per message. OAuth absent = Desktop. Web requires a separate
Web client, exact HTTPS redirectUri, fixed listenPort, trusted prefix-only proxy.
Web prints a secret HTTPS start link; share privately, never log. No direct Google
link for Web. See docs/google-setup.md, config.example.json and COMMANDS.md.
`;
export function parseArgs(args){
 let command,config=defaultConfig(),file,apply=false,dryRun=false;const rest=[],seen=new Set();
 for(let i=0;i<args.length;i++){
  const a=args[i];if(a==='--help'||a==='-h')return {command:'help'};
  if(a.startsWith('--')){if(seen.has(a))throw Error('Duplicate option');seen.add(a);
   if(a==='--config'||a==='--file'){const value=args[++i];if(!value||value.startsWith('--'))throw Error('Option needs a path');if(a==='--config')config=value;else file=value;}
   else if(a==='--apply')apply=true;else if(a==='--dry-run')dryRun=true;else throw Error('Unknown option');
  }else if(!command)command=a;else rest.push(a);
 }
 command||='help';if(!['help','setup','doctor','authorize','preview','run','watch','whitelist'].includes(command))throw Error('Unknown command');
 if((apply||dryRun)&&!['run','watch'].includes(command))throw Error('Apply/dry-run options require run or watch');
 if(file&&command!=='preview')throw Error('--file requires preview');
 if(command==='preview'&&!file)throw Error('preview requires --file');
 if(rest.length&&command!=='whitelist')throw Error('Unexpected arguments');
 if(command==='whitelist'&&!((rest.length===1&&rest[0]==='list')||(rest.length===2&&['add','remove'].includes(rest[0]))))throw Error('Use whitelist list | add DOMAIN | remove DOMAIN');
 return {command,config,file,apply,dryRun,rest};
}
export async function main(args=process.argv.slice(2),output=console.log){
 const a=parseArgs(args);if(a.command==='help'){output(HELP);return;}
 if(process.platform!=='linux')throw Error('This release supports Linux only');
 const emit=x=>output(JSON.stringify(x));
 if(a.command==='setup'){setup(a.config);emit({created:true,config:a.config,next:'Choose Desktop (default) or Web HTTPS before creating your own OAuth client; see docs/google-setup.md. Install private matching JSON, chmod 600; run doctor then authorize'});return;}
 const config=loadConfig(a.config);
 if(a.command==='doctor'){
  const checks={configuration:true,whitelist:true,oauthClient:false,token:false,modelKey:false,jevConsent:config.model.provider==='jev'&&config.model.consent===true,pubsubConfigured:Boolean(config.pubsub?.topic&&config.pubsub?.subscription),pubsubKeyFile:!config.pubsub?.keyFile};
  try{if(config.model.provider==='jev'){modelKey(config.model);checks.modelKey=true;}}catch{}
  try{credentials(config);checks.oauthClient=true;}catch{}
  try{privateFile(config.tokenFile);validateScopes(readJSON(config.tokenFile)?.scope);checks.token=true;}catch{}
  if(config.pubsub?.keyFile)try{privateFile(config.pubsub.keyFile);checks.pubsubKeyFile=true;}catch{}
  const ready=checks.oauthClient&&checks.token&&checks.modelKey&&checks.jevConsent;
  emit({ready,watchReady:ready&&checks.pubsubConfigured&&checks.pubsubKeyFile,checks,mode:config.apply?'apply':'dry-run',oauthMode:config.oauth?.mode||'desktop',note:'Local checks only; no live Jev, API, HTTPS proxy, tunnel, browser or ADC/IAM validation performed'});return;
 }
 if(a.command==='whitelist'){const domains=a.rest[0]==='list'?loadDomains(config.whitelistFile):updateDomains(config.whitelistFile,a.rest[0],a.rest[1]);emit({domains});return;}
 if(a.command==='preview'){
  const email=await parseMessage(fs.readFileSync(path.resolve(a.file)));const rule=classify(email);const valid=email.unambiguous&&email.messageId;
  const exempt=valid&&loadDomains(config.whitelistFile).includes(email.from.split('@')[1]);
  emit({action:!valid||exempt||!rule.match?'keep':'would-route',reason:!valid?'ambiguous-identity':exempt?'whitelisted':rule.reason,offline:true,note:'No Gmail relationship verification or model call; not a live routing decision'});return;
 }
 if(a.command==='authorize'){emit(await authorize(config,output));return;}
 requireJev(config.model);
 const apply=!a.dryRun&&(a.apply||config.apply);
 if(a.command==='run'){emit(await runOnce(config,{apply,emit}));return;}
 const watcher=await startWatch(config,{apply,emit});
 const stop=()=>watcher.close().catch(()=>{process.exitCode=1;});process.once('SIGINT',stop);process.once('SIGTERM',stop);
 const result=await watcher.closed;process.off('SIGINT',stop);process.off('SIGTERM',stop);if(result.failed)process.exitCode=1;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 main().catch(error=>{console.error(JSON.stringify({error:'Command failed',detail:error.response?'Remote API operation failed; check credentials, API enablement and permissions':String(error.message).slice(0,400)}));process.exitCode=1;});
}
