import {simpleParser} from 'mailparser';
export async function parseMessage(source){
 const p=await simpleParser(source,{skipImageLinks:true,skipTextToHtml:true,skipHtmlToText:false});
 return {from:(p.from?.value?.[0]?.address||'').toLowerCase(),unambiguous:p.from?.value?.length===1&&p.headerLines.filter(h=>h.key==='from').length===1,subject:p.subject||'',body:(p.text||String(p.html||'').replace(/<[^>]*>/g,' ')).slice(0,12000),messageId:p.messageId||'',autoSubmitted:String(p.headers.get('auto-submitted')||''),precedence:String(p.headers.get('precedence')||'')};
}
export function classify(email){
 const subject=email.subject||'',text=`${subject}\n${email.body||''}`;
 const protect=reason=>({match:false,protected:true,reason});
 if(email.autoSubmitted&&!/^no$/i.test(email.autoSubmitted))return protect('automated');
 if(/^(bulk|list|junk)$/i.test(email.precedence))return protect('bulk-uncertain');
 if(/\b(order (?:confirmation|number|#)|invoice|receipt|shipping|shipment|tracking|refund|return request|support ticket|customer support|password reset|verification code|your account|statement|payment due|purchase order|meeting invite|calendar invitation|unsubscribe request)\b/i.test(subject))return protect('operational-subject');
 if(/\b(i (?:bought|ordered|received)|my (?:order|shipment)|where is my|need (?:a refund|help with)|help with my order|issue with my order)\b/i.test(text))return protect('customer-language');
 const offer=/\b(?:agency|we (?:help|can help|work with|handle|offer|set up|make|build)|i (?:help|offer|work with)|our (?:team|service|firm|platform)|done.for.you|(?:pr|marketing|advertising|seo|bookkeeping|accounting|ecommerce|fulfillment|retention|financing) (?:agency|service|team|firm|platform|solution)|flat monthly fee|no retainer|nothing upfront|(?:we|i) (?:could|can) (?:help|send|put together))\b/i.test(text);
 const ask=/\b(?:book (?:a |your )?(?:call|meeting)|schedule (?:a |your )?(?:call|meeting)|quick call|free audit|complimentary audit|let me know if|would you be (?:interested|open)|are you interested|open to (?:a |an )?(?:call|chat|conversation|intro|second pair)|want me to (?:check|review|audit|send|make|put together)|should i (?:check|review|audit|send)|worth (?:exploring|a conversation)|can i (?:walk|send)|quick (?:quote|intro))\b/i.test(text);
 const optout=/\b(?:reply|respond|send back)\s+(?:with\s+)?(?:a\s+)?["'“”]?(?:no(?: thanks)?|not interested|remove|go away|stop(?: future emails)?|unsubscribe)\b|\b(?:won['’]?t|will not|shall not)\s+(?:follow up|reach out|email|contact|chase)\b|\bno further messages\b/i.test(text);
 const creative=/\b(?:i|we|my designer|our designer|my team|our team)\s+(?:(?:have|just|already)\s+)*(?:made|created|designed|redesigned|built|recorded|put together)\b[^.!?\n]{0,180}\b(?:video|loom|page|pdp|mockup|mock-up|redesign)\b[^.!?\n]{0,120}\b(?:for you|for your|your (?:product|shop|store|site|website|brand)|of your)\b/i.test(text);
 const fixes=/\b(?:free|no.cost)\s+(?:written\s+)?(?:list|audit|review|analysis)\b/i.test(text)&&/\b(?:fixes|email flows?|signup forms?|conversion|website|store|site)\b/i.test(text)&&ask;
 const incentive=/(?:\$\s*\d[\d,.]*|gift card|tickets)\b/i.test(text)&&/\b(?:minutes?|call|demo)\b/i.test(text)&&/\b(?:our (?:product|platform|software)|building|funded)\b/i.test(text)&&/\b(?:advice|feedback|availability|after the call|your time)\b/i.test(text);
 const match=(offer&&ask)||optout||creative||fixes||incentive;
 return {match,protected:false,reason:match?'cold-commercial-signals':'insufficient-signals'};
}
export function band(n){if(typeof n!=='number'||!Number.isFinite(n)||n<0||n>1)throw Error('Invalid solicitation probability');return n>=.85?'route':n>=.70?'review':'keep';}
function isEarlier(a,b){
 for(const m of [a,b])if(typeof m?.internalDate!=='string'||!/^\d+$/.test(m.internalDate)||!Number.isSafeInteger(Number(m.internalDate)))throw Error('Missing or invalid relationship internalDate; retry required');
 return Number(a.internalDate)<Number(b.internalDate);
}
async function exactRecipients(m){
 const headers=(m.payload?.headers||[]).filter(h=>['to','cc','bcc'].includes(h.name.toLowerCase()));
 const p=await simpleParser(headers.map(h=>`${h.name}: ${h.value}`).join('\r\n')+'\r\n\r\n');
 return [p.to,p.cc,p.bcc].flatMap(h=>h?.value||[]).map(v=>v.address?.toLowerCase()).filter(Boolean);
}
async function* candidates(gmail,q){let pageToken;do{const {data}=await gmail.users.messages.list({userId:'me',q,maxResults:100,pageToken});for(const m of data.messages||[])yield m;pageToken=data.nextPageToken;}while(pageToken);}
export async function hasRelationship(gmail,email,message){
 // Searches are hints, never proof. Inspect actual Gmail labels, dates and parsed addresses.
 for await(const hit of candidates(gmail,`in:sent {to:${email.from} cc:${email.from} bcc:${email.from}}`)){
  if(hit.id===message.id)continue;
  const {data:m}=await gmail.users.messages.get({userId:'me',id:hit.id,format:'full',fields:'id,labelIds,internalDate,payload/headers'});
  if(m?.labelIds?.includes('SENT')&&isEarlier(m,message)&&(await exactRecipients(m)).includes(email.from))return true;
 }
 const labels=(await gmail.users.labels.list({userId:'me'})).data.labels||[];
 const solicitationIds=new Set(labels.filter(l=>l.name==='Solicitations').map(l=>l.id));
 for await(const hit of candidates(gmail,`from:${email.from} -in:spam -in:trash -label:Solicitations`)){
  if(hit.id===message.id)continue;
  const {data:m}=await gmail.users.messages.get({userId:'me',id:hit.id,format:'raw'});
  if(!m||!isEarlier(m,message)||!m.raw||m.labelIds?.some(l=>['SPAM','TRASH','DRAFT'].includes(l)||solicitationIds.has(l)))continue;
  const prior=await parseMessage(Buffer.from(m.raw,'base64url'));
  // Only clearly operational/customer inbound counts. Unclassified cold followups do not.
  if(prior.unambiguous&&prior.from===email.from&&classify(prior).protected&&['operational-subject','customer-language'].includes(classify(prior).reason))return true;
 }
 return false;
}
export async function processMessage(id,{gmail,loadWhitelist,score=async()=>null,apply=false}){
 const domains=loadWhitelist(); // Reload before every message; malformed/unavailable => throw, no mutation.
 let m;
 try{m=(await gmail.users.messages.get({userId:'me',id,format:'raw'})).data;}catch(e){if(Number(e.code||e.status)===404)return {id,action:'keep',reason:'gone'};throw e;}
 if(!m.labelIds?.includes('INBOX'))return {id,action:'keep',reason:'not-inbox'};
 if(m.labelIds.includes('SENT'))return {id,action:'keep',reason:'sent-message'};
 const email=await parseMessage(Buffer.from(m.raw,'base64url'));
 if(!email.unambiguous||!email.messageId||!/^[-a-z0-9.!#$%&'*+/=?^_`{|}~]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email.from))return {id,action:'keep',reason:'ambiguous-identity'};
 if(domains.includes(email.from.split('@')[1]))return {id,action:'keep',reason:'whitelisted'};
 const rule=classify(email);
 if(rule.protected)return {id,action:'keep',reason:rule.reason};
 if(await hasRelationship(gmail,email,m))return {id,action:'keep',reason:'verified-prior-correspondence'};
 const probability=rule.match?1:await score(email);
 const action=probability===null?'keep':band(probability);
 const result={id,action,reason:rule.match?rule.reason:probability===null?'model-disabled':'model-score',...(probability!==null?{probability}:{})};
 if(action!=='route')return result;
 if(!apply)return {...result,action:'would-route'};
 // Recheck Inbox after potentially slow classification. Never touch read state.
 const latest=(await gmail.users.messages.get({userId:'me',id,format:'minimal'})).data;
 if(!latest.labelIds?.includes('INBOX'))return {...result,action:'keep',reason:'no-longer-inbox'};
 // Re-read exemptions immediately before a write too.
 if(loadWhitelist().includes(email.from.split('@')[1]))return {...result,action:'keep',reason:'whitelisted'};
 let label=(await gmail.users.labels.list({userId:'me'})).data.labels?.find(l=>l.name==='Solicitations');
 if(!label)label=(await gmail.users.labels.create({userId:'me',requestBody:{name:'Solicitations',labelListVisibility:'labelShow',messageListVisibility:'show'}})).data;
 await gmail.users.messages.modify({userId:'me',id,requestBody:{addLabelIds:[label.id],removeLabelIds:['INBOX']}});
 const after=(await gmail.users.messages.get({userId:'me',id,format:'minimal'})).data;
 if(after.labelIds?.includes('INBOX')||!after.labelIds?.includes(label.id))throw Error('Label mutation readback failed');
 return {...result,action:'routed'};
}
