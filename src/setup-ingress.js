import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {oauthConfig} from './oauth-config.js';
import {outsideRepo} from './storage.js';

const LOOPBACK='127.0.0.1';
const PREFIX='/filter-auth/';
const CALLBACK=PREFIX+'callback';
const CHALLENGE='x-filter-probe';
const PROOF='x-filter-probe-proof';

function publicCallback(baseUrl) {
 const invalid=()=>Error('Enter the canonical public HTTPS origin only (no credentials, path, query or fragment).');
 if(typeof baseUrl!=='string') throw invalid();
 let url;
 try {url=new URL(baseUrl);} catch {throw invalid();}
 if(url.protocol!=='https:'||url.username||url.password||
    ![url.origin,url.origin+'/'].includes(baseUrl)||
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(url.hostname)||
    /^[\d.]+$/.test(url.hostname)||url.hostname.length>253) throw invalid();
 const target=new URL(CALLBACK,url.origin);
 oauthConfig({oauth:{mode:'web',redirectUri:target.href,listenPort:1024}});
 return target;
}

const countHeader=(req,name)=>req.rawHeaders.filter((value,i)=>i%2===0&&value.toLowerCase()===name).length;

async function openProbe(target,port=0) {
 let challenge,proof,served;
 const server=http.createServer({maxHeaderSize:8192},(req,res)=>{
  const valid=challenge&&!served&&req.rawHeaders.length<=80&&req.socket.remoteAddress===LOOPBACK&&req.method==='GET'&&
   req.url===CALLBACK&&req.headers.host===target.host&&countHeader(req,'host')===1&&
   req.headers[CHALLENGE]===challenge&&countHeader(req,CHALLENGE)===1&&
   !req.headers['transfer-encoding']&&[undefined,'0'].includes(req.headers['content-length']);
  if(valid)served=true;
  res.writeHead(valid?204:404,{'Cache-Control':'no-store',Connection:'close',...(valid?{[PROOF]:proof}:{})});
  res.end();
 });
 server.headersTimeout=5000;
 server.requestTimeout=5000;
 // Keep the parser's byte limit, but don't truncate before counting duplicates.
 server.maxHeadersCount=0;
 server.maxConnections=32;
 server.on('clientError',(_error,socket)=>socket.destroy());
 try {
  await new Promise((resolve,reject)=>{
   server.once('error',reject);
   server.listen(port,LOOPBACK,()=>{server.removeListener('error',reject);resolve();});
  });
 } catch {throw Error('Could not bind the OAuth ingress probe to the selected loopback port; free it and retry.');}
 server.on('error',()=>{server.close();server.closeAllConnections();});
 return {
  port:server.address().port,
  arm(){challenge=randomBytes(32).toString('base64url');proof=randomBytes(32).toString('base64url');served=false;return challenge;},
  accepts(reply){return served&&reply?.status===204&&reply.headers?.[PROOF]===proof;},
  disarm(){challenge=proof=null;served=false;},
  async close(){const closed=new Promise(resolve=>server.close(resolve));server.closeAllConnections();await closed;},
 };
}

// Direct, certificate-validated HTTPS; no automatic redirects, proxy environment,
// cookie jar or response body processing. The late verifier supplies synthetic fields.
function requestHttps(target,{headers,signal}) {
 return new Promise((resolve,reject)=>{
  const req=https.request(target,{method:'GET',headers,signal,agent:false,rejectUnauthorized:true,maxHeaderSize:8192},res=>{
   resolve({status:res.statusCode,headers:res.headers});
   res.destroy();
  });
  req.on('error',reject);
  req.end();
 });
}

async function probeRoute(probe,target,request,timeoutMs) {
 const controller=new AbortController();
 let timer;
 try {
  const headers={[CHALLENGE]:probe.arm(),'Cache-Control':'no-store'};
  const timeout=new Promise(resolve=>{timer=setTimeout(()=>{controller.abort();resolve(null);},timeoutMs);});
  const reply=await Promise.race([request(new URL(target.href),{headers,signal:controller.signal,listenPort:probe.port}),timeout]);
  return probe.accepts(reply);
 } catch {return false;}
 finally {clearTimeout(timer);controller.abort();probe.disarm();}
}

async function privateDir(stateDir) {
 const dir=outsideRepo(stateDir);
 if(/[\u0000-\u001f\u007f]/.test(dir)) throw Error('Invalid OAuth ingress state directory.');
 await fs.mkdir(dir,{mode:0o700,recursive:true});
 const s=await fs.lstat(dir);
 if(!s.isDirectory()||s.uid!==process.getuid()||(s.mode&0o077)) throw Error('Use an installer-owned private OAuth ingress state directory (mode 0700).');
 return dir;
}

async function readPrivate(file) {
 let handle;
 try {handle=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);}
 catch(error){if(error.code==='ENOENT') return undefined;throw Error('Could not safely read the OAuth ingress state artifact.');}
 try {
  const info=await handle.stat();
  if(!info.isFile()||info.uid!==process.getuid()||(info.mode&0o077)||info.size>8192) throw Error('Unsafe OAuth ingress state artifact.');
  return await handle.readFile('utf8');
 } finally {await handle.close();}
}

// Publish without exposing partially written content or replacing an existing path.
async function publish(file,contents,mode=0o600,keepOpen=false) {
 const temp=path.join(path.dirname(file),`.filter-auth-${randomUUID()}.tmp`);
 const handle=await fs.open(temp,keepOpen?'wx+':'wx',mode);
 let linked=false;
 try {
  await handle.writeFile(contents);
  await handle.sync();
  try {await fs.link(temp,file);} catch(error){if(error.code==='EEXIST') return null;throw error;}
  linked=true;
  return keepOpen?handle:true;
 } finally {
  if(!(linked&&keepOpen))await handle.close();
  // Never lose ownership of an already published include if temp cleanup fails.
  await fs.unlink(temp).catch(error=>{if(!(linked&&keepOpen))throw error;});
 }
}

function matchState(value,target) {
 if(!value||!Number.isInteger(value.listenPort)||value.listenPort<1024||value.listenPort>65535||value.redirectUri!==target.href) {
  throw Error('OAuth origin or port conflicts with the saved ingress selection or existing Web OAuth config. Use the same origin and port or an isolated setup state directory.');
 }
 return {redirectUri:value.redirectUri,listenPort:value.listenPort};
}

function nginxSnippet(target,port) {
 // Both substitutions come exclusively from validated URL and socket/config values.
 return `location ^~ /filter-auth/ {
    access_log off;
    error_log /dev/null emerg;
    log_subrequest off;
    proxy_pass http://127.0.0.1:${port};
    proxy_http_version 1.1;
    proxy_set_header Host ${target.host};
    proxy_set_header Connection "";
    proxy_set_header X-Forwarded-Host "";
    proxy_set_header X-Forwarded-Proto "";
    proxy_set_header X-Original-URI "";
    proxy_pass_request_headers on;
    proxy_pass_request_body off;
    proxy_set_header Content-Length "";
    proxy_redirect off;
    proxy_intercept_errors off;
    proxy_buffering off;
    proxy_cache off;
    proxy_next_upstream off;
}
`;
}

async function retryRoute(selection,target,request,timeoutMs) {
 const probe=await openProbe(target,selection.listenPort);
 try {return await probeRoute(probe,target,request,timeoutMs);}
 finally {await probe.close();}
}

const NGINX='/usr/sbin/nginx';
const NGINX_FILE='gmail-filter-auth.conf';

async function trustedIncludeDirectory(dir) {
 if(typeof dir!=='string'||dir==='/'||!/^(?:\/[a-zA-Z0-9_.-]+)+$/.test(dir)||path.normalize(dir)!==dir) return false;
 try {
  if(outsideRepo(dir)!==dir||await fs.realpath(dir)!==dir) return false;
  const uid=process.geteuid();
  let ancestor='/', privateBoundary=false;
  for(const part of dir.slice(1).split('/')){
   ancestor=path.join(ancestor,part);
   const info=await fs.lstat(ancestor);
   if(!info.isDirectory()||![0,uid].includes(info.uid)) return false;
   // A root-owned sticky shared ancestor (e.g. /tmp) protects trusted entries.
   // Below an owner-private directory, other local users cannot reach children.
   if((info.mode&0o022)&&!(privateBoundary||(ancestor!==dir&&info.uid===0&&(info.mode&0o1000)))) return false;
   if(info.uid===uid&&!(info.mode&0o077)) privateBoundary=true;
  }
  await fs.access(dir,constants.W_OK|constants.X_OK);
  return true;
 } catch {return false;}
}

async function nginxAvailable() {
 try {
  const s=await fs.lstat(NGINX);
  if(!s.isFile()||s.uid!==0||(s.mode&0o022)||await fs.realpath(NGINX)!==NGINX) return false;
  await fs.access(NGINX,constants.X_OK);
  return true;
 } catch {return false;}
}

function runStandardNginx(...args) {
 return new Promise((resolve,reject)=>{
  // No interactive privilege escalation, custom config, shell, inherited env,
  // stdin, or forwarding potentially sensitive nginx diagnostic output.
  const child=spawn(NGINX,args,{stdio:'ignore',cwd:'/',env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C'},timeout:10000,killSignal:'SIGKILL'});
  child.once('error',reject);
  child.once('close',code=>code===0?resolve():reject(Error('nginx command failed.')));
 });
}

const rollbackRequested='The installer removed its own include and a rollback reload was requested; active routes were not verified. Verify that nginx is serving the restored configuration before continuing.';

async function tryNginx({ask,confirm,target,snippet,checkRoute,canRunNginx,runNginx}) {
 if(!await canRunNginx()) return false;
 const dir=await ask('Optional nginx adapter: enter the absolute path to the existing dedicated location-include directory for this host, or leave blank for operator handoff.');
 if(!await trustedIncludeDirectory(dir)) return false;
 const file=path.join(dir,NGINX_FILE);
 if(await confirm(`Confirm ${file} would be included exclusively inside the existing server for ${target.host} (including if behind a local TLS edge), never another server or a global include. Confirm the running instance uses /usr/sbin/nginx with its default config and supports direct reload. Approve creating only this new file, testing with nginx -t, reloading if valid, and removing our file and reloading the restored config if setup stops before the final route proof? Do not edit the include or its directory while setup is pending.`)!==true||
    !await trustedIncludeDirectory(dir)) return false;
 let handle;
 try {handle=await publish(file,snippet,0o644,true);} catch {return false;}
 if(!handle) return false;
 let reloadAttempted=false;
 const pending={
  async keep(){await handle.close();},
  async rollback(){
   try {
    // The open descriptor pins our inode against reuse. Read only the owned
    // file, and recheck the directory entry after checking its exact bytes.
    if(!await trustedIncludeDirectory(dir)) throw Error();
    const identity=await handle.stat({bigint:true});
    const expected=Buffer.from(snippet);
    const sameFile=current=>current.isFile()&&current.dev===identity.dev&&current.ino===identity.ino&&current.size===BigInt(expected.length);
    if(!sameFile(await fs.lstat(file,{bigint:true}))) throw Error();
    const actual=Buffer.alloc(expected.length);
    const {bytesRead}=await handle.read(actual,0,actual.length,0);
    if(bytesRead!==actual.length||!actual.equals(expected)||!sameFile(await fs.lstat(file,{bigint:true}))) throw Error();
    await fs.unlink(file);
    if(reloadAttempted){await runNginx('-t');await runNginx('-s','reload');}
   } catch {throw Error(`Could not safely complete nginx rollback for ${file}; the active configuration could not be verified. Have the operator inspect this isolated include and restore and verify the active configuration before retrying.`);}
   finally {await handle.close();}
   return reloadAttempted?'rollback-requested':false;
  },
 };
 try {
  await runNginx('-t');
  reloadAttempted=true;
  await runNginx('-s','reload');
  if(await checkRoute()) return pending;
  // A signal-based reload may complete slightly after the command returns.
  await delay(250);
  if(await checkRoute()) return pending;
 } catch {/* Roll back this adapter's own write, without displaying command errors. */}
 return pending.rollback();
}

// Interactive Web OAuth only. existing may be the installer config, its oauth
// block, or a previous selection. Only the origin and port are persisted;
// every invocation repeats capture approval and the early reachability check.
export async function prepareIngress({baseUrl,stateDir,ask,confirm,print,existing}, {request=requestHttps,timeoutMs=5000,canRunNginx=nginxAvailable,runNginx=runStandardNginx}={}) {
 const dir=await privateDir(stateDir);
 const stateFile=path.join(dir,'setup-ingress.json');
 const raw=await readPrivate(stateFile);
 let saved;
 if(raw!==undefined){try{saved=JSON.parse(raw);if(!saved||typeof saved.redirectUri!=='string')throw Error();}catch{throw Error('Invalid saved OAuth ingress selection.');}}
 const configured=existing?.oauth??existing;
 const web=configured?.mode==='web'||configured?.redirectUri!==undefined?configured:undefined;
 const fromExisting=saved??web;
 if(fromExisting&&typeof fromExisting.redirectUri!=='string') throw Error('Invalid existing Web OAuth redirect URI.');
 let priorOrigin;
 if(fromExisting){try{priorOrigin=new URL(fromExisting.redirectUri).origin;}catch{throw Error('Invalid existing Web OAuth redirect URI.');}}
 const target=publicCallback(baseUrl??priorOrigin??await ask('What is the approved public HTTPS origin for this installation?'));
 const prior=saved?matchState(saved,target):null;
 const config=web?matchState(web,target):null;
 if(prior&&config&&prior.listenPort!==config.listenPort) throw Error('Configured OAuth port conflicts with the saved ingress selection. Preserve both files and use the original matched setup or a separate private configuration; do not repoint the existing proxy.');
 const capture=`As ingress operator for ${target.host}, confirm secret capture is disabled for ${PREFIX} on the entire chain: ngrok account Full Capture, endpoint inspection, Traffic Policy/exports, and any proxy, access/error logs or APM that could record query values, Cookie, Set-Cookie or Location. Ordinary metadata retention is not a blocker. The TLS provider can see the temporary code in transit.`;
 if(await confirm(`${capture} Approve checking this route?`)!==true) {
  throw Error('OAuth ingress blocked: the operator has not confirmed secret-capture safeguards.');
 }
 const probe=await openProbe(target,(prior??config)?.listenPort);
 const selection={redirectUri:target.href,listenPort:probe.port};
 let pending, rollback;
 function cleanup() {
  if(!pending) return rollback;
  const owned=pending;
  pending=undefined;
  rollback=owned.rollback().then(()=>print(rollbackRequested),error=>print(error.message));
  return rollback;
 }
 async function beforeWebLink({redirectUri,listenPort,verifyIngress}={}) {
  try {
   if(redirectUri!==selection.redirectUri||listenPort!==selection.listenPort||typeof verifyIngress!=='function') {
    throw Error('OAuth ingress preflight requires the selected, bound authorization listener.');
   }
   if(await confirm(`Before issuing the Gmail consent link: ${capture} Is this still true for the active route?`)!==true) {
    throw Error('OAuth ingress blocked: the operator has not reconfirmed secret-capture safeguards for the active route.');
   }
   try {await verifyIngress(request,{timeoutMs});}
   catch {throw Error('OAuth ingress preflight failed on the active route. Check the exact public Host, prefix, queries, cookies, and redirect headers, then rerun setup.');}
   if(rollback) throw Error('OAuth ingress was rolled back before the final proof. Rerun setup.');
   if(pending){const owned=pending;pending=undefined;await owned.keep();}
  } catch(error) {
   await cleanup();
   throw error;
  }
 }
 const ready=()=>({...selection,beforeWebLink,...(pending?{cleanup}:{})});
 try {
  if(!prior&&!await publish(stateFile,JSON.stringify(selection,null,2)+'\n')) throw Error('Another setup selected the OAuth ingress. Rerun setup to resume that selection.');
  if(await probeRoute(probe,target,request,timeoutMs)) return ready();
 } finally {await probe.close();}

 const snippetFile=path.join(dir,'filter-auth.nginx.conf');
 const snippet=nginxSnippet(target,selection.listenPort);
 const checkRoute=()=>retryRoute(selection,target,request,timeoutMs);
 const adapter=await tryNginx({ask,confirm,target,snippet,checkRoute,canRunNginx,runNginx});
 if(adapter?.rollback){pending=adapter;return ready();}
 if(!await publish(snippetFile,snippet)&&await readPrivate(snippetFile)!==snippet) throw Error('The staged OAuth ingress snippet already exists and differs; it was not overwritten.');
 const rollbackNotice=adapter==='rollback-requested'?`${rollbackRequested} `:'';
 await print(`${rollbackNotice}Ingress operator: route only ${PREFIX} for ${target.host} to http://${LOOPBACK}:${selection.listenPort}. Preserve the prefix, query, Cookie, Set-Cookie, Location and x-filter-probe-* headers; forward the literal public Host. For nginx copy only the location in ${JSON.stringify(snippetFile)} inside the existing server for that host (or the existing server behind its TLS edge), not a global include. For another proxy implement the same route and secret-capture restrictions. Validate the active proxy config (nginx: nginx -t), then reload using its existing supervisor with approval. Do not repoint the tunnel. Confirm here to retry the same route and port.`);
 if(await confirm('Has the ingress operator mounted and validated that prefix, reloaded the correct proxy, and confirmed secret-capture safeguards on the final route?')===true&&
    await retryRoute(selection,target,request,timeoutMs)) return ready();
 throw Error('OAuth ingress has no verified route to this installation. Rerun setup after the operator completes the handoff.');
}
