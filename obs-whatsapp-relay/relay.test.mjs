import test from 'node:test';import assert from 'node:assert/strict';import {createHmac} from 'node:crypto';import {relay} from './server.mjs';
const secret='test-secret-only';function event(){return {object:'whatsapp_business_account',entry:[]}}function signed(value){const raw=JSON.stringify(value);return new Request('https://obs.test/api/whatsapp/receive',{method:'POST',headers:{'x-hub-signature-256':'sha256='+createHmac('sha256',secret).update(raw).digest('hex'),'content-type':'application/json'},body:raw})}
const relayEnv={META_APP_SECRET:secret,WHATSAPP_VERIFY_TOKEN:'test-verification',OBS_SERVICE_TOKEN:'test-service'};
test('relay verifies handshake and has no public data reads',async()=>{const u='https://relay.test/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=test-verification&hub.challenge=123';assert.equal(await(await relay(new Request(u),relayEnv)).text(),'123');assert.equal((await relay(new Request(u.replace('test-verification','wrong')),relayEnv)).status,403);assert.equal((await relay(new Request('https://relay.test/api/inbox'),relayEnv)).status,404);assert.equal((await relay(new Request(u),{})).status,503)});
test('relay rejects bad signatures and only forwards to fixed receiver without following redirects',async()=>{let called=0;const bad=signed(event());bad.headers.delete('x-hub-signature-256');assert.equal((await relay(new Request('https://relay.test/webhooks/whatsapp',bad),relayEnv,()=>{called++})).status,401);const incoming=signed(event());const response=await relay(new Request('https://relay.test/webhooks/whatsapp',incoming),relayEnv,async(url,options)=>{called++;assert.equal(url,'https://obit-business-system-owned.obittechnologies2021.chatgpt.site/api/whatsapp/receive');assert.equal(options.redirect,'manual');assert.equal(options.headers['OAI-Sites-Authorization'],'Bearer test-service');return new Response(JSON.stringify({received:true}),{headers:{'Content-Type':'application/json'}})});assert.equal(response.status,200);assert.equal(called,1)});
test('relay never acknowledges failed durable storage or leaks upstream errors',async()=>{const incoming=()=>new Request('https://relay.test/webhooks/whatsapp',signed(event()));assert.equal((await relay(incoming(),relayEnv,async()=>new Response('private error',{status:503}))).status,502);assert.equal(await(await relay(incoming(),relayEnv,async()=>{throw Error('private')})).text(),'Receiver unavailable')});

test('relay does not mistake a sign-in page for durable delivery',async()=>{const incoming=new Request('https://relay.test/webhooks/whatsapp',signed(event()));assert.equal((await relay(incoming,relayEnv,async()=>new Response('<html>Sign in</html>',{headers:{'Content-Type':'text/html'}}))).status,502)});


/* Opt-in deployment diagnostic. Empty batch: no phone numbers, contacts,
   message IDs, or customer content. Never print credentials or upstream bodies. */
test('opt-in signed empty batch reaches the deployed CRM receiver',
  {skip: process.env.OBS_VERIFY_RECEIVER_EMPTY_EVENT !== '1'},
  async (t) => {
    const env=process.env;
    assert.ok(['META_APP_SECRET','WHATSAPP_VERIFY_TOKEN','OBS_SERVICE_TOKEN'].every(key=>Boolean(env[key])),
      'Receiver diagnostic credentials not available in this build environment');
    const raw=JSON.stringify({object:'whatsapp_business_account',entry:[]});
    const signature='sha256='+createHmac('sha256',env.META_APP_SECRET).update(raw).digest('hex');
    let upstreamStatus=0;
    const req=new Request('https://relay.test/webhooks/whatsapp',{
      method:'POST',headers:{'x-hub-signature-256':signature,'content-type':'application/json'},body:raw
    });
    const response=await relay(req,env,async(url,options)=>{
      const upstream=await fetch(url,options);
      upstreamStatus=upstream.status;
      return upstream;
    });
    t.diagnostic('Receiver HTTP status: '+upstreamStatus+'; relay HTTP status: '+response.status);
    assert.equal(response.status,200,'Receiver did not acknowledge the signed empty batch');
    assert.equal(await response.text(),'EVENT_RECEIVED');
  });

// Readiness reports configuration presence only; never calls the receiver or exposes credentials.
test('relay distinguishes liveness from configuration readiness',async()=>{
 const u='https://relay.test/ready';
 const noNetwork=()=>{throw Error('readiness must not contact the receiver')};
 const healthy=await relay(new Request(u),relayEnv,noNetwork);
 assert.equal(healthy.status,200);assert.equal(await healthy.text(),'Ready');
 assert.equal(healthy.headers.get('cache-control'),'no-store');
 for(const key of Object.keys(relayEnv)){
  const missing={...relayEnv};delete missing[key];
  const response=await relay(new Request(u),missing,noNetwork);
  assert.equal(response.status,503);assert.equal(await response.text(),'Not ready');
 }
 assert.equal((await relay(new Request('https://relay.test/health'),{},noNetwork)).status,200);
 assert.equal((await relay(new Request(u,{method:'POST'}),relayEnv,noNetwork)).status,405);
});

test('relay accepts only the JSON media type for positive receiver receipts',async()=>{
 const incoming=()=>new Request('https://relay.test/webhooks/whatsapp',signed(event()));
 for(const type of ['application/jsonp','application/json-invalid','text/html']){
  assert.equal((await relay(incoming(),relayEnv,async()=>new Response('{"received":true}',{headers:{'Content-Type':type}}))).status,502);
 }
 for(const type of ['application/json','application/json; charset=utf-8','Application/JSON']){
  assert.equal(await(await relay(incoming(),relayEnv,async()=>new Response('{"received":true}',{headers:{'Content-Type':type}}))).text(),'EVENT_RECEIVED');
 }
 for(const body of ['{"received":false}','invalid']){
  assert.equal((await relay(incoming(),relayEnv,async()=>new Response(body,{headers:{'Content-Type':'application/json'}}))).status,502);
 }
});

test('relay rejects oversized or malformed UTF-8 receiver acknowledgements',async()=>{
 const incoming=()=>new Request('https://relay.test/webhooks/whatsapp',signed(event()));
 const headers={'Content-Type':'application/json'};
 let cancelled=false;
 const prefix=new TextEncoder().encode('{"received":true,"padding":"');
 const chunk=new Uint8Array(131072).fill(120);
 let index=0;
 const stream=new ReadableStream({pull(controller){
  if(index++===0)controller.enqueue(prefix);
  else if(index<=3)controller.enqueue(chunk);
  else {controller.enqueue(new TextEncoder().encode('"}'));controller.close()}
 },cancel(){cancelled=true}});
 assert.equal((await relay(incoming(),relayEnv,async()=>new Response(stream,{headers}))).status,502);
 assert.equal(cancelled,true);
 const invalid=new Uint8Array([...new TextEncoder().encode('{"received":true,"padding":"'),255,...new TextEncoder().encode('"}')]);
 assert.equal((await relay(incoming(),relayEnv,async()=>new Response(invalid,{headers}))).status,502);
 assert.equal((await relay(incoming(),relayEnv,async()=>new Response('{"received":true}',{headers}))).status,200);
});

test('rejected receiver responses release unread upstream bodies',async()=>{
 const incoming=()=>new Request('https://relay.test/webhooks/whatsapp',signed(event()));
 for(const [status,type] of [[503,'application/json'],[200,'text/html'],[302,'application/json']]){
  let cancelled=false;
  const stream=new ReadableStream({pull(c){c.enqueue(new Uint8Array(1024))},cancel(){cancelled=true;return new Promise(()=>{})}});
  const response=await relay(incoming(),relayEnv,async()=>new Response(stream,{status,headers:{'Content-Type':type}}));
  assert.equal(response.status,502);
  assert.equal(await response.text(),'Receiver unavailable');
  assert.equal(cancelled,true);
 }
});
test('receiver cancellation failures do not leak or reject the webhook request',async()=>{
 const incoming=new Request('https://relay.test/webhooks/whatsapp',signed(event()));
 const stream=new ReadableStream({cancel(){throw Error('private error')}});
 assert.equal((await relay(incoming,relayEnv,async()=>new Response(stream,{status:503}))).status,502);
 await new Promise(resolve=>setImmediate(resolve));
});

import {waReadBody} from './signature.mjs';
test('oversized body rejection does not wait for stalled cancellation',async()=>{
 let cancelled=false;
 const body=new ReadableStream({start(c){c.enqueue(new Uint8Array(262145))},cancel(){cancelled=true;return new Promise(()=>{})}});
 let timer;
 try{await assert.rejects(Promise.race([waReadBody({body}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('cancellation stalled')),200)})]),/too-large/);assert.equal(cancelled,true)}finally{clearTimeout(timer)}
});
test('rejected cancellation is handled without unhandled rejection',async()=>{
 const body=new ReadableStream({start(c){c.enqueue(new Uint8Array(5))},cancel(){throw Error('private error')}});
 await assert.rejects(waReadBody({body},4),/too-large/);
 await new Promise(resolve=>setImmediate(resolve));
});
test('normal and exact-limit bodies preserved',async()=>{
 assert.deepEqual(await waReadBody(new Response(new Uint8Array([1,2,3])),3),new Uint8Array([1,2,3]));
 assert.equal((await waReadBody(new Response(null))).length,0);
});

import './native-http.test.mjs';
import './declared-length.test.mjs';

import './diagnostics.test.mjs';

import './retry.test.mjs';

import './routing.test.mjs';

/* Opt-in, public ingress verification. Fixed existing relay origin, empty
   batch only. No contact IDs, phone numbers or customer messages. */
test('opt-in signed empty batch traverses the public relay and CRM receiver',
 {skip:process.env.OBS_VERIFY_RECEIVER_EMPTY_EVENT!=='1',timeout:60000},
 async(t)=>{
  const secret=process.env.META_APP_SECRET;
  assert.ok(secret,'Diagnostic signing configuration unavailable');
  const url='https://obit-obs-whatsapp-relay.onrender.com/webhooks/whatsapp';
  const raw=JSON.stringify({object:'whatsapp_business_account',entry:[]});
  const post=signature=>fetch(url,{method:'POST',redirect:'manual',
   headers:{'content-type':'application/json','x-hub-signature-256':signature},
   body:raw,signal:AbortSignal.timeout(25000)});
  const invalid=await post('sha256='+'0'.repeat(64));
  assert.equal(invalid.status,401,'Public ingress did not reject invalid signature');
  assert.equal(await invalid.text(),'Forbidden');
  const signature='sha256='+createHmac('sha256',secret).update(raw).digest('hex');
  const valid=await post(signature);
  t.diagnostic('Public ingress invalid signature HTTP '+invalid.status+'; signed empty event HTTP '+valid.status);
  assert.equal(valid.status,200,'Public relay did not acknowledge signed empty event');
  assert.equal(await valid.text(),'EVENT_RECEIVED');
 });

import './early-auth.test.mjs';

import './bodyless.test.mjs';

import {connect as timeoutConnect} from 'node:net';
import {createRelayServer as timeoutRelayServer} from './server.mjs';
test('incomplete signed uploads expire promptly without blocking valid delivery', {timeout:10000}, async()=>{
 let calls=0;
 const server=timeoutRelayServer(relayEnv,async()=>{calls++;return Response.json({received:true})},()=>{});
 // Shorten the deadline only for this isolated test, retaining the production check cadence.
 server.requestTimeout=100;server.headersTimeout=100;
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{
  const port=server.address().port;
  const raw=JSON.stringify(event());
  const signature='sha256='+createHmac('sha256',secret).update(raw).digest('hex');
  const expired=await new Promise((resolve,reject)=>{
   const socket=timeoutConnect(port,'127.0.0.1');let response='';
   socket.setTimeout(3000,()=>socket.destroy(Error('upload deadline was not enforced promptly')));
   socket.on('connect',()=>socket.write('POST /webhooks/whatsapp HTTP/1.1\r\nHost: localhost\r\nContent-Length: '+Buffer.byteLength(raw)+'\r\nX-Hub-Signature-256: '+signature+'\r\n\r\n'+raw.slice(0,1)));
   socket.on('data',chunk=>response+=chunk.toString());socket.once('error',reject);socket.once('end',()=>resolve(response));
  });
  assert.match(expired,/^HTTP\/1\.1 408 /);assert.equal(calls,0);
  server.requestTimeout=20000;server.headersTimeout=10000;
  const origin='http://127.0.0.1:'+port;
  assert.equal((await fetch(origin+'/health')).status,200);
  const result=await fetch(origin+'/webhooks/whatsapp',{method:'POST',body:raw,headers:{'x-hub-signature-256':signature}});
  assert.equal(result.status,200);assert.equal(await result.text(),'EVENT_RECEIVED');assert.equal(calls,1);
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
});

import './expect-continue.test.mjs';

import './nonempty-retry.test.mjs';
