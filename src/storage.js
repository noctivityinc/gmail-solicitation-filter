import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {oauthConfig} from './oauth-config.js';
import {validateSlackConfig} from './review-alerts.js';
export const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
export const defaultConfig=()=>path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(),'.config'),'gmail-solicitation-filter','config.json');
export function outsideRepo(file) {
 if(typeof file!=='string'||!path.isAbsolute(file)) throw Error('Runtime paths must be absolute and outside the repository');
 // Resolve existing ancestors to reject symlinks into the repository too.
 let parent=file, rest=[];
 while(!fs.existsSync(parent)){rest.unshift(path.basename(parent)); const next=path.dirname(parent); if(next===parent)break; parent=next;}
 const real=path.resolve(fs.realpathSync(parent),...rest);
 if(real===ROOT||real.startsWith(ROOT+path.sep))throw Error('Runtime paths must be outside the repository');
 return real;
}
export function atomicData(file,data,{noReplace=false}={}) {
 fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
 const tmp=`${file}.${randomUUID()}.tmp`; let fd,owned=false;
 try {fd=fs.openSync(tmp,'wx',0o600);owned=true;fs.writeFileSync(fd,data);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
 // link() publishes the complete file in one step and fails if ANY target exists.
 if(noReplace){fs.linkSync(tmp,file);fs.unlinkSync(tmp);}else fs.renameSync(tmp,file);
 owned=false;
 const dir=fs.openSync(path.dirname(file),'r');try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}}
 finally{if(fd!==undefined)fs.closeSync(fd);if(owned)fs.unlinkSync(tmp);}
}
export function atomicJSON(file,value,options) {atomicData(file,JSON.stringify(value,null,2)+'\n',options);}
export function readJSON(file,missing=null){try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch(e){if(e.code==='ENOENT')return missing;throw Error(e instanceof SyntaxError?'Invalid JSON in private file.':'Cannot read private JSON file.');}}
export function privateFile(file) {let s;try{s=fs.lstatSync(file);}catch{throw Error('Cannot open required private file.');}if(!s.isFile()||s.isSymbolicLink()||(s.mode&0o077))throw Error('Sensitive file must be a regular non-symlink file with mode 600');}
export function normalizeDomain(domain){if(typeof domain!=='string'||domain.length>253||!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(domain))throw Error('Use an exact DNS domain without URL, wildcard or address');return domain.toLowerCase();}
export function loadDomains(file){privateFile(file);const c=readJSON(file);if(!c||!Array.isArray(c.domains))throw Error('Invalid whitelist');return [...new Set(c.domains.map(normalizeDomain))].sort();}
export function lock(file){const fd=fs.openSync(file+'.lock','wx',0o600);return ()=>{fs.closeSync(fd);fs.unlinkSync(file+'.lock');};}
export const validMailbox=value=>typeof value==='string'&&value.length<=254&&/^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(value);
export function updateDomains(file,action,domain){if(!['add','remove'].includes(action))throw Error('Invalid whitelist action');domain=normalizeDomain(domain);const release=lock(file);try{const domains=loadDomains(file).filter(x=>x!==domain);if(action==='add')domains.push(domain);atomicJSON(file,{domains:domains.sort()});return loadDomains(file);}finally{release();}}
export function loadConfig(file=defaultConfig()) {
 outsideRepo(file);privateFile(file);const c=readJSON(file);
 const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
 const keys=(x,allowed)=>Object.keys(x).every(k=>allowed.includes(k));
 if(!object(c)||!keys(c,['version','apply','oauth','oauthClientFile','tokenFile','expectedMailbox','stateDir','whitelistFile','reconcileSeconds','pubsub','model','slack'])||!object(c.model)||!keys(c.model,['provider','consent','keyEnv','model','keyFile'])||!object(c.pubsub)||!keys(c.pubsub,['topic','subscription','keyFile'])||['topic','subscription','keyFile'].some(k=>typeof c.pubsub[k]!=='string')||typeof c.model.model!=='string'||!c.model.model||(c.model.keyFile!==undefined&&typeof c.model.keyFile!=='string'))throw Error('Invalid configuration shape or unknown field');
 if(c.expectedMailbox!==undefined&&!validMailbox(c.expectedMailbox))throw Error('Invalid expected Gmail mailbox');
 oauthConfig(c);
 if(!c||c.version!==1||typeof c.apply!=='boolean'||!c.model||!['none','jev','openai'].includes(c.model.provider)||typeof c.model.consent!=='boolean')throw Error('Invalid configuration');
 for(const k of ['tokenFile','oauthClientFile','stateDir','whitelistFile'])outsideRepo(c[k]);
 const slackToken=c.slack===undefined?[]:[validateSlackConfig(c.slack).tokenFile].filter(Boolean);
 if(slackToken.length&&outsideRepo(slackToken[0])!==path.resolve(slackToken[0]))throw Error('Slack tokenFile must not be a symlink.');
 const runtimePaths=[file,c.tokenFile,c.oauthClientFile,c.stateDir,c.whitelistFile,...(c.pubsub.keyFile?[c.pubsub.keyFile]:[]),...(c.model.keyFile?[c.model.keyFile]:[]),...slackToken].map(outsideRepo);
 if(new Set(runtimePaths).size!==runtimePaths.length)throw Error('Runtime paths must be distinct');
 if(c.pubsub?.keyFile)outsideRepo(c.pubsub.keyFile);
 if(c.model.provider!=='none'&&(!/^[A-Z][A-Z0-9_]*$/.test(c.model.keyEnv||'')))throw Error('Invalid model key environment variable');
 if(c.model.provider==='openai'&&(typeof c.model.model!=='string'||!c.model.model))throw Error('OpenAI model name required');
 if(!Number.isInteger(c.reconcileSeconds)||c.reconcileSeconds<10||c.reconcileSeconds>86400)throw Error('reconcileSeconds must be 10–86400');
 if(c.pubsub?.topic&&!/^projects\/[^/\s]+\/topics\/[^/\s]+$/.test(c.pubsub.topic))throw Error('Invalid Pub/Sub topic');
 if(c.pubsub?.subscription&&!/^projects\/[^/\s]+\/subscriptions\/[^/\s]+$/.test(c.pubsub.subscription))throw Error('Invalid Pub/Sub subscription');
 loadDomains(c.whitelistFile);return c;
}
export function setup(file=defaultConfig()) {
 outsideRepo(file);if(fs.existsSync(file))throw Error('Configuration already exists');
 const dir=path.dirname(file),stateDir=path.join(dir,'state');
 fs.mkdirSync(dir,{recursive:true,mode:0o700});fs.mkdirSync(stateDir,{recursive:true,mode:0o700});
 const c={version:1,apply:false,oauthClientFile:path.join(dir,'oauth-client.json'),tokenFile:path.join(dir,'token.json'),stateDir,whitelistFile:path.join(dir,'whitelist.json'),reconcileSeconds:60,pubsub:{topic:'',subscription:'',keyFile:''},model:{provider:'jev',consent:false,keyEnv:'JEV_API_KEY',model:'jev-latest'}};
 if(!fs.existsSync(c.whitelistFile))atomicJSON(c.whitelistFile,{domains:[]});
 atomicJSON(file,c);return c;
}
