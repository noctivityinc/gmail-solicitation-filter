import {spawnSync} from 'node:child_process';
import {defaultConfig} from './storage.js';

const validProject=/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const validResource=/^(?!goog)[a-zA-Z][a-zA-Z0-9._~-]{2,254}$/i;
const validEmail=/^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const validSubscriber=/^(?:user|serviceAccount):[a-zA-Z0-9._+%-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const quote=s=>`'${s.replaceAll("'", "'\\''")}'`;

export function parseOptions(args) {
 const o={config:defaultConfig(),topic:'gmail-solicitations',subscription:'gmail-solicitations-worker',browser:'remote',action:'plan'};
 const seen=new Set();
 for(let i=0;i<args.length;i++){
  const flag=args[i];
  if(seen.has(flag))throw Error('Duplicate option');
  seen.add(flag);
  if(flag==='--apis-enabled'){o.apisEnabled=true;continue;}
  if(['--authorize','--provision','--use-existing','--verify','--cloud-shell','--cloud-access','--enable-jev'].includes(flag)){
   if(o.action!=='plan')throw Error('Choose one setup action per run');
   o.action=flag.slice(2);continue;
  }
  if(!['--config','--project','--mailbox','--topic','--subscription','--subscriber','--provisioner','--browser','--jev-key-file'].includes(flag))throw Error('Unknown setup option');
  const value=args[++i];
  if(!value||value.startsWith('--'))throw Error(`Missing value for ${flag}`);
  o[flag.slice(2)]=value;
 }
 if(!validProject.test(o.project||''))throw Error('Supply a valid Google Cloud --project ID');
 if(!validEmail.test(o.mailbox||'')||o.mailbox.length>254)throw Error('Supply the intended Gmail --mailbox address');
 if(!validResource.test(o.topic)||!validResource.test(o.subscription))throw Error('Invalid topic or subscription ID');
 if(!['remote','local','ssh'].includes(o.browser))throw Error('--browser must be remote, local, or ssh');
 if((o.subscriber||['provision','cloud-shell'].includes(o.action))&&!validSubscriber.test(o.subscriber||''))throw Error('Supply the existing --subscriber as user:EMAIL or serviceAccount:EMAIL');
 if((o.provisioner||o.action==='cloud-access')&&!validSubscriber.test(o.provisioner||''))throw Error('Supply the existing agent-controlled --provisioner as user:EMAIL or serviceAccount:EMAIL');
 if(o.apisEnabled&&o.action!=='provision')throw Error('--apis-enabled is for --provision only');
 if(o['jev-key-file']&&o.action!=='enable-jev')throw Error('--jev-key-file is for --enable-jev only; provide a private absolute file path, not the key');
 return o;
}

function names(o){return {topic:`projects/${o.project}/topics/${o.topic}`,subscription:`projects/${o.project}/subscriptions/${o.subscription}`};}
export const GCLOUD_INSTALL_URL='https://docs.cloud.google.com/sdk/docs/install';
export function inspectGcloud(o,run=gcloud){
 const version=run(['version']);
 if(!version.ok)return version.notInstalled?'missing':'unavailable';
 const accounts=run(['auth','list']);
 if(!accounts.ok)return 'auth-check-failed';
 const requested=o.provisioner?.split(':')[1];
 if(!Array.isArray(accounts.data)||!accounts.data.some(a=>requested?a.account===requested:a.status==='ACTIVE'))return 'not-signed-in';
 const project=run(['projects','describe',o.project,`--project=${o.project}`,...(requested?[`--account=${requested}`]:[])]);
 return project.ok?'project-readable':'project-not-readable';
}
function cloudNext(status){
 if(status.gcloudStatus==='missing')return 'Google Cloud CLI (gcloud) is not installed on the worker host. Install it there from the official SDK link and rerun setup. Do not request a project access grant to fix a missing dependency.';
 if(status.gcloudStatus==='unavailable'||status.gcloudStatus==='auth-check-failed')return 'gcloud did not pass its local preflight. Repair the installation or CLI configuration on the worker host, then rerun setup.';
 if(status.gcloudStatus==='not-signed-in')return 'gcloud is installed but the selected provisioning identity is not signed in. Use an already authenticated identity, or complete an approved Google Cloud sign-in before requesting project access.';
 if(status.gcloudStatus==='project-readable'||status.cloudAccess)return 'Project is readable with local gcloud. After approval, provision with the existing narrow subscriber identity. Read access does not prove write access.';
 return 'No local Cloud access confirmed. Run cloudAccessCommand with an existing agent-controlled provisioning identity and send its Console links and click-by-click instructions to the project administrator. If no such identity exists, use approved shared browser sign-in or state the exact blocker; do not invent an identity or start an SSH/code relay.';
}
export function gmailAuthorizationRoute(o, status={}){
 if(status.client&&status.token)return {ready:false,next:'Reuse the existing compatible grant if live verification confirms the intended mailbox. Do not generate another sign-in link.'};
 const web=status.oauthMode==='web';
 if(!web&&(o.browser||'remote')==='remote')return {ready:false,next:'Browser-only remote setup requires Web OAuth. A Desktop client can be present but cannot be used for a click-only link on another computer. Prepare an approved HTTPS callback; open the OAuth Clients console link and create a Web application client with that exact redirect. Configure Web mode using docs/web-oauth.md. Do not start the Desktop listener or hand the user an SSH command.'};
 if(!status.client)return {ready:false,next:`Prepare the matching ${web?'Web application':'Desktop app'} OAuth client first. Do not start the authorization timer yet.`};
 return {ready:true,next:web?'Verify the approved HTTPS route before starting the timer. Then run --authorize in a private terminal and give only its generated HTTPS start link to the mailbox owner.':'Confirm '+(o.browser==='ssh'?'the user opted in to SSH and loopback forwarding is ready':'the user’s browser runs on the installation host')+'. Then run --authorize in a private terminal.'};
}
export function consoleLinks(project){
 if(!validProject.test(project))throw Error('Invalid Google Cloud project ID');
 const base='https://console.cloud.google.com', query=`?project=${project}`;
 return {console:`${base}/home/dashboard${query}`,iam:`${base}/iam-admin/iam${query}`,gmailApi:`${base}/apis/library/gmail.googleapis.com${query}`,pubsubApi:`${base}/apis/library/pubsub.googleapis.com${query}`};
}
export function consoleAccessHandoff(o){
 const links=consoleLinks(o.project);
 if(!validSubscriber.test(o.provisioner||''))throw Error('An existing agent-controlled provisioning identity is required');
 const principal=o.provisioner.slice(o.provisioner.indexOf(':')+1);
 return [
  `Google Cloud project: ${o.project}`,
  `1. Open ${links.gmailApi} and click Enable if shown. Do the same at ${links.pubsubApi}. If a page shows Manage, that API is already on.`,
  `2. Open ${links.iam}. Click Grant access, enter ${principal} as the new principal, choose Pub/Sub Admin (roles/pubsub.admin), and save. Use this project only; an equivalent custom role is fine. Do not grant Owner or Editor. This temporary setup access can be removed after the agent verifies the subscription.`,
  '3. Reply when both APIs are enabled and access is granted. The agent will create or verify the topic, subscription and runtime permissions. No passwords, keys, SSH or verification codes are needed for this handoff.'
 ].join('\n');
}
export function cloudShellHandoff(o){
 const {topic,subscription}=names(o);
 if(!validProject.test(o.project)||!validResource.test(o.topic)||!validResource.test(o.subscription)||!validSubscriber.test(o.subscriber||''))throw Error('Invalid Cloud Shell handoff inputs');
 const block=[
  '(', 'set -euo pipefail',
  `PROJECT=${quote(o.project)}`,`TOPIC=${quote(topic)}`,`SUBSCRIPTION=${quote(subscription)}`,`SUBSCRIBER=${quote(o.subscriber)}`,
  'gc() { gcloud --project="$PROJECT" --quiet "$@"; }',
  'ensure_resource() {',
  '  local kind="$1" name="$2" result; shift 2',
  '  if result=$(gc pubsub "$kind" describe "$name" 2>&1); then return; fi',
  '  if [[ "$result" == *PERMISSION_DENIED* || "$result" == *403* || "$result" == *"do not have permission"* ]]; then printf "%s\\n" "$result" >&2; return 1; fi',
  '  if [[ "$result" != *NOT_FOUND* && "$result" != *"Resource not found"* ]]; then printf "%s\\n" "$result" >&2; return 1; fi',
  '  gc pubsub "$kind" create "$name" "$@"',
  '}',
  'gc services enable gmail.googleapis.com pubsub.googleapis.com',
  'ensure_resource topics "$TOPIC"',
  'ensure_resource subscriptions "$SUBSCRIPTION" --topic="$TOPIC"',
  'ACTUAL=$(gc pubsub subscriptions describe "$SUBSCRIPTION" --format="value(topic)")',
  'DELIVERY=$(gc pubsub subscriptions describe "$SUBSCRIPTION" --format="value(pushConfig.pushEndpoint,bigqueryConfig.table,cloudStorageConfig.bucket,bigtableConfig.table)" | tr -d "[:space:]")',
  'if [[ "$ACTUAL" != "$TOPIC" || -n "$DELIVERY" ]]; then printf "%s\\n" "Existing subscription is not a pull subscription for the requested topic." >&2; exit 1; fi',
  'gc pubsub topics add-iam-policy-binding "$TOPIC" --member=serviceAccount:gmail-api-push@system.gserviceaccount.com --role=roles/pubsub.publisher --condition=None',
  'gc pubsub subscriptions add-iam-policy-binding "$SUBSCRIPTION" --member="$SUBSCRIBER" --role=roles/pubsub.subscriber --condition=None',
  'printf "\\nCloud setup complete for %s\\nTopic: %s\\nSubscription: %s\\n" "$PROJECT" "$TOPIC" "$SUBSCRIPTION"',
  ')'
 ].join('\n');
 return {cloudShellUrl:'https://shell.cloud.google.com/',instructions:[
  'Open Google Cloud Shell in your browser. Sign in as the project administrator. Click Authorize if Google asks Cloud Shell to use that account.',
  'Paste the single setup block into the browser terminal. It enables Gmail and Pub/Sub and provisions only the listed project/resources and subscriber binding. No SSH, separate CLI login, or verification code.',
  'When Cloud Shell says “Cloud setup complete,” tell the agent to continue. Send no credentials or terminal dumps.'
 ],block};
}
export function setupPlan(o,status={}) {
 const target=names(o);
 for(const field of ['topic','subscription'])if(status[field]&&status[field]!==target[field])throw Error(`Configured ${field} differs from the target project/resource; use its IDs or a separate config`);
 const params=['--project',o.project,'--mailbox',o.mailbox,'--config',o.config,'--topic',o.topic,'--subscription',o.subscription,'--browser',o.browser||'remote'].map(quote).join(' ');
 const command=`npm run setup:guided -- ${params}`;
 const base='https://console.cloud.google.com', query=`?project=${o.project}`;
 const cloudLinks={...consoleLinks(o.project),installGcloud:GCLOUD_INSTALL_URL};
 const gmail=gmailAuthorizationRoute(o,status);
 const accountArg=o.provisioner?` --provisioner ${quote(o.provisioner)}`:'';
 return {project:o.project,mailbox:o.mailbox,config:o.config, ...target,steps:[
  {step:1,title:'Google Cloud setup',next:cloudNext(status),gcloudStatus:status.gcloudStatus||'not-checked',links:cloudLinks,command:`${command} --provision --subscriber ${quote(o.subscriber||'<type:email>')}${accountArg}`,cloudAccessCommand:`${command} --cloud-access --provisioner ${quote(o.provisioner||'<type:email>')}${o.subscriber?` --subscriber ${quote(o.subscriber)}`:''}`,afterConsoleGrantCommand:`${command} --provision --apis-enabled --subscriber ${quote(o.subscriber||'<type:email>')}${accountArg}`,cloudShellCommand:`${command} --cloud-shell --subscriber ${quote(o.subscriber||'<type:email>')}`,useExistingCommand:`${command} --use-existing`},
  {step:2,title:'Gmail sign-in',next:gmail.next,browser:o.browser||'remote',links:{oauthClients:`${base}/auth/clients${query}`,webSetup:'https://github.com/noctivityinc/gmail-solicitation-filter/blob/main/docs/web-oauth.md'},...(gmail.ready?{command:`${command} --authorize`}:{})},
  {step:3,title:'Connect Jev, verify, then dry-run',next:'Jev is required. Find an authorized TypeSafe/Jev key in the installation’s secret store. If missing, ask for it through an approved private credential intake, not chat. Jev receives sender, subject and limited body text of messages that reach model scoring; no attachments are sent. After approval, use --enable-jev to verify scoring on fictional data and save activation. Then --verify checks Jev, Gmail identity and Pub/Sub. Only then use the approved dry-run commands. Setup never starts filtering.',jevCommand:`${command} --enable-jev`,jevPrivateFileCommand:`${command} --enable-jev --jev-key-file '/absolute/private/jev-api-key'`,command:`${command} --verify`,baselineCommand:`node bin/gmail-filter.js run --dry-run --config ${quote(o.config)}`,watchCommand:`node bin/gmail-filter.js watch --dry-run --config ${quote(o.config)}`}
 ]};
}

// No shell or inherited output. Cloud responses and SDK errors are never emitted.
export function gcloud(args,env=process.env){
 const result=spawnSync('gcloud',[...args,'--quiet','--format=json'],{encoding:'utf8',timeout:90000,maxBuffer:1024*1024,env:{...env,CLOUDSDK_CORE_DISABLE_PROMPTS:'1'}});
 if(result.status!==0||result.error)return {ok:false,notInstalled:result.error?.code==='ENOENT',missing:/\bNOT_FOUND\b|(?:Resource not found|was not found)\b/i.test(result.stderr||'')&&!/PERMISSION_DENIED|403|unauthorized|do not have permission/i.test(result.stderr||'')};
 try{return {ok:true,data:JSON.parse(result.stdout||'null')};}catch{return {ok:false};}
}
export function provisionCloud(o,run=gcloud){
 const target=names(o);
 function call(args){return run([...args,`--project=${o.project}`,...(o.provisioner?[`--account=${o.provisioner.split(':')[1]}`]:[])]);}
 function requireOk(result,label){if(!result.ok)throw Error(`Cloud provisioning stopped: ${label}. Check Google Cloud sign-in and project IAM; rerun to resume.`);return result.data;}
 const apis=['gmail.googleapis.com','pubsub.googleapis.com'];
 if(!o.apisEnabled){
  requireOk(call(['services','enable',...apis]),'enable Gmail and Pub/Sub APIs');
  if(o.verifyWrites){
   const check=call(['services','list','--enabled','--filter=config.name:(gmail.googleapis.com pubsub.googleapis.com)']);
   if(!check.ok||!Array.isArray(check.data)||!apis.every(api=>check.data.some(v=>v.config?.name===api)))throw Error('Cloud readback did not verify the Gmail and Pub/Sub APIs.');
  }
 }
 const topic=call(['pubsub','topics','describe',target.topic]);
 if(topic.missing){
  requireOk(call(['pubsub','topics','create',target.topic]),'create topic');
  if(o.verifyWrites){
   const check=call(['pubsub','topics','describe',target.topic]);
   if(!check.ok||check.data?.name!==target.topic)throw Error('Cloud readback did not verify the topic.');
  }
 }
 else requireOk(topic,'read topic');
 let subscription=call(['pubsub','subscriptions','describe',target.subscription]);
 if(subscription.missing){
  requireOk(call(['pubsub','subscriptions','create',target.subscription,`--topic=${target.topic}`]),'create pull subscription');
  if(o.verifyWrites){
   subscription=call(['pubsub','subscriptions','describe',target.subscription]);
   if(!subscription.ok||subscription.data?.name!==target.subscription)throw Error('Cloud readback did not verify the pull subscription.');
  }
 }
 if(!subscription.missing){
  const s=requireOk(subscription,'read subscription');
  if(s?.topic!==target.topic)throw Error('Existing subscription uses a different topic; choose another subscription');
  if(s.pushConfig?.pushEndpoint||s.bigqueryConfig?.table||s.cloudStorageConfig?.bucket||s.bigtableConfig?.table)throw Error('Existing subscription is not a pull subscription; choose another subscription');
 }
 for(const [collection,name,member,role] of [
  ['topics',target.topic,'serviceAccount:gmail-api-push@system.gserviceaccount.com','roles/pubsub.publisher'],
  ['subscriptions',target.subscription,o.subscriber,'roles/pubsub.subscriber']
 ]){
  const policyArgs=['pubsub',collection,'get-iam-policy',name];
  const hasBinding=policy=>policy?.bindings?.some(b=>!b.condition&&b.role===role&&b.members?.includes(member));
  const policy=requireOk(call(policyArgs),`read ${collection} IAM`);
  if(!hasBinding(policy)){
   requireOk(call(['pubsub',collection,'add-iam-policy-binding',name,`--member=${member}`,`--role=${role}`,'--condition=None']),`grant ${role}`);
   if(o.verifyWrites){
    const check=call(policyArgs);
    if(!check.ok||!hasBinding(check.data))throw Error(`Cloud readback did not verify ${role} on the requested ${collection}.`);
   }
  }
 }
 return target;
}
