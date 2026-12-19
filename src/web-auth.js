import http from 'node:http';
import {randomBytes} from 'node:crypto';

const secret = () => randomBytes(32).toString('base64url');
const headers = {
 'Content-Type':'text/plain; charset=utf-8', 'Cache-Control':'no-store',
 'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
 'Referrer-Policy':'no-referrer', 'X-Content-Type-Options':'nosniff',
};

// Only the existing trusted local HTTPS proxy may reach this loopback listener.
// Public origin and path are config, never request/Forwarded-header derived.
export async function webCallbackServer(state, {redirectUri,listenPort,authorizationUrl,timeoutMs=180000}) {
 const publicUrl = new URL(redirectUri);
 const prefix = publicUrl.pathname.slice(0,-'callback'.length);
 const startKey = secret(), browserKey = secret(), cookieName = '__Secure-gmail_auth_'+secret().slice(0,16);
 const cookie = `${cookieName}=${browserKey}; Path=${prefix}; Secure; HttpOnly; SameSite=Lax`;
 const clearCookie = `${cookieName}=; Path=${prefix}; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;
 const deadline = Date.now()+timeoutMs;
 let phase='waiting',closed=false,timer,displayTimer,resolveCode,rejectCode,resolvePage,resolveViewed;
 const code = new Promise((yes,no)=>{resolveCode=yes;rejectCode=no;});code.catch(()=>{});
 const page = new Promise(yes=>{resolvePage=yes;});
 const viewed = new Promise(yes=>{resolveViewed=yes;});
 const active = () => !closed && Date.now()<deadline;
 function send(res,status,text,extra={}) {res.writeHead(status,{...headers,...extra});res.end(text);}
 const redirect = (res,route,extra={}) => send(res,303,'Continue in your browser.',{Location:prefix+route,...extra});
 function hasCookie(req) {
  const values=(req.headers.cookie||'').split(';').map(x=>x.trim()).filter(x=>x.startsWith(cookieName+'='));
  return values.length===1 && values[0]===`${cookieName}=${browserKey}`;
 }
 const server=http.createServer((req,res)=>{
  // Do not parse bodies, log requests, echo errors, or accept absolute-form URLs.
  if(req.socket.remoteAddress!=='127.0.0.1'||req.headers.host!==publicUrl.host||
     req.rawHeaders.filter((x,i)=>i%2===0&&x.toLowerCase()==='host').length!==1||req.method!=='GET'||
     !req.url.startsWith('/')||req.url.startsWith('//')||req.headers['transfer-encoding']||
     (req.headers['content-length'] && req.headers['content-length']!=='0')) {
   send(res,404,'Not found');return;
  }
  let url;
  try {url=new URL(req.url,publicUrl.origin);} catch {send(res,400,'Invalid request');return;}
  // Reject normalization tricks, fragments and unexpected paths before any session work.
  if(req.url.split('?')[0]!==url.pathname||url.hash) {send(res,404,'Not found');return;}
  if(url.pathname===prefix+'start') {
   if(!active()||phase!=='waiting'||url.searchParams.getAll('key').length!==1||
      [...url.searchParams.keys()].some(k=>k!=='key')||url.searchParams.get('key')!==startKey) {
    redirect(res,'error');return;
   }
   phase='started';
   send(res,303,'Continue to Google.',{Location:authorizationUrl,'Set-Cookie':cookie});return;
  }
  if(url.pathname===publicUrl.pathname) {
   const params=url.searchParams;
   const valid=active()&&phase==='started'&&hasCookie(req)&&params.getAll('state').length===1&&params.get('state')===state;
   const singleCode=params.getAll('code').length===1&&Boolean(params.get('code'))&&!params.has('error');
   const denied=params.getAll('error').length===1&&!params.has('code');
   if(!valid||(!singleCode&&!denied)) {redirect(res,'error');return;}
   // Claim synchronously, before resolving promises or invoking an exchange.
   phase='exchanging';
   redirect(res,'result',{'Set-Cookie':clearCookie});
   if(denied) rejectCode(Error('Authorization denied'));
   else resolveCode(params.get('code'));
   return;
  }
  if(url.pathname===prefix+'result'&&!url.search) {
   page.then(ok=>{if(!res.destroyed){send(res,ok?200:400,ok?'Authorization complete. You may close this window.':'Authorization failed. Start again from the command.');resolveViewed();}});
   return;
  }
  if(url.pathname===prefix+'error'&&!url.search) {send(res,400,'Invalid or expired authorization request.');return;}
  send(res,404,'Not found');
 });
 server.headersTimeout=5000;server.requestTimeout=5000;server.maxHeadersCount=40;server.maxConnections=32;
 server.on('clientError',(_error,socket)=>socket.destroy());
 server.on('error',()=>{rejectCode(Error('Authorization listener failed'));close();});
 function close() {
  if(closed)return;closed=true;clearTimeout(timer);clearTimeout(displayTimer);
  resolvePage(false);resolveViewed();rejectCode(Error('Authorization closed'));
  server.close();server.closeAllConnections();
 }
 await new Promise((yes,no)=>{server.once('error',no);server.listen(listenPort,'127.0.0.1',yes);});
 timer=setTimeout(()=>{rejectCode(Error('Authorization timed out'));close();},timeoutMs);
 return {
  code,active,close,
  startUrl:`${publicUrl.origin}${prefix}start?key=${startKey}`,
  async complete(ok) {
   phase='finished';clearTimeout(timer);resolvePage(ok);
   // Allow the clean result navigation to finish, but never leave a listener running.
   displayTimer=setTimeout(resolveViewed,5000);
   await viewed;clearTimeout(displayTimer);
  },
 };
}
