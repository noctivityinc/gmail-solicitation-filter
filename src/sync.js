export async function initialize(gmail,state,save,now=Date.now){
 if(state){validateState(state);return state;}
 // Record time before profile so a simultaneous delivery is never treated as historic.
 const startedAt=now();const {data}=await gmail.users.getProfile({userId:'me'});
 const baseline={historyId:data.historyId,emailAddress:data.emailAddress,startedAt,processedIds:[],lastReconcileAt:startedAt};validateState(baseline);await save(baseline);return baseline;
}
export function validateState(state){if(!state||!/^\d+$/.test(state.historyId)||!Number.isFinite(state.startedAt)||state.startedAt<0||!Array.isArray(state.processedIds)||state.processedIds.some(id=>typeof id!=='string'))throw Error('Invalid checkpoint state; restore it rather than silently resetting');}
function historyIds(records){const ids=new Set();for(const record of records){for(const x of record.messagesAdded||[])if(x.message?.id)ids.add(x.message.id);for(const x of record.labelsAdded||[])if(x.message?.id&&x.labelIds?.includes('INBOX'))ids.add(x.message.id);}return ids;}
export async function sync(gmail,state,processMessage,save,{now=Date.now,reconcileMs=60000}={}){
 validateState(state);const ids=new Set();let high=state.historyId,nextPageToken,recovery=false;
 try{do{const {data}=await gmail.users.history.list({userId:'me',startHistoryId:state.historyId,pageToken:nextPageToken,maxResults:500});for(const id of historyIds(data.history||[]))ids.add(id);high=data.historyId||high;nextPageToken=data.nextPageToken;}while(nextPageToken);}
 catch(e){if(Number(e.code||e.status)!==404)throw e;recovery=true;high=(await gmail.users.getProfile({userId:'me'})).data.historyId;}
 const reconcile=recovery||now()-(state.lastReconcileAt||0)>=reconcileMs;
 if(reconcile){let pageToken;do{const {data}=await gmail.users.messages.list({userId:'me',q:`in:inbox after:${Math.floor(state.startedAt/1000)}`,maxResults:500,pageToken});for(const m of data.messages||[])ids.add(m.id);pageToken=data.nextPageToken;}while(pageToken);}
 const done=new Set(state.processedIds);
 for(const id of ids){if(done.has(id))continue;await processMessage(id);done.add(id);
 // Durable per-message successes, but retain old history cursor until entire batch succeeds.
 const partial={...state,processedIds:[...done].slice(-10000)};await save(partial);Object.assign(state,partial);
 }
 const updated={...state,historyId:high,processedIds:[...done].slice(-10000),...(reconcile?{lastReconcileAt:now()}:{})};validateState(updated);await save(updated);Object.assign(state,updated);return {candidates:ids.size,historyId:high};
}
export async function renewWatch(gmail,config,previous,save,now=Date.now){
 if(previous&&Number(previous.renewedAt)>now()-86400000&&Number(previous.expiration)>now()+3600000)return previous;
 if(!config.pubsub?.topic)throw Error('Pub/Sub topic required');
 const {data}=await gmail.users.watch({userId:'me',requestBody:{topicName:config.pubsub.topic,labelIds:['INBOX'],labelFilterBehavior:'include'}});
 const watch={...data,renewedAt:now()};await save(watch);return watch;
}
export function notificationHandler(mailbox,runSync){return async message=>{try{const event=JSON.parse(message.data.toString());if(typeof event.emailAddress!=='string'||event.emailAddress.toLowerCase()!==mailbox.toLowerCase())throw Error('Unexpected mailbox');await runSync();message.ack();}catch{message.nack();}};}
