import test from 'node:test';
import assert from 'node:assert/strict';
import {request} from 'node:http';
import {createHmac} from 'node:crypto';
import {createRelayServer} from './server.mjs';
const secret='synthetic-expect-test';
const env={META_APP_SECRET:secret,WHATSAPP_VERIFY_TOKEN:'synthetic',OBS_SERVICE_TOKEN:'synthetic'};
const raw=JSON.stringify({object:'whatsapp_business_account',entry:[]});
const signature='sha256='+createHmac('sha256',secret).update(raw).digest('hex');
async function withServer(config,run){
 let calls=0;
 const server=createRelayServer(config,async(_url,options)=>{calls++;assert.equal(Buffer.from(options.body).toString(),raw);return Response.json({received:true})},()=>{});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{await run(server.address().port,()=>calls)}finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
}
function send(port,{path='/webhooks/whatsapp',method='POST',headers={},body=raw}={}){
 return new Promise((resolve,reject)=>{
  let continued=0;
  const req=request({hostname:'127.0.0.1',port,path,method,agent:false,headers:{Expect:'100-continue','Content-Length':Buffer.byteLength(body),...headers}},res=>{
   let text='';res.setEncoding('utf8');res.on('data',chunk=>text+=chunk);res.on('end',()=>resolve({status:res.statusCode,continued,text}));res.on('error',reject);
  });
  req.on('continue',()=>{continued++;req.end(body)});req.on('error',reject);req.setTimeout(2500,()=>req.destroy(Error('response timed out')));req.flushHeaders();
 });
}
test('invalid upload headers receive final rejection without an interim upload invitation',async()=>{
 await withServer(env,async(port,calls)=>{
  for(const [input,status] of [[{},401],[{headers:{'X-Hub-Signature-256':'malformed'}},401],[{headers:{'Content-Length':262145,'X-Hub-Signature-256':signature}},413],[{path:'/not-found'},404],[{method:'PUT'},405],[{path:'/health',method:'GET'},400]]){
   const result=await send(port,input);assert.equal(result.status,status);assert.equal(result.continued,0,`unexpected 100 Continue before ${status}`);
  }
  assert.equal(calls(),0);
 });
 await withServer({},async(port,calls)=>{const result=await send(port,{headers:{'X-Hub-Signature-256':signature}});assert.equal(result.status,503);assert.equal(result.continued,0);assert.equal(calls(),0)});
});
test('valid Expect uploads still complete HMAC verification and receiver delivery',async()=>{
 await withServer(env,async(port,calls)=>{
  const invalid=await send(port,{headers:{'X-Hub-Signature-256':'sha256='+'0'.repeat(64)}});assert.equal(invalid.continued,1);assert.equal(invalid.status,401);assert.equal(calls(),0);
  const valid=await send(port,{headers:{'X-Hub-Signature-256':signature}});assert.equal(valid.continued,1);assert.equal(valid.status,200);assert.equal(valid.text,'EVENT_RECEIVED');assert.equal(calls(),1);
  const response=await fetch(`http://127.0.0.1:${port}/webhooks/whatsapp`,{method:'POST',body:raw,headers:{'X-Hub-Signature-256':signature}});assert.equal(response.status,200);assert.equal(calls(),2);
  assert.equal((await fetch(`http://127.0.0.1:${port}/health`)).status,200);
 });
});
