import test from 'node:test';
import assert from 'node:assert/strict';
import {connect} from 'node:net';
import {createHmac} from 'node:crypto';
import {createRelayServer} from './server.mjs';
const env={META_APP_SECRET:'synthetic-only',WHATSAPP_VERIFY_TOKEN:'synthetic-verify',OBS_SERVICE_TOKEN:'synthetic-service'};
function incomplete(port,header){
 return new Promise((resolve,reject)=>{
  const socket=connect(port,'127.0.0.1');let response='';
  socket.setTimeout(1000,()=>socket.destroy(Error('unauthenticated upload stalled')));
  socket.once('connect',()=>socket.write('POST /webhooks/whatsapp HTTP/1.1\r\nHost: localhost\r\nContent-Length: 100\r\n'+header+'\r\n'));
  socket.on('data',chunk=>{response+=chunk.toString('latin1')});
  socket.once('error',reject);socket.once('end',()=>resolve(response));
 });
}
test('missing or malformed signatures reject before body upload without weakening HMAC verification',{timeout:10000},async()=>{
 let calls=0;const raw=Buffer.from('{"object":"whatsapp_business_account","entry":[]}');
 const signature='sha256='+createHmac('sha256',env.META_APP_SECRET).update(raw).digest('hex');
 const server=createRelayServer(env,async(_url,options)=>{calls++;assert.deepEqual(Buffer.from(options.body),raw);assert.equal(options.headers['X-Hub-Signature-256'],signature);return Response.json({received:true})},()=>{});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const port=server.address().port;const origin='http://127.0.0.1:'+port;
 try{
  for(const header of ['', 'X-Hub-Signature-256: malformed\r\n','X-Hub-Signature-256: sha256=abcd\r\n']){
   const response=await incomplete(port,header);assert.match(response,/^HTTP\/1\.1 401 /);assert.match(response,/\r\nConnection: close\r\n/i);
  }
  assert.equal(calls,0);
  const wrong=await fetch(origin+'/webhooks/whatsapp',{method:'POST',body:raw,headers:{'x-hub-signature-256':'sha256='+'0'.repeat(64)}});assert.equal(wrong.status,401);await wrong.text();assert.equal(calls,0);
  const valid=await fetch(origin+'/webhooks/whatsapp',{method:'POST',body:raw,headers:{'x-hub-signature-256':signature}});assert.equal(valid.status,200);assert.equal(await valid.text(),'EVENT_RECEIVED');assert.equal(calls,1);
  assert.equal((await fetch(origin+'/health')).status,200);
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
});
