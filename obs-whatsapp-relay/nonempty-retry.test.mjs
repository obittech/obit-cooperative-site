import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {createRelayServer} from './server.mjs';

// All IDs are fictional, deliberately not dialable or valid provider IDs.
// This loopback test proves transport, not production CRM storage or isolation.
test('nonempty multi-business webhook is preserved on failed delivery and retry', {timeout:10000}, async()=>{
 const env={META_APP_SECRET:'fixture-secret',WHATSAPP_VERIFY_TOKEN:'fixture-verify',OBS_SERVICE_TOKEN:'fixture-service'};
 const entry=(id,text)=>({id:`fixture-business-${id}`,changes:[{field:'messages',value:{messaging_product:'whatsapp',metadata:{display_phone_number:`fixture-line-${id}`,phone_number_id:`fixture-line-id-${id}`},contacts:[{profile:{name:`Fixture ${id}`},wa_id:`fixture-contact-${id}`}],messages:[{from:`fixture-contact-${id}`,id:`fixture-message-${id}`,timestamp:'1800000000',type:'text',text:{body:text}}]}}]});
 const event={object:'whatsapp_business_account',entry:[entry('A','Synthetic enquiry A: café'),entry('B','Synthetic enquiry B: delivery')]};
 const raw=Buffer.from(JSON.stringify(event,null,2)+'\n');
 const signature='sha256='+createHmac('sha256',env.META_APP_SECRET).update(raw).digest('hex');
 const observed=[];
 const diagnostics=[];
 const server=createRelayServer(env,async(url,options)=>{
  assert.equal(url,'https://obit-business-system-owned.obittechnologies2021.chatgpt.site/api/whatsapp/receive');
  assert.equal(options.headers['OAI-Sites-Authorization'],'Bearer fixture-service');
  assert.equal(options.redirect,'manual');
  observed.push({raw:Buffer.from(options.body),signature:options.headers['X-Hub-Signature-256']});
  return observed.length===1?Response.json({received:false},{status:503}):Response.json({received:true});
 },event=>diagnostics.push(event));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{
  const url='http://127.0.0.1:'+server.address().port+'/webhooks/whatsapp';
  const send=body=>fetch(url,{method:'POST',headers:{'content-type':'application/json','x-hub-signature-256':signature},body});
  const tampered=await send(Buffer.from(raw.toString().replace('fixture-line-id-B','fixture-line-id-A')));
  assert.equal(tampered.status,401);await tampered.text();assert.equal(observed.length,0);
  const first=await send(raw);assert.equal(first.status,502);assert.equal(await first.text(),'Receiver unavailable');
  const retry=await send(raw);assert.equal(retry.status,200);assert.equal(await retry.text(),'EVENT_RECEIVED');
  assert.deepEqual(observed,[{raw,signature},{raw,signature}]);
  assert.deepEqual(JSON.parse(observed[1].raw.toString()),event);
  assert.deepEqual(diagnostics,['startup','receiver_unavailable']);
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
});
