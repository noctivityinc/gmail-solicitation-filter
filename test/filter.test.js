import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseMessage, classify, band, hasRelationship, processMessage} from '../src/filter.js';
const raw=(body='We offer marketing services. Book a call.', extra='')=>Buffer.from(`From: Sales <sales@example.com>\r\nTo: owner@example.com\r\nMessage-ID: <new@example.com>\r\nSubject: A proposal\r\n${extra}\r\n${body}`);
const message={id:'new',threadId:'thread',internalDate:'2000',labelIds:['INBOX','UNREAD','STARRED'],raw:raw().toString('base64url')};
function fake({sent=[],prior=[],current=message}={}){
 const calls=[];
 return {calls,users:{messages:{list:async a=>({data:{messages:a.q.includes('in:sent')?sent:prior}}),get:async({id,format,fields,metadataHeaders})=>{
  const source=id==='new'?current:[...sent,...prior].find(x=>x.id===id);
  let m=Object.fromEntries(Object.entries(source).filter(([key])=>['id','threadId','labelIds'].includes(key)||(['full','raw'].includes(format)&&key==='internalDate')||(format==='raw'&&key==='raw')||(['full','metadata'].includes(format)&&key==='payload')));
  if(format==='metadata'&&metadataHeaders&&m.payload)m.payload={headers:m.payload.headers.filter(h=>metadataHeaders.some(name=>name.toLowerCase()===h.name.toLowerCase()))};
  if(fields)m=Object.fromEntries(Object.entries(m).filter(([key])=>fields.split(',').some(field=>field.split('/')[0]===key)).map(([key,value])=>[key,key==='payload'&&fields.split(',').includes('payload/headers')?{headers:value.headers}:value]));
  return {data:m};
 },modify:async a=>{calls.push(a);current={...current,labelIds:['UNREAD','STARRED','sol']};return {data:current};}},labels:{list:async()=>({data:{labels:[{id:'sol',name:'Solicitations'}]}}),create:async()=>{throw Error('unexpected label creation');}}}};
}
test('parse unambiguous sender, protect operational/customer messages, detect pitch',async()=>{
 const email=await parseMessage(raw());assert.equal(email.from,'sales@example.com');assert.equal(email.unambiguous,true);assert.equal(classify(email).match,true);
 assert.equal((await parseMessage(raw('Hi','From: other@example.com\r\n'))).unambiguous,false);
 assert.equal(classify({...email,subject:'Invoice for your order'}).protected,true);
 assert.equal(classify({...email,body:'I ordered this and need help with my order'}).protected,true);
 assert.equal(classify({...email,autoSubmitted:'auto-generated'}).protected,true);
 assert.equal(classify({...email,body:'I made a video for your website.'}).match,true);
 assert.equal(classify({...email,body:'Reply STOP and I will not follow up.'}).match,true);
});
test('score boundaries',()=>{assert.equal(band(.85),'route');assert.equal(band(.8499),'review');assert.equal(band(.70),'review');assert.equal(band(.6999),'keep');for(const n of [NaN,1.1,-1,'0.9'])assert.throws(()=>band(n));});
test('forged replies and inbound solicitation followups do not prove relationships',async()=>{
 const email=await parseMessage(raw(undefined,'In-Reply-To: <forged@example.com>\r\n'));
 const cold={...message,id:'old',internalDate:'1000',raw:raw().toString('base64url')};
 assert.equal(await hasRelationship(fake({prior:[cold]}),email,message),false);
 const sent={...cold,id:'sent',labelIds:['SENT'],payload:{headers:[{name:'To',value:'other@example.com'}]}};
 assert.equal(await hasRelationship(fake({sent:[sent]}),email,message),false);
 sent.payload.headers[0].value='Sales <sales@example.com>';assert.equal(await hasRelationship(fake({sent:[sent]}),email,message),true);
 sent.internalDate='3000';assert.equal(await hasRelationship(fake({sent:[sent]}),email,message),false);
 const legit={...cold,raw:raw('Hi, I need help with my order.').toString('base64url')};
 assert.equal(await hasRelationship(fake({prior:[legit]}),email,message),true);
});
test('format-aware earlier SENT exact recipients preserve useful mail in apply mode',async()=>{
 for(const header of ['To','Cc','Bcc']){
  const sent={id:'sent',labelIds:['SENT'],internalDate:'1000',payload:{headers:[{name:header,value:'Sales <sales@example.com>'}]}};
  const gmail=fake({sent:[sent]});
  const result=await processMessage('new',{gmail,loadWhitelist:()=>[],apply:true,score:()=>{assert.fail('relationship must bypass model');}});
  assert.equal(result.action,'keep');assert.equal(result.reason,'verified-prior-correspondence');assert.deepEqual(gmail.calls,[]);
  assert.ok((await gmail.users.messages.get({id:'new',format:'minimal'})).data.labelIds.includes('INBOX'));
 }
});
test('missing or invalid relationship comparison dates require retry before routing',async()=>{
 for(const date of [undefined,null,'',' ','not-a-date','Infinity','NaN'])for(const target of ['sent','current']){
  const sent={id:'sent',labelIds:['SENT'],internalDate:'1000',payload:{headers:[{name:'To',value:'sales@example.com'}]}};
  const current={...message};if(target==='sent')sent.internalDate=date;else current.internalDate=date;
  const gmail=fake({sent:[sent],current});
  await assert.rejects(()=>processMessage('new',{gmail,loadWhitelist:()=>[],apply:true}),/internalDate.*retry/i);
  assert.deepEqual(gmail.calls,[]);
 }
});
test('dry run is inert; apply only removes INBOX and adds Solicitations preserving unread',async()=>{
 const gmail=fake();const options={gmail,loadWhitelist:()=>[],score:async()=>{throw Error('not needed');}};
 assert.equal((await processMessage('new',options)).action,'would-route');assert.equal(gmail.calls.length,0);
 assert.equal((await processMessage('new',{...options,apply:true})).action,'routed');
 assert.deepEqual(gmail.calls[0].requestBody,{addLabelIds:['sol'],removeLabelIds:['INBOX']});
});
test('whitelist exact-domain reload prevents model and mutations; ambiguity fails safe',async()=>{
 const gmail=fake();let domains=['example.com'];const opts={gmail,apply:true,loadWhitelist:()=>domains,score:()=>{throw Error('model called');}};
 assert.equal((await processMessage('new',opts)).reason,'whitelisted');domains=[];
 assert.equal((await processMessage('new',opts)).action,'routed');
 const sub={...message,raw:raw().toString().replace('sales@example.com','sales@sub.example.com')};sub.raw=Buffer.from(sub.raw).toString('base64url');
 assert.notEqual((await processMessage('new',{...opts,gmail:fake({current:sub}),loadWhitelist:()=>['example.com']})).reason,'whitelisted');
 await assert.rejects(()=>processMessage('new',{...opts,loadWhitelist:()=>{throw Error('malformed');}}),/malformed/);
 const ambiguous={...message,raw:raw(undefined,'From: second@example.com\r\n').toString('base64url')};
 assert.equal((await processMessage('new',{...opts,gmail:fake({current:ambiguous})})).reason,'ambiguous-identity');
});
test('model review stays Inbox, protected mail never sent to model, errors propagate',async()=>{
 const neutral={...message,raw:raw('Can we talk?').toString('base64url')};const gmail=fake({current:neutral});
 const opts={gmail,loadWhitelist:()=>[],apply:true};
 assert.equal((await processMessage('new',{...opts,score:async()=>.7})).action,'review');assert.equal(gmail.calls.length,0);
 await assert.rejects(()=>processMessage('new',{...opts,score:async()=>{throw Error('timeout');}}),/timeout/);
 const protectedMail={...message,raw:raw('Please help with my order.').toString('base64url')};
 assert.equal((await processMessage('new',{...opts,gmail:fake({current:protectedMail}),score:()=>{throw Error('must not call');}})).action,'keep');
});
