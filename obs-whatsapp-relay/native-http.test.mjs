import test from 'node:test';
import assert from 'node:assert/strict';
import {connect} from 'node:net';
import {once} from 'node:events';
import {createHmac} from 'node:crypto';
import {createRelayServer} from './server.mjs';
const limit=262144;
const env={META_APP_SECRET:'synthetic-only',WHATSAPP_VERIFY_TOKEN:'synthetic-verify',OBS_SERVICE_TOKEN:'synthetic-service'};
function rawExchange(port,parts){
 return new Promise((resolve,reject)=>{
  const socket=connect(port,'127.0.0.1');let body='';
  socket.setTimeout(3000,()=>socket.destroy(Error('HTTP response timeout')));
  socket.once('connect',()=>{for(const part of parts)socket.write(part)});
  socket.on('data',chunk=>{body+=chunk.toString('latin1')});
  socket.once('error',reject);socket.once('end',()=>resolve(body));
 });
}
test('native HTTP size rejection closes connection and preserves healthy authenticated routing', {timeout:15000},async()=>{
 let calls=0;
 const server=createRelayServer(env,async(_url,options)=>{
  calls++;assert.equal(options.body.length,limit);return Response.json({received:true});
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');const port=server.address().port;
 const base='http://127.0.0.1:'+port;
 try{
  const header='POST /webhooks/whatsapp HTTP/1.1\r\nHost: localhost\r\n';
  // A declared oversized request must be rejected before any body arrives.
  const declared=await rawExchange(port,[header+'Content-Length: 4194304\r\n\r\n']);
  assert.match(declared,/^HTTP\/1\.1 413 /);assert.match(declared,/\r\nConnection: close\r\n/i);
  assert.equal((await fetch(base+'/health')).status,200);
  // A chunked sender need not finish uploading before the limit is enforced.
  const chunk=Buffer.alloc(limit+1,120);
  const chunked=await rawExchange(port,[header+'X-Hub-Signature-256: sha256='+'0'.repeat(64)+'\r\nTransfer-Encoding: chunked\r\n\r\n',chunk.length.toString(16)+'\r\n',chunk,'\r\n']);
  assert.match(chunked,/^HTTP\/1\.1 413 /);assert.match(chunked,/\r\nConnection: close\r\n/i);
  assert.equal((await fetch(base+'/health')).status,200);assert.equal(calls,0);
  const raw=Buffer.alloc(limit,120);
  assert.equal((await fetch(base+'/webhooks/whatsapp',{method:'POST',body:raw})).status,401);assert.equal(calls,0);
  const signature='sha256='+createHmac('sha256',env.META_APP_SECRET).update(raw).digest('hex');
  const valid=await fetch(base+'/webhooks/whatsapp',{method:'POST',headers:{'x-hub-signature-256':signature},body:raw});
  assert.equal(valid.status,200);assert.equal(await valid.text(),'EVENT_RECEIVED');assert.equal(calls,1);
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
});
