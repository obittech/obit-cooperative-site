import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {relay} from './server.mjs';
const env={META_APP_SECRET:'synthetic-only',WHATSAPP_VERIFY_TOKEN:'synthetic-verify',OBS_SERVICE_TOKEN:'synthetic-service'};
function incoming(){const raw='{"object":"whatsapp_business_account","entry":[]}';return new Request('https://relay.test/webhooks/whatsapp',{method:'POST',body:raw,headers:{'x-hub-signature-256':'sha256='+createHmac('sha256',env.META_APP_SECRET).update(raw).digest('hex')}})}
test('oversized declared unencoded receipt is rejected without waiting for the body or cancellation',async()=>{
 let cancelled=false;let timer;
 const body=new ReadableStream({cancel(){cancelled=true;return new Promise(()=>{})}});
 try{const res=await Promise.race([relay(incoming(),env,async()=>new Response(body,{headers:{'content-type':'application/json','content-length':'262145'}})),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('waited for oversized receipt body')),400)})]);assert.equal(res.status,502);assert.equal(cancelled,true)}finally{clearTimeout(timer)}
});
test('normal receipt, exact limit and encoded receipt remain accepted',async()=>{
 const small='{"received":true}';const exact='{"received":true,"padding":"'+'x'.repeat(262144-30)+'"}';assert.equal(Buffer.byteLength(exact),262144);
 for(const [body,headers] of [[small,{'content-length':String(Buffer.byteLength(small))}],[exact,{'content-length':'262144'}],[small,{'content-length':'262145','content-encoding':'gzip'}],[small,{}]]){
  const res=await relay(incoming(),env,async()=>new Response(body,{headers:{'content-type':'application/json',...headers}}));assert.equal(res.status,200);
 }
});
test('actual streamed size still enforced regardless of header',async()=>{
 const res=await relay(incoming(),env,async()=>new Response('x'.repeat(262145),{headers:{'content-type':'application/json','content-length':'20'}}));assert.equal(res.status,502);
});
