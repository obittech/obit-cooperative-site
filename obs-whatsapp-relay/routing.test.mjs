import test from 'node:test';
import assert from 'node:assert/strict';
import {connect} from 'node:net';
import {createHmac} from 'node:crypto';
import {createRelayServer} from './server.mjs';
const env={META_APP_SECRET:'synthetic-route-secret',WHATSAPP_VERIFY_TOKEN:'synthetic-verify',OBS_SERVICE_TOKEN:'synthetic-service'};
function rawExchange(port,request){
 return new Promise((resolve,reject)=>{
  const socket=connect(port,'127.0.0.1');let received='';
  socket.setTimeout(1500,()=>socket.destroy(Error('response stalled before body completion')));
  socket.once('connect',()=>socket.write(request));
  socket.on('data',chunk=>{received+=chunk.toString('latin1')});
  socket.once('error',reject);socket.once('end',()=>resolve(received));
 });
}
test('unsupported routes and methods reject before reading an unfinished body; signed delivery remains functional', {timeout:12000},async()=>{
 const events=[];let calls=0;
 const raw=Buffer.from('{"object":"whatsapp_business_account","entry":[]}');
 const signature='sha256='+createHmac('sha256',env.META_APP_SECRET).update(raw).digest('hex');
 const server=createRelayServer(env,async(_url,options)=>{calls++;assert.deepEqual(Buffer.from(options.body),raw);assert.equal(options.headers['X-Hub-Signature-256'],signature);return Response.json({received:true})},event=>events.push(event));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const port=server.address().port;const origin='http://127.0.0.1:'+port;
 try{
  for(const [method,path,status] of [['TRACE','/webhooks/whatsapp',405],['PUT','/webhooks/whatsapp',405],['POST','/health',405],['POST','/ready',405],['POST','/not-a-route',404]]){
   const result=await rawExchange(port,`${method} ${path} HTTP/1.1\r\nHost: localhost\r\nContent-Length: 32\r\n\r\n`);
   assert.match(result,new RegExp(`^HTTP/1\\.1 ${status} `));assert.match(result,/\r\nConnection: close\r\n/i);
  }
  assert.equal(calls,0);assert.deepEqual(events,['startup']);
  assert.equal((await fetch(origin+'/health')).status,200);assert.equal((await fetch(origin+'/ready')).status,200);
  const handshake=await fetch(origin+'/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=synthetic-verify&hub.challenge=123');assert.equal(await handshake.text(),'123');
  const rejected=await fetch(origin+'/webhooks/whatsapp',{method:'POST',body:raw});assert.equal(rejected.status,401);await rejected.text();assert.equal(calls,0);
  const accepted=await fetch(origin+'/webhooks/whatsapp',{method:'POST',body:raw,headers:{'x-hub-signature-256':signature}});assert.equal(accepted.status,200);assert.equal(await accepted.text(),'EVENT_RECEIVED');assert.equal(calls,1);
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
});
