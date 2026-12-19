import {test} from 'node:test';
import assert from 'node:assert/strict';
import {scoreEmail} from '../src/model.js';
import {callbackServer,validateScopes,SCOPE} from '../src/auth.js';
const email={from:'sales@example.com',subject:'Hello',body:'hello'.repeat(4000)};
test('model disabled is strictly offline; consent/key gate precedes network',async()=>{
 let calls=0;const request=()=>{calls++;throw Error('network');};
 assert.equal(await scoreEmail(email,{provider:'none',consent:false},request),null);
 await assert.rejects(()=>scoreEmail(email,{provider:'jev',consent:false},request));
 await assert.rejects(()=>scoreEmail(email,{provider:'jev',consent:true,keyEnv:'MISSING_EXAMPLE_TEST_KEY'},request));assert.equal(calls,0);
});
test('Jev and OpenAI request/response contracts and bounded disclosure',async t=>{
 process.env.FILTER_EXAMPLE_TEST_KEY='synthetic-not-a-key';t.after(()=>delete process.env.FILTER_EXAMPLE_TEST_KEY);
 const model={provider:'jev',consent:true,keyEnv:'FILTER_EXAMPLE_TEST_KEY',model:'jev-latest'};
 assert.equal(await scoreEmail(email,model,async(url,opts)=>{assert.equal(url,'https://api.typesafe.ai/v1/systemone');const body=JSON.parse(opts.body);assert.equal(body.state.body.length,12000);assert.equal(body.model,'jev-latest');return {ok:true,json:async()=>({answers:{solicitation:{noul:.85}}})};}),.85);
 assert.equal(await scoreEmail(email,{...model,provider:'openai',model:'example-model'},async(url,opts)=>{assert.equal(url,'https://api.openai.com/v1/chat/completions');assert.equal(JSON.parse(opts.body).messages[1].role,'user');return {ok:true,json:async()=>({choices:[{message:{content:'{"probability":0.7}'}}]})};}),.7);
 await assert.rejects(()=>scoreEmail(email,model,async()=>({ok:true,json:async()=>({answers:{solicitation:{noul:1.1}}})})),/probability/);
 await assert.rejects(()=>scoreEmail(email,model,async()=>({ok:false,status:503})),/503/);
});
test('OAuth restricts to gmail.modify, rejects broad preexisting grants',()=>{validateScopes(SCOPE);assert.throws(()=>validateScopes(SCOPE+' https://www.googleapis.com/auth/gmail.send'));assert.throws(()=>validateScopes(''));});
test('real loopback listener rejects CSRF and non-callback paths, accepts correct state',async()=>{
 const callback=await callbackServer('example-state',{timeoutMs:3000});
 try{
 assert.equal((await fetch(callback.redirectUri+'?state=bad&code=example')).status,400);
 assert.equal((await fetch(callback.redirectUri.replace('/oauth2callback','/wrong')+'?state=example-state&code=example')).status,404);
 assert.equal((await fetch(callback.redirectUri+'?state=example-state&code=example')).status,200);
 assert.equal(await callback.code,'example');assert.match(callback.redirectUri,/^http:\/\/127\.0\.0\.1:\d+\/oauth2callback$/);
 }finally{callback.close();}
});
