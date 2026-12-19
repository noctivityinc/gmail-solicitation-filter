import http from 'node:http';
import {randomBytes} from 'node:crypto';
import {google} from 'googleapis';
import fs from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {readJSON,privateFile,atomicJSON,outsideRepo,lock} from './storage.js';
import {oauthConfig} from './oauth-config.js';
import {webCallbackServer} from './web-auth.js';
export const SCOPE='https://www.googleapis.com/auth/gmail.modify';
export function validateScopes(scope){const scopes=typeof scope==='string'?scope.trim().split(/\s+/):[];if(scopes.length!==1||scopes[0]!==SCOPE)throw Error('OAuth grant must contain gmail.modify only; reauthorize with a dedicated mode-matched client');}
export async function callbackServer(state,{timeoutMs=180000}={}){
 let resolve,reject,timer;
 const code=new Promise((yes,no)=>{resolve=yes;reject=no;});
 // Consumers attach once the listener is ready; prevent an unhandled timeout rejection.
 code.catch(()=>{});
 const server=http.createServer((req,res)=>{
  const u=new URL(req.url,'http://127.0.0.1');
  const send=(status,text)=>{res.writeHead(status,{'Content-Type':'text/plain','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'"});res.end(text);};
  if(req.socket.remoteAddress!=='127.0.0.1'||req.method!=='GET'||u.pathname!=='/oauth2callback'){send(404,'Not found');return;}
  if(u.searchParams.getAll('state').length!==1||u.searchParams.get('state')!==state){send(400,'Invalid authorization state');return;}
  if(u.searchParams.has('error')){send(400,'Authorization denied');reject(Error('Authorization denied'));close();return;}
  if(u.searchParams.getAll('code').length!==1||!u.searchParams.get('code')){send(400,'Missing code');return;}
  send(200,'Authorization received. You may close this window.');resolve(u.searchParams.get('code'));close();
 });
 function close(){clearTimeout(timer);server.close();server.closeIdleConnections();}
 await new Promise((yes,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',yes);});
 timer=setTimeout(()=>{reject(Error('OAuth callback timed out'));close();},timeoutMs);
 return {redirectUri:`http://127.0.0.1:${server.address().port}/oauth2callback`,code,close};
}
export function credentials(config) {
 try {
 const oauth=oauthConfig(config);
 outsideRepo(config.oauthClientFile);privateFile(config.oauthClientFile);
 const json=readJSON(config.oauthClientFile),kind=oauth.mode==='web'?'web':'installed';
 const c=json?.[kind];
 if(!c || json[kind==='web'?'installed':'web'] || typeof c.client_id!=='string' || !c.client_id ||
    typeof c.client_secret!=='string' || !c.client_secret ||
    c.auth_uri!=='https://accounts.google.com/o/oauth2/auth' || c.token_uri!=='https://oauth2.googleapis.com/token') {
  throw Error('Use an unmodified Google OAuth client JSON matching the configured mode');
 }
 if(kind==='web' && (!Array.isArray(c.redirect_uris)||!c.redirect_uris.includes(oauth.redirectUri))) {
  throw Error('OAuth redirectUri must exactly match a registered redirect in the downloaded Web client JSON');
 }
 return c;
 } catch {throw Error('Invalid private Google OAuth client: check mode, official endpoints and exact registered Web redirect URI');}
}

class AuthorizationTimeout extends Error {}
class MailboxMismatch extends Error {}
class TokenAlreadyExists extends Error {}
function assertFreshToken(file,required){
 if(required&&fs.lstatSync(file,{throwIfNoEntry:false}))throw new TokenAlreadyExists('Installer will not replace an existing Gmail token.');
}
async function beforeDeadline(operation,deadline) {
 let timer;
 try {
  return await Promise.race([operation(),new Promise((_,reject)=>{
   timer=setTimeout(()=>reject(new AuthorizationTimeout('Authorization timed out')),Math.max(1,deadline-Date.now()));
  })]);
 } finally {clearTimeout(timer);}
}

function savedGrant(config,{
 createAuth=(...args)=>new google.auth.OAuth2(...args),
 createGmail=auth=>google.gmail({version:'v1',auth}), timeoutMs=15000,
}={}){
 const c=credentials(config);
 const file=outsideRepo(config.tokenFile);privateFile(config.tokenFile);
 let saved=readJSON(file);
 const {refresh_token}=saved||{};
 if(typeof refresh_token!=='string'||!refresh_token)throw Error('Saved Gmail grant has no refresh token.');
 function client(){
  const auth=createAuth(c.client_id,c.client_secret);
  auth.transporter.defaults={...auth.transporter.defaults,timeout:timeoutMs,maxRedirects:0};
  return auth;
 }
 async function renew(auth,deadline){
  auth.setCredentials({refresh_token});
  let renewed;
  try {
   ({credentials:renewed}=await beforeDeadline(()=>auth.refreshAccessToken(),deadline));
   if(typeof renewed?.access_token!=='string'||!renewed.access_token)throw Error();
  }catch{throw Error('Could not renew saved Gmail grant with the configured client.');}
  let scope=renewed.scope;
  if(scope===undefined){
   try {
    const info=await beforeDeadline(()=>auth.getTokenInfo(renewed.access_token),deadline);
    scope=Array.isArray(info.scopes)?info.scopes.join(' '):undefined;
   }catch{throw Error('Could not verify the renewed Gmail grant scopes.');}
  }
  validateScopes(scope);
  return {access_token:renewed.access_token,scope,...(Number.isFinite(renewed.expiry_date)?{expiry_date:renewed.expiry_date}:{})};
 }
 // Cache only a checked bearer, never change the selected refresh token, and never
 // overwrite a grant replaced since startup or one being written by an authorizer.
 function persist(fresh){
  let release;
  try{
   release=lock(file+'.authorize');
   privateFile(config.tokenFile);
   if(outsideRepo(config.tokenFile)!==file||!isDeepStrictEqual(readJSON(file),saved))return;
   const next={...saved,...fresh};
   if(fresh.expiry_date===undefined)delete next.expiry_date;
   atomicJSON(file,next);saved=next;
  }catch{/* The cache is optional; the verified in-memory grant still works. */}
  finally{if(release)release();}
 }
 return {client,createGmail,timeoutMs,renew,persist};
}

// Injection is for synthetic tests. Production uses googleapis and its pinned Google endpoints.
export async function renewedGmailSession(config,options,{runtime=false}={}){
 const grant=savedGrant(config,options),auth=grant.client(),deadline=Date.now()+grant.timeoutMs;
 const fresh=await grant.renew(auth,deadline);
 // Prevent profile probing from refreshing or retrying with a different bearer.
 auth.setCredentials({access_token:fresh.access_token});
 const gmail=grant.createGmail(auth),startedAt=Date.now();
 let profile;
 try{profile=(await beforeDeadline(()=>gmail.users.getProfile({userId:'me',fields:runtime?'emailAddress,historyId':'emailAddress'},{timeout:Math.max(1,deadline-Date.now()),maxRedirects:0}),deadline)).data;}
 catch{throw Error('Could not verify the renewed Gmail profile.');}
 return {gmail,profile,startedAt,enableRuntimeRefresh(){
  auth.setCredentials(fresh);
  auth.refreshHandler=async()=>{
   const next=await grant.renew(grant.client(),Date.now()+grant.timeoutMs);
   grant.persist(next);
   return next;
  };
 }};
}

export async function renewedGmailProfile(config,options){
 return (await renewedGmailSession(config,options)).profile.emailAddress;
}

export async function authorize(config,print=console.log,{
 createAuth=(...args)=>new google.auth.OAuth2(...args),
 createGmail=auth=>google.gmail({version:'v1',auth}), timeoutMs=180000, expectedEmail, requireNewToken=false, beforeWebLink,
}={}) {
 const oauth=oauthConfig(config),c=credentials(config);
 if(fs.existsSync(config.tokenFile))privateFile(config.tokenFile);
 const tokenFile=outsideRepo(config.tokenFile);
 fs.mkdirSync(path.dirname(tokenFile),{recursive:true,mode:0o700});
 let release;
 try {release=lock(tokenFile+'.authorize');} catch {throw Error('Authorization already locked for this token target; verify no authorizer is active before removing a stale lock');}
 let callback,emitted=false;
 let deadline=Date.now()+timeoutMs;
 try {
  assertFreshToken(config.tokenFile,requireNewToken);
  const state=randomBytes(32).toString('hex');
  if(oauth.mode==='desktop')callback=await callbackServer(state,{timeoutMs});
  const redirectUri=oauth.mode==='web'?oauth.redirectUri:callback.redirectUri;
  const auth=createAuth(c.client_id,c.client_secret,redirectUri);
  const {codeVerifier,codeChallenge}=await auth.generateCodeVerifierAsync();
  const authorizationUrl=auth.generateAuthUrl({access_type:'offline',prompt:'consent',scope:[SCOPE],
   include_granted_scopes:false,state,code_challenge:codeChallenge,code_challenge_method:'S256'});
  if(oauth.mode==='web'){
   callback=await webCallbackServer(state,{...oauth,authorizationUrl,timeoutMs,deferStart:!!beforeWebLink});
   if(beforeWebLink){
    if(await beforeDeadline(()=>beforeWebLink({redirectUri,listenPort:oauth.listenPort,verifyIngress:callback.verifyIngress}),deadline)===false)throw Error('Web route verification failed');
    callback.start();
    deadline=Date.now()+timeoutMs;
   }
   if(Date.now()>=deadline||(callback.active&&!callback.active()))throw Error('Authorization expired');
  }
  print(oauth.mode==='web'?callback.startUrl:authorizationUrl);
  emitted=true;
  const code=await callback.code;
  // Bound all network work and do not allow a late exchange to write after timeout.
  const remaining=()=>Math.max(1,deadline-Date.now());
  auth.transporter.defaults={...auth.transporter.defaults,timeout:remaining(),maxRedirects:0};
  const {tokens}=await beforeDeadline(()=>auth.getToken({code,codeVerifier,redirect_uri:redirectUri}),deadline);
  validateScopes(tokens.scope);
  if(typeof tokens.refresh_token!=='string'||!tokens.refresh_token)throw Error('Missing refresh token');
  auth.setCredentials(tokens);
  const profile=await beforeDeadline(()=>createGmail(auth).users.getProfile({userId:'me'},{timeout:remaining()}),deadline);
  const email=profile.data.emailAddress;
  if(typeof email!=='string'||email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw Error('Invalid Gmail profile');
  if(expectedEmail&&email.toLowerCase()!==expectedEmail.toLowerCase())throw new MailboxMismatch('The Google account selected does not match the requested mailbox. No token was saved.');
  if(Date.now()>=deadline || (callback.active&&!callback.active()))throw Error('Authorization expired');
  try{atomicJSON(tokenFile,tokens,{noReplace:requireNewToken});}catch(error){
   if(requireNewToken&&error.code==='EEXIST')throw new TokenAlreadyExists('Installer will not replace an existing Gmail token.');
   throw error;
  }
  privateFile(tokenFile);
  if(callback.complete)await callback.complete(true);
  return {authorized:true,email};
 } catch (error) {
  if(error instanceof AuthorizationTimeout||Date.now()>=deadline)callback?.close();
  if(emitted&&callback?.complete)await callback.complete(false);
  // Never propagate OAuth/Gaxios errors: they can contain codes, tokens and request URLs.
  if(error instanceof MailboxMismatch||error instanceof TokenAlreadyExists)throw error;
  throw Error('Authorization failed or expired. Check client, consent, proxy and permissions; previous token was not replaced unless persistence failed');
 } finally {callback?.close();release();}
}
export function gmailClient(config){
 // Legacy guided verification is also read-only and cannot use an on-disk bearer.
 const grant=savedGrant(config),auth=grant.client();
 auth.refreshHandler=()=>grant.renew(grant.client(),Date.now()+grant.timeoutMs);
 return grant.createGmail(auth);
}
