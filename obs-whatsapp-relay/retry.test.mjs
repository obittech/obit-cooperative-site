import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {createRelayServer} from './server.mjs';

test('native signed replay preserves bytes and acknowledges only successful receiver retry', {timeout:10000}, async()=>{
 const env={META_APP_SECRET:'synthetic-retry-secret',WHATSAPP_VERIFY_TOKEN:'synthetic-verify',OBS_SERVICE_TOKEN:'synthetic-service'};
 const raw=Buffer.from('{ "object": "whatsapp_business_account", "entry": [] }\n');
 const signature='sha256='+createHmac('sha256',env.META_APP_SECRET).update(raw).digest('hex');
 const forwarded=[];
 const server=createRelayServer(env,async(_url,options)=>{
  forwarded.push({body:Buffer.from(options.body),signature:options.headers['X-Hub-Signature-256']});
  return forwarded.length===1?Response.json({received:false},{status:503}):Response.json({received:true});
 },()=>{});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{
  const url='http://127.0.0.1:'+server.address().port+'/webhooks/whatsapp';
  const send=body=>fetch(url,{method:'POST',headers:{'x-hub-signature-256':signature,'content-type':'application/json'},body});
  const tampered=await send(Buffer.concat([raw,Buffer.from(' ')]));
  assert.equal(tampered.status,401);await tampered.text();assert.equal(forwarded.length,0);
  const first=await send(raw);assert.equal(first.status,502);assert.equal(await first.text(),'Receiver unavailable');
  const retry=await send(raw);assert.equal(retry.status,200);assert.equal(await retry.text(),'EVENT_RECEIVED');
  assert.deepEqual(forwarded,[{body:raw,signature},{body:raw,signature}]);
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
});
