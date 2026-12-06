import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {createRelayDiagnostics,createRelayServer} from './server.mjs';

test('diagnostics use fixed event names, throttle failures and tolerate sink errors',()=>{
 const lines=[];let time=0;
 const diagnostic=createRelayDiagnostics(line=>lines.push(JSON.parse(line)),()=>time);
 diagnostic('startup');diagnostic('receiver_unavailable');diagnostic('receiver_unavailable');
 diagnostic('secret-bearing-url');diagnostic('not_ready');time=60000;diagnostic('receiver_unavailable');
 assert.deepEqual(lines.map(x=>x.event),['startup','receiver_unavailable','not_ready','receiver_unavailable']);
 assert.ok(lines.every(x=>Object.keys(x).sort().join(',')==='component,event'&&x.component==='whatsapp-relay'));
 assert.doesNotThrow(()=>createRelayDiagnostics(()=>{throw Error('sink failed')})('startup'));
});

test('native HTTP startup and receiver failure logs exclude synthetic secrets and payload',async()=>{
 const env={META_APP_SECRET:'synthetic-secret',WHATSAPP_VERIFY_TOKEN:'synthetic-verify',OBS_SERVICE_TOKEN:'synthetic-service'};
 const lines=[];
 const server=createRelayServer(env,async()=>new Response('synthetic-private-upstream',{status:503}),createRelayDiagnostics(line=>lines.push(line)));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{
  const origin='http://127.0.0.1:'+server.address().port;
  assert.equal((await fetch(origin+'/health')).status,200);
  const body='{"object":"whatsapp_business_account","entry":[]}';
  const signature='sha256='+createHmac('sha256',env.META_APP_SECRET).update(body).digest('hex');
  for(let i=0;i<2;i++){
   const res=await fetch(origin+'/webhooks/whatsapp',{method:'POST',body,headers:{'x-hub-signature-256':signature}});
   assert.equal(res.status,502);assert.equal(await res.text(),'Receiver unavailable');
  }
  assert.deepEqual(lines.map(line=>JSON.parse(line).event),['startup','receiver_unavailable']);
  for(const value of [...Object.values(env),body,signature,'synthetic-private-upstream'])assert.ok(!lines.join('').includes(value));
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
});
