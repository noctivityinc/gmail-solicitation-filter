import http from 'node:http';
import {randomBytes} from 'node:crypto';

const secret = () => randomBytes(32).toString('base64url');
const PROBE_RESULT='x-filter-probe-result';
const PROBE_PROOF='x-filter-probe-proof';
const headers = {
 'Content-Type':'text/plain; charset=utf-8', 'Cache-Control':'no-store',
 'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
 'Referrer-Policy':'no-referrer', 'X-Content-Type-Options':'nosniff',
};

// Only the existing trusted local HTTPS proxy may reach this loopback listener.
// Public origin and path are config, never request/Forwarded-header derived.
export async function webCallbackServer(state, {redirectUri,listenPort,authorizationUrl,timeoutMs=180000,deferStart=false}) {
 const publicUrl = new URL(redirectUri);
 const prefix = publicUrl.pathname.slice(0,-'callback'.length);
 function session(state,location) {
  const startKey=secret(), browserKey=secret(), cookieName='__Secure-gmail_auth_'+secret().slice(0,16);
  return {state,location,startKey,browserKey,cookieName,phase:'waiting',
   cookie:`${cookieName}=${browserKey}; Path=${prefix}; Secure; HttpOnly; SameSite=Lax`,
   clearCookie:`${cookieName}=; Path=${prefix}; Secure; HttpOnly; SameSite=Lax; Max-Age=0`};
 }
 const real=session(state,authorizationUrl);
 let deadline,probe,probeAttempted=false,probeVerified=false,closed=false,timer,displayTimer,resolveCode,rejectCode,resolvePage,resolveViewed;
 const code = new Promise((yes,no)=>{resolveCode=yes;rejectCode=no;});code.catch(()=>{});
 const page = new Promise(yes=>{resolvePage=yes;});
 const viewed = new Promise(yes=>{resolveViewed=yes;});
 const active = () => !closed && Date.now()<deadline;
 function send(res,status,text,extra={}) {res.writeHead(status,{...headers,...extra});res.end(text);}
 const redirect = (res,route,extra={}) => send(res,303,'Continue in your browser.',{Location:prefix+route,...extra});
 function hasCookie(req,{cookieName,browserKey}) {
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
  // Before the real deadline starts, only the in-memory synthetic session can
  // progress. Both sessions use the same Host, path, query and cookie checks.
  const current=probe??real;
  const usable=probe?!closed&&Date.now()<probe.deadline:active();
  if(url.pathname===prefix+'start') {
   if(!usable||current.phase!=='waiting'||url.searchParams.getAll('key').length!==1||
      [...url.searchParams.keys()].some(k=>k!=='key')||url.searchParams.get('key')!==current.startKey) {
    redirect(res,'error');return;
   }
   current.phase='started';
   send(res,303,probe?'Continue in your browser.':'Continue to Google.',{Location:current.location,'Set-Cookie':current.cookie});return;
  }
  if(url.pathname===publicUrl.pathname) {
   const params=url.searchParams;
   const valid=usable&&current.phase==='started'&&hasCookie(req,current)&&params.getAll('state').length===1&&params.get('state')===current.state;
   const singleCode=params.getAll('code').length===1&&Boolean(params.get('code'))&&!params.has('error');
   const denied=params.getAll('error').length===1&&!params.has('code');
   if(!valid||(!singleCode&&!denied)||(probe&&(!singleCode||params.get('code')!==probe.code))) {redirect(res,'error');return;}
   // Claim synchronously, before resolving promises or invoking an exchange.
   current.phase='exchanging';
   redirect(res,'result',{'Set-Cookie':current.clearCookie});
   if(probe)return;
   if(denied) rejectCode(Error('Authorization denied'));
   else resolveCode(params.get('code'));
   return;
  }
  if(url.pathname===prefix+'result'&&!url.search) {
   if(probe) {
    if(!usable||probe.phase!=='exchanging'||req.url!==prefix+'result'||req.headers[PROBE_RESULT]!==probe.resultKey||req.headers.cookie) {
     send(res,404,'Not found');return;
    }
    probe.phase='finished';
    send(res,200,'Synthetic ingress check complete.',{[PROBE_PROOF]:probe.proof});return;
   }
   if(deadline===undefined||req.headers[PROBE_RESULT]!==undefined) {send(res,404,'Not found');return;}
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
 function start() {
  if(closed||deadline!==undefined||(probeAttempted&&!probeVerified)) throw Error('Authorization listener cannot start.');
  deadline=Date.now()+timeoutMs;
  timer=setTimeout(()=>{rejectCode(Error('Authorization timed out'));close();},timeoutMs);
 }
 async function verifyIngress(request,{timeoutMs=5000}={}) {
  if(closed||deadline!==undefined||probeAttempted) throw Error('OAuth ingress preflight unavailable.');
  probeAttempted=true;
  const fakeState=secret(), fakeCode=secret();
  const callback=new URL(publicUrl);
  callback.searchParams.set('state',fakeState);
  callback.searchParams.set('code',fakeCode);
  const synthetic=probe={...session(fakeState,callback.href),code:fakeCode,resultKey:secret(),proof:secret(),deadline:Date.now()+timeoutMs};
  const controller=new AbortController();
  const check=()=>Error('OAuth ingress preflight failed.');
  let limit;
  function query(route,headers={}) {
   if(controller.signal.aborted||closed||Date.now()>=synthetic.deadline) throw check();
   return request(new URL(route,publicUrl),{headers:{...headers,'Cache-Control':'no-store'},signal:controller.signal,listenPort:server.address().port});
  }
  function redirectMatches(reply,location,cookie) {
   return reply?.status===303&&reply.headers?.location===location&&
    reply.headers['set-cookie']?.length===1&&reply.headers['set-cookie'][0]===cookie;
  }
  try {
   const expired=new Promise((_,reject)=>{limit=setTimeout(()=>reject(check()),timeoutMs);});
   await Promise.race([expired,(async()=>{
    const started=await query(`${prefix}start?key=${synthetic.startKey}`);
    if(!redirectMatches(started,callback.href,synthetic.cookie)) throw check();
    const received=await query(started.headers.location,{Cookie:started.headers['set-cookie'][0].split(';',1)[0]});
    if(!redirectMatches(received,prefix+'result',synthetic.clearCookie)) throw check();
    // The out-of-band capability keeps the URL clean and prevents an unrelated
    // browser from spending the one result check. No Cookie follows deletion.
    const clean=await query(received.headers.location,{[PROBE_RESULT]:synthetic.resultKey});
    if(synthetic.phase!=='finished'||clean?.status!==200||clean.headers?.[PROBE_PROOF]!==synthetic.proof||
       clean.headers.location!==undefined||clean.headers['set-cookie']!==undefined) throw check();
   })()]);
   probeVerified=true;
  } catch {throw check();}
  finally {clearTimeout(limit);controller.abort();probe=undefined;}
 }
 if(!deferStart)start();
 return {
  code,active,close,
  ...(deferStart?{start,verifyIngress}:{}),
  startUrl:`${publicUrl.origin}${prefix}start?key=${real.startKey}`,
  async complete(ok) {
   real.phase='finished';clearTimeout(timer);resolvePage(ok);
   // Allow the clean result navigation to finish, but never leave a listener running.
   displayTimer=setTimeout(resolveViewed,5000);
   await viewed;clearTimeout(displayTimer);
  },
 };
}
