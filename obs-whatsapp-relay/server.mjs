// Public webhook relay. No database, message logs, reply API or public inbox.
import {createServer} from 'node:http';
import {pathToFileURL} from 'node:url';
import {waReadBody,waSignatureValid} from './signature.mjs';
const siteOrigin='https://obit-business-system-owned.obittechnologies2021.chatgpt.site';
export async function relay(request,env,fetcher=fetch){
 const url=new URL(request.url);const plain=(body,status=200)=>new Response(body,{status,headers:{'Content-Type':'text/plain','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
 if(url.pathname==='/health')return request.method==='GET'?plain('OK'):plain('Method not allowed',405);
 if(url.pathname==='/ready'){
  if(request.method!=='GET')return plain('Method not allowed',405);
  return env.META_APP_SECRET&&env.WHATSAPP_VERIFY_TOKEN&&env.OBS_SERVICE_TOKEN?plain('Ready'):plain('Not ready',503);
 }
 if(url.pathname!=='/webhooks/whatsapp')return plain('Not found',404);
 if(!env.META_APP_SECRET||!env.WHATSAPP_VERIFY_TOKEN||!env.OBS_SERVICE_TOKEN)return plain('Setup required',503);
 if(request.method==='GET'){
  const token=url.searchParams.get('hub.verify_token'),challenge=url.searchParams.get('hub.challenge');
  if(url.searchParams.get('hub.mode')!=='subscribe'||token!==env.WHATSAPP_VERIFY_TOKEN||!challenge||challenge.length>1024)return plain('Forbidden',403);
  return plain(challenge);
 }
 if(request.method!=='POST')return plain('Method not allowed',405);
 let raw;try{raw=await waReadBody(request)}catch{return plain('Payload too large',413)}
 const signature=request.headers.get('x-hub-signature-256');if(!await waSignatureValid(raw,signature,env.META_APP_SECRET))return plain('Forbidden',401);
 try{const response=await fetcher(siteOrigin+'/api/whatsapp/receive',{method:'POST',headers:{'Content-Type':'application/json','X-Hub-Signature-256':signature,'OAI-Sites-Authorization':'Bearer '+env.OBS_SERVICE_TOKEN},body:raw,redirect:'manual',signal:AbortSignal.timeout(15000)});
  // Never acknowledge until the durable receiver accepted the event. Meta can retry failures.
  if(response.status!==200||response.headers.get('content-type')?.split(';',1)[0].trim().toLowerCase()!=='application/json'){
   // Release unread upstream bodies without waiting for an untrusted stream to finish.
   void response.body?.cancel().catch(()=>{});
   return plain('Receiver unavailable',502);
  }
  // Reject a declared oversized unencoded receipt before waiting for its body.
  // Encoded responses still use the decoded streaming limit below.
  const encoding=response.headers.get('content-encoding')?.trim().toLowerCase();
  const declared=response.headers.get('content-length');
  if((!encoding||encoding==='identity')&&declared!==null&&/^\d+$/.test(declared)&&Number(declared)>262144){
   void response.body?.cancel().catch(()=>{});
   return plain('Receiver unavailable',502);
  }
  // Bound acknowledgement memory even when the receiver omits Content-Length.
  const result=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await waReadBody(response,262144)));return result?.received===true?plain('EVENT_RECEIVED'):plain('Receiver unavailable',502);
 }catch{return plain('Receiver unavailable',502)}
}
// Fixed event names only. Never emit URLs, request bodies, headers or error objects.
export function createRelayDiagnostics(write=line=>console.info(line),now=Date.now){
 const last=new Map();
 return event=>{
  if(!['startup','receiver_unavailable','not_ready','request_error'].includes(event))return;
  const time=now();
  if(event!=='startup'&&last.has(event)&&time-last.get(event)<60000)return;
  last.set(event,time);
  try{write(JSON.stringify({component:'whatsapp-relay',event}))}catch{}
 };
}
export function createRelayServer(env=process.env,fetcher=fetch,diagnostic=createRelayDiagnostics()){
 // Check expired uploads every second rather than the Node default 30-second cadence.
 const handle=async(req,res,expectContinue=false)=>{try{
  // Reject unsupported routes/methods before waiting for an untrusted upload.
  // Keep the same URL normalization used by the Fetch request below.
  const path=new URL('https://relay.invalid'+req.url).pathname;
  const allow=path==='/webhooks/whatsapp'?['GET','POST']:['/health','/ready'].includes(path)?['GET']:null;
  if(!allow||!allow.includes(req.method)){
   const headers={'Connection':'close','Content-Type':'text/plain','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
   if(allow)headers.Allow=allow.join(', ');
   res.writeHead(allow?405:404,headers);res.end(allow?'Method not allowed':'Not found');return;
  }
  // Bound raw request bodies before constructing the Fetch request.
  const rejectOversize=()=>{res.writeHead(413,{'Connection':'close'});res.end('Payload too large')};
  if(Number(req.headers['content-length'])>262144){rejectOversize();return}
  // GET health, readiness and verification requests do not accept upload bodies.
  // An unconfigured receiver cannot process an upload either.
  const rejectEarly=(status,body)=>{res.writeHead(status,{'Connection':'close','Content-Type':'text/plain','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(body)};
  if(req.method==='GET'&&(Number(req.headers['content-length'])>0||req.headers['transfer-encoding'])){rejectEarly(400,'Unexpected request body');return}
  if(req.method==='POST'&&(!env.META_APP_SECRET||!env.WHATSAPP_VERIFY_TOKEN||!env.OBS_SERVICE_TOKEN)){diagnostic('not_ready');rejectEarly(503,'Setup required');return}
  // Reject impossible signatures without waiting for an unfinished upload.
  // A well-formed signature still requires full HMAC verification below.
  if(req.method==='POST'&&env.META_APP_SECRET&&env.WHATSAPP_VERIFY_TOKEN&&env.OBS_SERVICE_TOKEN&&!/^sha256=[a-f0-9]{64}$/.test(req.headers['x-hub-signature-256']||'')){
   res.writeHead(401,{'Connection':'close','Content-Type':'text/plain','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end('Forbidden');return;
  }
  // Invite the upload only after the route, configuration, size and signature-shape checks.
  if(expectContinue&&req.method==='POST')res.writeContinue();
  const parts=[];let size=0;for await(const part of req.iterator({destroyOnReturn:false})){size+=part.length;if(size>262144){rejectOversize();return}parts.push(part)}
  const request=new Request('https://relay.invalid'+req.url,{method:req.method,headers:req.headers,body:['GET','HEAD'].includes(req.method)?undefined:Buffer.concat(parts)});
  const response=await relay(request,env,fetcher);if(response.status===502)diagnostic('receiver_unavailable');else if(response.status===503)diagnostic('not_ready');res.writeHead(response.status,Object.fromEntries(response.headers));res.end(await response.text());
 }catch{diagnostic('request_error');res.writeHead(503);res.end('Service unavailable')}};
 const server=createServer({requestTimeout:20000,headersTimeout:10000,connectionsCheckingInterval:1000},(req,res)=>handle(req,res));
 server.on('checkContinue',(req,res)=>handle(req,res,true));
 server.once('listening',()=>diagnostic('startup'));
 return server;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const server=createRelayServer();server.listen(Number(process.env.PORT)||10000,'0.0.0.0');
 process.on('SIGTERM',()=>server.close(()=>process.exit(0)));
}
