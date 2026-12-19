import {spawnSync} from 'node:child_process';
import {defaultConfig} from './storage.js';

const validProject=/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const validResource=/^(?!goog)[a-zA-Z][a-zA-Z0-9._~-]{2,254}$/i;
const validEmail=/^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const validSubscriber=/^(?:user|serviceAccount):[a-zA-Z0-9._+%-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const quote=s=>`'${s.replaceAll("'", "'\\''")}'`;

export function parseOptions(args) {
 const o={config:defaultConfig(),topic:'gmail-solicitations',subscription:'gmail-solicitations-worker',action:'plan'};
 const seen=new Set();
 for(let i=0;i<args.length;i++){
  const flag=args[i];
  if(seen.has(flag))throw Error('Duplicate option');
  seen.add(flag);
  if(['--authorize','--provision','--use-existing','--verify'].includes(flag)){
   if(o.action!=='plan')throw Error('Choose one setup action per run');
   o.action=flag.slice(2);continue;
  }
  if(!['--config','--project','--mailbox','--topic','--subscription','--subscriber'].includes(flag))throw Error('Unknown setup option');
  const value=args[++i];
  if(!value||value.startsWith('--'))throw Error(`Missing value for ${flag}`);
  o[flag.slice(2)]=value;
 }
 if(!validProject.test(o.project||''))throw Error('Supply a valid Google Cloud --project ID');
 if(!validEmail.test(o.mailbox||'')||o.mailbox.length>254)throw Error('Supply the intended Gmail --mailbox address');
 if(!validResource.test(o.topic)||!validResource.test(o.subscription))throw Error('Invalid topic or subscription ID');
 if((o.subscriber||o.action==='provision')&&!validSubscriber.test(o.subscriber||''))throw Error('Supply the existing --subscriber as user:EMAIL or serviceAccount:EMAIL');
 return o;
}

function names(o){return {topic:`projects/${o.project}/topics/${o.topic}`,subscription:`projects/${o.project}/subscriptions/${o.subscription}`};}
export function setupPlan(o,status={}) {
 const target=names(o);
 for(const field of ['topic','subscription'])if(status[field]&&status[field]!==target[field])throw Error(`Configured ${field} differs from the target project/resource; use its IDs or a separate config`);
 const params=['--project',o.project,'--mailbox',o.mailbox,'--config',o.config,'--topic',o.topic,'--subscription',o.subscription].map(quote).join(' ');
 const command=`npm run setup:guided -- ${params}`;
 const base='https://console.cloud.google.com', query=`?project=${o.project}`;
 return {project:o.project,mailbox:o.mailbox,config:o.config, ...target,steps:[
  {step:1,title:'Google Cloud setup',next:status.cloudAccess?'Project is readable with local gcloud. After approval, provision with the existing narrow subscriber identity. Read access does not prove write access.':'No local Cloud project read access confirmed. Use an approved shared browser for Cloud Console sign-in, or request the exact IAM grant for an existing provisioning identity. The Console URL is not a remote CLI grant. No SSH or code handoff.',links:{console:`${base}/home/dashboard${query}`,iam:`${base}/iam-admin/iam${query}`,shell:'https://shell.cloud.google.com/'},command:`${command} --provision --subscriber '<type:email>'`,useExistingCommand:`${command} --use-existing`},
  {step:2,title:'Gmail sign-in',next:status.client&&status.token?'Reuse the existing compatible grant if live verification confirms the intended mailbox. Do not generate another sign-in link.':!status.client?`Prepare a matching ${status.oauthMode==='web'?'Web application OAuth client and approved HTTPS callback':'Desktop app OAuth client and reachable loopback browser'} first. Then run the authorize command in a private terminal and provide only its generated sign-in/start link to the mailbox owner.`:'Confirm the configured callback is reachable. Then run the authorize command in a private terminal and provide only its generated link to the mailbox owner.',links:{oauthClients:`${base}/auth/clients${query}`},command:`${command} --authorize`},
  {step:3,title:'Verify, then dry-run',next:'Verify the live mailbox identity and subscriber permission. After approval and watch-owner coordination, run an explicit dry-run with models disabled. Setup never starts a watch or worker.',command:`${command} --verify`,baselineCommand:`node bin/gmail-filter.js run --dry-run --config ${quote(o.config)}`,watchCommand:`node bin/gmail-filter.js watch --dry-run --config ${quote(o.config)}`}
 ]};
}

// No shell or inherited output. Cloud responses and SDK errors are never emitted.
export function gcloud(args){
 const result=spawnSync('gcloud',[...args,'--quiet','--format=json'],{encoding:'utf8',timeout:90000,maxBuffer:1024*1024,env:{...process.env,CLOUDSDK_CORE_DISABLE_PROMPTS:'1'}});
 if(result.status!==0||result.error)return {ok:false,missing:/\bNOT_FOUND\b|(?:Resource not found|was not found)\b/i.test(result.stderr||'')&&!/PERMISSION_DENIED|403|unauthorized|do not have permission/i.test(result.stderr||'')};
 try{return {ok:true,data:JSON.parse(result.stdout||'null')};}catch{return {ok:false};}
}
export function provisionCloud(o,run=gcloud){
 const target=names(o);
 function call(args){return run([...args,`--project=${o.project}`]);}
 function requireOk(result,label){if(!result.ok)throw Error(`Cloud provisioning stopped: ${label}. Check Google Cloud sign-in and project IAM; rerun to resume.`);return result.data;}
 requireOk(call(['services','enable','gmail.googleapis.com','pubsub.googleapis.com']),'enable Gmail and Pub/Sub APIs');
 const topic=call(['pubsub','topics','describe',target.topic]);
 if(topic.missing)requireOk(call(['pubsub','topics','create',target.topic]),'create topic');
 else requireOk(topic,'read topic');
 const subscription=call(['pubsub','subscriptions','describe',target.subscription]);
 if(subscription.missing)requireOk(call(['pubsub','subscriptions','create',target.subscription,`--topic=${target.topic}`]),'create pull subscription');
 else {
  const s=requireOk(subscription,'read subscription');
  if(s?.topic!==target.topic)throw Error('Existing subscription uses a different topic; choose another subscription');
  if(s.pushConfig?.pushEndpoint||s.bigqueryConfig?.table||s.cloudStorageConfig?.bucket||s.bigtableConfig?.table)throw Error('Existing subscription is not a pull subscription; choose another subscription');
 }
 for(const [collection,name,member,role] of [
  ['topics',target.topic,'serviceAccount:gmail-api-push@system.gserviceaccount.com','roles/pubsub.publisher'],
  ['subscriptions',target.subscription,o.subscriber,'roles/pubsub.subscriber']
 ]){
  const policy=requireOk(call(['pubsub',collection,'get-iam-policy',name]),`read ${collection} IAM`);
  if(!policy?.bindings?.some(b=>!b.condition&&b.role===role&&b.members?.includes(member))){
   requireOk(call(['pubsub',collection,'add-iam-policy-binding',name,`--member=${member}`,`--role=${role}`,'--condition=None']),`grant ${role}`);
  }
 }
 return target;
}
