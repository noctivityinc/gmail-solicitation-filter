import http from 'node:http';
import {randomBytes} from 'node:crypto';
import {google} from 'googleapis';
import {readJSON,privateFile,atomicJSON} from './storage.js';
export const SCOPE='https://www.googleapis.com/auth/gmail.modify';
export function validateScopes(scope){const scopes=typeof scope==='string'?scope.trim().split(/\s+/):[];if(scopes.length!==1||scopes[0]!==SCOPE)throw Error('OAuth grant must contain gmail.modify only; reauthorize with a dedicated desktop client');}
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
function credentials(config){privateFile(config.oauthClientFile);const c=readJSON(config.oauthClientFile)?.installed;if(!c?.client_id||!c.client_secret||c.auth_uri!=='https://accounts.google.com/o/oauth2/auth'||c.token_uri!=='https://oauth2.googleapis.com/token')throw Error('Use an unmodified Google desktop OAuth client JSON');return c;}
export async function authorize(config,print=console.log){
 const c=credentials(config),state=randomBytes(32).toString('hex');const callback=await callbackServer(state);
 try{
 const auth=new google.auth.OAuth2(c.client_id,c.client_secret,callback.redirectUri);
 const {codeVerifier,codeChallenge}=await auth.generateCodeVerifierAsync();
 print(auth.generateAuthUrl({access_type:'offline',prompt:'consent',scope:[SCOPE],include_granted_scopes:false,state,code_challenge:codeChallenge,code_challenge_method:'S256'}));
 const code=await callback.code;
 const {tokens}=await auth.getToken({code,codeVerifier,redirect_uri:callback.redirectUri});validateScopes(tokens.scope);
 if(!tokens.refresh_token)throw Error('No refresh token returned; revoke the previous app grant then authorize again');
 atomicJSON(config.tokenFile,tokens);privateFile(config.tokenFile);return {authorized:true};
 }finally{callback.close();}
}
export function gmailClient(config){
 const c=credentials(config);privateFile(config.tokenFile);const tokens=readJSON(config.tokenFile);validateScopes(tokens?.scope);
 const auth=new google.auth.OAuth2(c.client_id,c.client_secret);auth.setCredentials(tokens);
 // The library refreshes automatically. Persist refreshed credentials without logging them.
 auth.on('tokens',fresh=>{const merged={...readJSON(config.tokenFile),...fresh};validateScopes(merged.scope);atomicJSON(config.tokenFile,merged);});
 return google.gmail({version:'v1',auth});
}
