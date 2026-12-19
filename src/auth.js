import http from 'node:http';
import {randomBytes} from 'node:crypto';
import {google} from 'googleapis';
import fs from 'node:fs';
import path from 'node:path';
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
async function beforeDeadline(operation,deadline) {
 let timer;
 try {
  return await Promise.race([operation(),new Promise((_,reject)=>{
   timer=setTimeout(()=>reject(new AuthorizationTimeout('Authorization timed out')),Math.max(1,deadline-Date.now()));
  })]);
 } finally {clearTimeout(timer);}
}

// Injection is for synthetic tests. Production uses googleapis and its pinned Google endpoints.
export async function authorize(config,print=console.log,{
 createAuth=(...args)=>new google.auth.OAuth2(...args),
 createGmail=auth=>google.gmail({version:'v1',auth}), timeoutMs=180000, expectedEmail,
}={}) {
 const oauth=oauthConfig(config),c=credentials(config);
 if(fs.existsSync(config.tokenFile))privateFile(config.tokenFile);
 const tokenFile=outsideRepo(config.tokenFile);
 fs.mkdirSync(path.dirname(tokenFile),{recursive:true,mode:0o700});
 let release;
 try {release=lock(tokenFile+'.authorize');} catch {throw Error('Authorization already locked for this token target; verify no authorizer is active before removing a stale lock');}
 let callback;
 const deadline=Date.now()+timeoutMs;
 try {
  const state=randomBytes(32).toString('hex');
  if(oauth.mode==='desktop')callback=await callbackServer(state,{timeoutMs});
  const redirectUri=oauth.mode==='web'?oauth.redirectUri:callback.redirectUri;
  const auth=createAuth(c.client_id,c.client_secret,redirectUri);
  const {codeVerifier,codeChallenge}=await auth.generateCodeVerifierAsync();
  const authorizationUrl=auth.generateAuthUrl({access_type:'offline',prompt:'consent',scope:[SCOPE],
   include_granted_scopes:false,state,code_challenge:codeChallenge,code_challenge_method:'S256'});
  if(oauth.mode==='web')callback=await webCallbackServer(state,{...oauth,authorizationUrl,timeoutMs});
  print(oauth.mode==='web'?callback.startUrl:authorizationUrl);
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
  atomicJSON(tokenFile,tokens);privateFile(tokenFile);
  if(callback.complete)await callback.complete(true);
  return {authorized:true,email};
 } catch (error) {
  if(error instanceof AuthorizationTimeout||Date.now()>=deadline)callback?.close();
  if(callback?.complete)await callback.complete(false);
  // Never propagate OAuth/Gaxios errors: they can contain codes, tokens and request URLs.
  if(error instanceof MailboxMismatch)throw error;
  throw Error('Authorization failed or expired. Check client, consent, proxy and permissions; previous token was not replaced unless persistence failed');
 } finally {callback?.close();release();}
}
export function gmailClient(config){
 const c=credentials(config);privateFile(config.tokenFile);const tokens=readJSON(config.tokenFile);validateScopes(tokens?.scope);
 const auth=new google.auth.OAuth2(c.client_id,c.client_secret);auth.setCredentials(tokens);
 auth.transporter.defaults={...auth.transporter.defaults,maxRedirects:0};
 // The library refreshes automatically. Persist refreshed credentials without logging them.
 auth.on('tokens',fresh=>{const merged={...readJSON(config.tokenFile),...fresh};validateScopes(merged.scope);atomicJSON(config.tokenFile,merged);});
 return google.gmail({version:'v1',auth});
}
