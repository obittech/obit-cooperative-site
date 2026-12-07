import test from 'node:test';
import assert from 'node:assert/strict';
import {connect} from 'node:net';
import {createHmac} from 'node:crypto';
import {createRelayServer} from './server.mjs';
const env={META_APP_SECRET:'synthetic-only',WHATSAPP_VERIFY_TOKEN:'synthetic-verify',OBS_SERVICE_TOKEN:'synthetic-service'};
function incomplete(port,request){return new Promise((resolve,reject)=>{
 const socket=connect(port,'127.0.0.1');let response='';
 socket.setTimeout(1000,()=>socket.destroy(Error('unnecessary request body stalled')));
 socket.once('connect',()=>socket.write(request));socket.on('data',chunk=>{response+=chunk.toString('latin1')});
 socket.once('error',reject);socket.once('end',()=>resolve(response));
})}
async function withServer(config,fn){let calls=0;const events=[];
 const server=createRelayServer(config,async()=>{calls++;return Response.json({received:true})},event=>events.push(event));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{await fn(server.address().port,()=>calls,events)}finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
}
test('bodyless GET routes reject declared and chunked bodies without waiting; valid signed delivery still works',{timeout:10000},async()=>{
 await withServer(env,async(port,calls)=>{
  for(const path of ['/health','/ready','/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=synthetic-verify&hub.challenge=123']){
   for(const header of ['Content-Length: 100','Transfer-Encoding: chunked']){
    const r=await incomplete(port,'GET '+path+' HTTP/1.1\r\nHost: localhost\r\n'+header+'\r\n\r\n');
    assert.match(r,/^HTTP\/1\.1 400 /);assert.match(r,/\r\nConnection: close\r\n/i);
   }
  }
  assert.equal(calls(),0);const origin='http://127.0.0.1:'+port;
  for(const path of ['/health','/ready'])assert.equal((await fetch(origin+path)).status,200);
  assert.equal(await(await fetch(origin+'/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=synthetic-verify&hub.challenge=123')).text(),'123');
  const raw=JSON.stringify({object:'whatsapp_business_account',entry:[]});
  const signature='sha256='+createHmac('sha256',env.META_APP_SECRET).update(raw).digest('hex');
  const response=await fetch(origin+'/webhooks/whatsapp',{method:'POST',body:raw,headers:{'x-hub-signature-256':signature}});
  assert.equal(response.status,200);assert.equal(await response.text(),'EVENT_RECEIVED');assert.equal(calls(),1);
 })
});
test('unconfigured webhook rejects uploads without waiting and preserves readiness diagnostics',{timeout:10000},async()=>{
 await withServer({},async(port,calls,events)=>{
  const r=await incomplete(port,'POST /webhooks/whatsapp HTTP/1.1\r\nHost: localhost\r\nContent-Length: 100\r\n\r\n');
  assert.match(r,/^HTTP\/1\.1 503 /);assert.match(r,/\r\nConnection: close\r\n/i);assert.match(r,/Setup required/);
  assert.equal(calls(),0);assert.ok(events.includes('not_ready'));
  const origin='http://127.0.0.1:'+port;
  assert.equal((await fetch(origin+'/health')).status,200);assert.equal((await fetch(origin+'/ready')).status,503);
 })
});
