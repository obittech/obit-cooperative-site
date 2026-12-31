import crypto from 'node:crypto';
import { Router, HttpError } from '../router.js';
import { get, all, run, atomic } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { audit } from '../utils/audit.js';
import { validateApplicationProfile } from '../utils/application-profile.js';

export const membership2027Router = new Router();
const tiers = {
  STANDARD: { fee: 10000, dues: 5000, target: 0, guarantors: 0 },
  SILVER: { fee: 25000, dues: 5000, target: 100000, guarantors: 2 },
  GOLD: { fee: 35000, dues: 5000, target: 500000, guarantors: 2 },
  DIAMOND: { fee: 50000, dues: 5000, target: 1000000, guarantors: 2 },
};
const now = () => new Date().toISOString();
const applicationAttempts = new Map();
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
function encryptionKey() {
  const secret = process.env.AUTH_TOKEN_SECRET;
  if (!secret || secret.length < 32) throw new HttpError(503, 'Secure document storage is not configured. Contact management.');
  return crypto.createHash('sha256').update('obit-cooperative-membership-2027-documents:').update(secret).digest();
}
function seal(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map(x => x.toString('base64')).join('.');
}
function open(value) {
  const [iv, tag, data] = value.split('.').map(x => Buffer.from(x, 'base64'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}
function applicant(req) {
  const token = String(req.headers?.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token || token.length < 32) throw new HttpError(401, 'Application access required.');
  return token;
}
async function ownedApplication(req, id) {
  const token = applicant(req);
  const row = await get('SELECT * FROM membership_2027_applications WHERE id = ?', [id]);
  if (!row || row.access_token_hash !== hash(token)) throw new HttpError(404, 'Application not found.');
  return row;
}
function decodeUpload(value, label) {
  if (!value || typeof value.data !== 'string' || !['image/jpeg','image/png','application/pdf'].includes(value.mime)) throw new HttpError(422, `Upload a valid ${label} as JPG, PNG or PDF.`);
  const data = Buffer.from(value.data.replace(/^data:[^,]+,/, ''), 'base64');
  if (!data.length || data.length > 3 * 1024 * 1024) throw new HttpError(413, `${label} must be no larger than 3 MB.`);
  const validSignature = value.mime === 'image/jpeg' ? data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff
    : value.mime === 'image/png' ? data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
    : data.subarray(0,5).toString('ascii') === '%PDF-';
  if (!validSignature) throw new HttpError(422, `${label} file content does not match its file type.`);
  return { data, mime: value.mime };
}
function publicApplication(row) {
  return {
    id: row.id, full_name: row.full_name, phone: row.phone, email: row.email,
    membership_tier: row.membership_tier, registration_fee_ngn: row.registration_fee_ngn,
    monthly_dues_ngn: row.monthly_dues_ngn, monthly_dues_start_date: row.monthly_dues_start_date, status: row.status, nin_status: row.nin_status,
    payment_status: row.payment_status, payment_reference: row.payment_reference,
    payment_date: row.payment_date, payment_amount_ngn: row.payment_amount_ngn,
    nin_documents_received: Boolean(row.nin_front_enc && row.nin_back_enc),
  };
}
membership2027Router.get('/api/membership-2027/payment-instructions', async (_req,res) => {
  res.setHeader?.('Cache-Control','no-store');
  res.json(200, {
    bank_name: process.env.MEMBERSHIP_PAYMENT_BANK_NAME || 'Moniepoint MFB',
    account_name: process.env.MEMBERSHIP_PAYMENT_ACCOUNT_NAME || 'OBIT TECHNOLOGIES LIMITED',
    account_number: process.env.MEMBERSHIP_PAYMENT_ACCOUNT_NUMBER || '4006326446',
    support_phone: process.env.MEMBERSHIP_SUPPORT_PHONE || '+2348030567787'
  });
});
membership2027Router.post('/api/membership-2027/applications', async (req,res) => {
  const ip=req.socket?.remoteAddress||'unknown',stampMs=Date.now(),prior=applicationAttempts.get(ip);
  if(prior&&stampMs-prior.started<15*60*1000&&prior.count>=5) throw new HttpError(429,'Too many registration attempts from this connection. Try again later.');
  applicationAttempts.set(ip,prior&&stampMs-prior.started<15*60*1000?{started:prior.started,count:prior.count+1}:{started:stampMs,count:1});
  const b=req.body||{},tier=String(b.membership_tier||'').toUpperCase(),plan=tiers[tier];
  if(!plan) throw new HttpError(422,'Choose a valid membership category.');
  const profile={full_legal_name:String(b.full_name||'').trim(),date_of_birth:b.date_of_birth,gender:b.gender,phone:b.phone,email:b.email,address:b.address,state:b.state,lga:b.lga,membership_type:b.membership_type,next_of_kin_name:b.next_of_kin_name,next_of_kin_phone:b.next_of_kin_phone};
  validateApplicationProfile(profile);
  for(const [field,max] of [['occupation',160],['next_of_kin_name',160],['next_of_kin_phone',30],['nin_number',11]]) {
    if(typeof b[field]!=='string'||!b[field].trim()||b[field].trim().length>max) throw new HttpError(422,'Enter a valid '+field.replaceAll('_',' ')+'.');
  }
  if(!/^\d{11}$/.test(b.nin_number.trim())) throw new HttpError(422,'NIN must contain 11 digits.');
  if(b.accepted_terms!==true||b.accepted_privacy!==true) throw new HttpError(422,'Accept the membership terms and privacy policy to continue.');
  const front=decodeUpload(b.nin_front,'NIN front'),back=decodeUpload(b.nin_back,'NIN back');
  const id=crypto.randomUUID(),token=crypto.randomBytes(32).toString('base64url'),stamp=now();
  const firstPayment=plan.fee+(tier==='STANDARD'?plan.dues:0);
  const monthlyStart=tier==='STANDARD'?new Date(Date.UTC(new Date().getUTCFullYear(),new Date().getUTCMonth()+1,1)).toISOString().slice(0,10):null;
  const memberApplicationId=await atomic(async()=>{
    if(await get('SELECT id FROM users WHERE lower(email)=lower(?) OR phone=?',[profile.email.trim(),profile.phone.trim()])||await get('SELECT id FROM member_applications WHERE lower(email)=lower(?) OR phone=?',[profile.email.trim(),profile.phone.trim()])) throw new HttpError(409,'An application or account already uses this email or phone. Contact support to continue.');
    const created=await run(`INSERT INTO member_applications
      (full_legal_name,date_of_birth,gender,phone,whatsapp,email,address,state,lga,occupation_category,membership_type,next_of_kin_name,next_of_kin_phone,interests_json,status)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'APPLICATION_SUBMITTED')`,
      [profile.full_legal_name,profile.date_of_birth,profile.gender,profile.phone.trim(),profile.phone.trim(),profile.email.trim().toLowerCase(),profile.address.trim(),profile.state,profile.lga, b.occupation.trim(),profile.membership_type,profile.next_of_kin_name.trim(),profile.next_of_kin_phone.trim(),JSON.stringify(['Savings'])]);
    const legacy=await get('SELECT * FROM member_applications WHERE id=?',[created.lastInsertRowid]);
    await run("INSERT INTO consents (application_id,type,accepted,accepted_at,ip_address) VALUES (?,'terms',1,?,?)",[legacy.id,stamp,ip]);
    await run("INSERT INTO consents (application_id,type,accepted,accepted_at,ip_address) VALUES (?,'privacy',1,?,?)",[legacy.id,stamp,ip]);
    await run(`INSERT INTO membership_2027_applications
      (id,member_application_id,access_token_hash,full_name,phone,email,date_of_birth,gender,address,state,lga,occupation,next_of_kin_name,next_of_kin_phone,membership_tier,registration_fee_ngn,monthly_dues_ngn,monthly_dues_start_date,nin_number_enc,nin_front_enc,nin_back_enc,nin_front_mime,nin_back_mime,status,nin_status,payment_status,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'NIN_REVIEW','PENDING_REVIEW','NOT_SUBMITTED',?,?)`,
      [id,legacy.id,hash(token),profile.full_legal_name,profile.phone.trim(),profile.email.trim().toLowerCase(),profile.date_of_birth,profile.gender,profile.address.trim(),profile.state,profile.lga,b.occupation.trim(),profile.next_of_kin_name.trim(),profile.next_of_kin_phone.trim(),tier,plan.fee,plan.dues,monthlyStart,seal(b.nin_number.trim()),seal(front.data),seal(back.data),front.mime,back.mime,stamp,stamp]);
    await audit(null,'MEMBERSHIP_2027_APPLICATION_CREATED','membership_2027_applications',id,{tier,member_application_id:legacy.id});
    return legacy.id;
  });
  const row=await get('SELECT * FROM membership_2027_applications WHERE id=?',[id]);
  res.setHeader?.('Cache-Control','no-store');
  res.json(201,{...publicApplication(row),member_application_id:memberApplicationId,application_token:token,initial_amount_due_ngn:firstPayment});
});
membership2027Router.get('/api/membership-2027/applications/:id', async(req,res,p)=>{
  const row=await ownedApplication(req,p.id);
  const member=await get('SELECT a.status,m.member_code FROM member_applications a LEFT JOIN members m ON m.application_id=a.id WHERE a.id=?',[row.member_application_id]);
  res.setHeader?.('Cache-Control','no-store');
  const links=await all('SELECT form_type,slot,status FROM membership_2027_private_links WHERE application_id=?',[p.id]);
  const dues=await all('SELECT period,status,amount_ngn FROM membership_2027_dues WHERE application_id=? ORDER BY period',[p.id]);
  res.json(200,{...publicApplication(row),member_application_status:member?.status||null,member_code:member?.member_code||null,private_forms:links,dues});
});
membership2027Router.post('/api/membership-2027/applications/:id/payment', async(req,res,p)=>{
  const row=await ownedApplication(req,p.id), b=req.body||{};
  const expected=row.registration_fee_ngn+(row.membership_tier==='STANDARD'?row.monthly_dues_ngn:0);
  if(row.nin_status!=='APPROVED') throw new HttpError(409,'Management must review and approve your NIN documents before payment.');
  if(row.payment_status==='CONFIRMED') throw new HttpError(409,'Payment has already been confirmed.');
  if(row.payment_status==='AWAITING_CONFIRMATION') throw new HttpError(409,'Your payment details are already awaiting management confirmation.');
  if(typeof b.reference!=='string'||b.reference.trim().length<4||b.reference.trim().length>120) throw new HttpError(422,'Enter your bank transfer reference.');
  if(await get('SELECT id FROM membership_2027_applications WHERE payment_reference=?',[b.reference.trim()])||await get('SELECT id FROM membership_2027_dues WHERE payment_reference=?',[b.reference.trim()])) throw new HttpError(409,'That bank transfer reference has already been submitted.');
  if(Number(b.amount_ngn)!==expected) throw new HttpError(422,`The initial amount due is ₦${expected.toLocaleString('en-NG')}.`);
  if(typeof b.payment_date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(b.payment_date)) throw new HttpError(422,'Enter the payment date.');
  await run(`UPDATE membership_2027_applications SET payment_reference=?,payment_date=?,payment_amount_ngn=?,payment_status='AWAITING_CONFIRMATION',status='PAYMENT_REVIEW',updated_at=? WHERE id=?`,
    [b.reference.trim(),b.payment_date,expected,now(),p.id]);
  await audit(null,'MEMBERSHIP_2027_PAYMENT_SUBMITTED','membership_2027_applications',p.id,{amount_ngn:expected});
  res.json(200,{message:'Payment details submitted. Management must confirm the bank credit before the next forms are issued.'});
});
membership2027Router.post('/api/membership-2027/applications/:id/dues', async(req,res,p)=>{
  const row=await ownedApplication(req,p.id),b=req.body||{};
  const member=await get('SELECT status FROM member_applications WHERE id=?',[row.member_application_id]);
  if(row.payment_status!=='CONFIRMED'||member?.status!=='ACTIVE') throw new HttpError(409,'Monthly dues can be paid after membership activation.');
  const period=String(b.period||'');
  if(!row.monthly_dues_start_date) throw new HttpError(409,'Monthly dues begin after the POS application is submitted.');
  if(!/^\d{4}-\d{2}$/.test(period)) throw new HttpError(422,'Choose a valid dues month.');
  const start=row.monthly_dues_start_date.slice(0,7),current=now().slice(0,7);
  if(period<start||period>current) throw new HttpError(422,'That month is outside the current dues payment window.');
  if(Number(b.amount_ngn)!==row.monthly_dues_ngn) throw new HttpError(422,'Monthly dues amount must be ₦5,000.');
  if(typeof b.reference!=='string'||b.reference.trim().length<4||b.reference.trim().length>120) throw new HttpError(422,'Enter your bank transfer reference.');
  if(await get('SELECT id FROM membership_2027_applications WHERE payment_reference=?',[b.reference.trim()])||await get('SELECT id FROM membership_2027_dues WHERE payment_reference=?',[b.reference.trim()])) throw new HttpError(409,'That bank transfer reference has already been submitted.');
  if(typeof b.payment_date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(b.payment_date)) throw new HttpError(422,'Enter the payment date.');
  if(await get('SELECT id FROM membership_2027_dues WHERE application_id=? AND period=?',[p.id,period])) throw new HttpError(409,'Dues for this month have already been submitted.');
  await run('INSERT INTO membership_2027_dues (id,application_id,period,amount_ngn,payment_reference,payment_date,status,created_at) VALUES (?,?,?,?,?,? ,\'AWAITING_CONFIRMATION\',?)',[crypto.randomUUID(),p.id,period,row.monthly_dues_ngn,b.reference.trim(),b.payment_date,now()]);
  await audit(null,'MEMBERSHIP_2027_DUES_SUBMITTED','membership_2027_applications',p.id,{period,amount_ngn:row.monthly_dues_ngn});
  res.json(201,{message:'Monthly dues submitted for management confirmation.'});
});
function privateFormToken(req){
 const header=String(req.headers?.authorization||'');
 const token=header.startsWith('Bearer ')?header.slice(7):'';
 if(token.length<32||token.length>256) throw new HttpError(401,'Private form access required.');
 return token;
}
membership2027Router.get('/api/membership-2027/private-form',async(req,res)=>{
 const token=privateFormToken(req);
 const link=await get('SELECT * FROM membership_2027_private_links WHERE token_hash=?',[hash(token)]);
 if(!link||link.status==='COMPLETED') throw new HttpError(404,'This private form link is invalid or has already been used.');
 const app=await get('SELECT full_name,membership_tier FROM membership_2027_applications WHERE id=?',[link.application_id]);
 res.setHeader?.('Cache-Control','no-store');res.json(200,{form_type:link.form_type,slot:link.slot,applicant_name:app.full_name,membership_tier:app.membership_tier});
});
membership2027Router.post('/api/membership-2027/private-form',async(req,res)=>{
 const token=privateFormToken(req);
 const link=await get('SELECT * FROM membership_2027_private_links WHERE token_hash=?',[hash(token)]);
 if(!link||link.status==='COMPLETED') throw new HttpError(404,'This private form link is invalid or has already been used.');
 const b=req.body||{},stamp=now();
 if(link.form_type==='GUARANTOR'){
  for(const field of ['full_name','phone','address','occupation','relationship']) if(typeof b[field]!=='string'||!b[field].trim()||b[field].trim().length>300) throw new HttpError(422,'Complete the '+field.replaceAll('_',' ')+' field.');
  if(b.consent!==true) throw new HttpError(422,'The guarantor must personally confirm consent.');
  await run('INSERT INTO membership_2027_guarantors (id,application_id,slot,full_name,phone,email,address,occupation,relationship,consent,created_at) VALUES (?,?,?,?,?,?,?,?,?,1,?)',[crypto.randomUUID(),link.application_id,link.slot,b.full_name.trim(),b.phone.trim(),String(b.email||'').slice(0,254),b.address.trim(),b.occupation.trim(),b.relationship.trim(),stamp]);
 }else{
  if(b.consent!==true) throw new HttpError(422,'Confirm consent to the secure processing of your BVN for the POS application.');
  if(!/^\\d{11}$/.test(String(b.bvn||''))) throw new HttpError(422,'BVN must contain exactly 11 digits.');
  for(const field of ['business_name','business_address']) if(typeof b[field]!=='string'||!b[field].trim()||b[field].trim().length>300) throw new HttpError(422,'Complete '+field.replaceAll('_',' ')+'.');
  const app=await get('SELECT membership_tier FROM membership_2027_applications WHERE id=?',[link.application_id]);
  await run('INSERT INTO membership_2027_pos_applications (id,application_id,bvn_enc,business_name,business_address,daily_transaction_target_ngn,submitted_at) VALUES (?,?,?,?,?,?,?)',[crypto.randomUUID(),link.application_id,seal(String(b.bvn)),b.business_name.trim(),b.business_address.trim(),tiers[app.membership_tier].target,stamp]);
  const start=new Date(Date.UTC(new Date(stamp).getUTCFullYear(),new Date(stamp).getUTCMonth()+1,1)).toISOString().slice(0,10);
  await run('UPDATE membership_2027_applications SET monthly_dues_start_date=?,updated_at=? WHERE id=?',[start,stamp,link.application_id]);
 }
 await run("UPDATE membership_2027_private_links SET status='COMPLETED',completed_at=? WHERE id=?",[stamp,link.id]);
 await audit(null,'MEMBERSHIP_2027_'+link.form_type+'_SUBMITTED','membership_2027_applications',link.application_id,{slot:link.slot||null});
 res.json(201,{message:'Your submission has been received securely.'});
});
const staff=requireAuth('staff','admin');
const adminOnly=requireAuth('admin');
membership2027Router.get('/api/admin/membership-2027',staff,async(_req,res)=>{
  const rows=await all(`SELECT a.id,a.full_name,a.phone,a.email,a.membership_tier,a.registration_fee_ngn,a.monthly_dues_ngn,a.monthly_dues_start_date,a.status,a.nin_status,a.payment_status,ma.status AS member_application_status,m.member_code,a.payment_reference,a.payment_date,a.payment_amount_ngn,a.created_at,
    (SELECT COUNT(*) FROM membership_2027_guarantors g WHERE g.application_id=a.id) AS guarantors_completed,
    (SELECT COUNT(*) FROM membership_2027_private_links l WHERE l.application_id=a.id AND l.form_type='GUARANTOR') AS guarantor_links_issued,
    EXISTS(SELECT 1 FROM membership_2027_pos_applications p WHERE p.application_id=a.id) AS pos_completed,
    EXISTS(SELECT 1 FROM membership_2027_applications n WHERE n.id=a.id AND n.nin_front_enc IS NOT NULL AND n.nin_back_enc IS NOT NULL) AS nin_uploaded
    FROM membership_2027_applications a LEFT JOIN member_applications ma ON ma.id=a.member_application_id LEFT JOIN members m ON m.application_id=ma.id ORDER BY a.created_at DESC LIMIT 300`);
  res.setHeader?.('Cache-Control','no-store');res.json(200,rows);
});
membership2027Router.get('/api/admin/membership-2027/dues',staff,async(_req,res)=>{
 const rows=await all(`SELECT d.*,a.full_name,a.phone,a.membership_tier FROM membership_2027_dues d JOIN membership_2027_applications a ON a.id=d.application_id ORDER BY d.created_at DESC LIMIT 500`);
 res.setHeader?.('Cache-Control','no-store');res.json(200,rows);
});
membership2027Router.post('/api/admin/membership-2027/dues/:id/confirm',staff,async(req,res,p)=>{
 const row=await get('SELECT * FROM membership_2027_dues WHERE id=?',[p.id]);
 if(!row) throw new HttpError(404,'Dues payment not found.');
 if(row.status!=='AWAITING_CONFIRMATION') throw new HttpError(409,'This dues payment is not awaiting confirmation.');
 await run("UPDATE membership_2027_dues SET status='CONFIRMED',confirmed_by=?,confirmed_at=? WHERE id=?",[req.user.id,now(),p.id]);
 await audit(req.user.id,'MEMBERSHIP_2027_DUES_CONFIRMED','membership_2027_dues',p.id,{period:row.period,amount_ngn:row.amount_ngn});
 res.json(200,{message:'Monthly dues payment confirmed.'});
});
membership2027Router.get('/api/admin/membership-2027/:id/details',adminOnly,async(req,res,p)=>{
 const guarantors=await all('SELECT slot,full_name,phone,email,address,occupation,relationship,consent,created_at FROM membership_2027_guarantors WHERE application_id=? ORDER BY slot',[p.id]);
 const pos=await get('SELECT business_name,business_address,daily_transaction_target_ngn,submitted_at FROM membership_2027_pos_applications WHERE application_id=?',[p.id]);
 const dues=await all('SELECT period,amount_ngn,payment_reference,status,payment_date FROM membership_2027_dues WHERE application_id=? ORDER BY period',[p.id]);
 res.setHeader?.('Cache-Control','no-store');await audit(req.user.id,'MEMBERSHIP_2027_PRIVATE_DETAILS_VIEWED','membership_2027_applications',p.id,{});res.json(200,{guarantors,pos,dues});
});
membership2027Router.get('/api/admin/membership-2027/:id/documents',adminOnly,async(req,res,p)=>{
  const row=await get('SELECT * FROM membership_2027_applications WHERE id=?',[p.id]);
  if(!row) throw new HttpError(404,'Application not found.');
  res.setHeader?.('Cache-Control','no-store');
  await audit(req.user.id,'MEMBERSHIP_2027_IDENTITY_DOCUMENTS_VIEWED','membership_2027_applications',p.id,{});
  const pos=await get('SELECT * FROM membership_2027_pos_applications WHERE application_id=?',[p.id]);
  res.json(200,{nin_number:open(row.nin_number_enc).toString(),front:{mime:row.nin_front_mime,data:open(row.nin_front_enc).toString('base64')},back:{mime:row.nin_back_mime,data:open(row.nin_back_enc).toString('base64')},pos_application:pos?{bvn:open(pos.bvn_enc).toString(),business_name:pos.business_name,business_address:pos.business_address,daily_transaction_target_ngn:pos.daily_transaction_target_ngn}:null});
});
membership2027Router.post('/api/admin/membership-2027/:id/approve-nin',adminOnly,async(req,res,p)=>{
 const row=await get('SELECT * FROM membership_2027_applications WHERE id=?',[p.id]);
 if(!row) throw new HttpError(404,'Application not found.');
 if(row.nin_status!=='PENDING_REVIEW') throw new HttpError(409,'NIN documents are not awaiting review.');
 await atomic(async()=>{
  await run("UPDATE membership_2027_applications SET nin_status='APPROVED',status='AWAITING_PAYMENT',updated_at=? WHERE id=?",[now(),p.id]);
  await run("UPDATE member_applications SET status='KYC_VERIFIED',updated_at=datetime('now') WHERE id=?",[row.member_application_id]);
  await audit(req.user.id,'MEMBERSHIP_2027_NIN_APPROVED','membership_2027_applications',p.id,{member_application_id:row.member_application_id});
 });
 res.json(200,{message:'NIN review approved. The applicant can now submit registration payment.'});
});
membership2027Router.post('/api/admin/membership-2027/:id/confirm-payment',staff,async(req,res,p)=>{
 const b=req.body||{},row=await get('SELECT * FROM membership_2027_applications WHERE id=?',[p.id]);
 if(!row) throw new HttpError(404,'Application not found.');
 if(b.confirmed!==true) throw new HttpError(422,'Set confirmed=true only after checking the actual bank credit.');
 if(row.nin_status!=='APPROVED') throw new HttpError(409,'Approve the NIN documents before confirming payment.');
 if(row.payment_status!=='AWAITING_CONFIRMATION') throw new HttpError(409,'There is no payment awaiting confirmation.');
 await atomic(async()=>{
  await run("INSERT INTO membership_payments (application_id,provider,reference,amount,amount_kobo,currency,status,verified_at) VALUES (?,?,?,?,?,'NGN','PAYMENT_VERIFIED',?)",[row.member_application_id,'manual_bank_transfer',row.payment_reference,row.payment_amount_ngn,Number(row.payment_amount_ngn)*100,now()]);
  await run("UPDATE membership_2027_applications SET payment_status='CONFIRMED',status='PAYMENT_CONFIRMED',payment_confirmed_by=?,payment_confirmed_at=?,updated_at=? WHERE id=?",[req.user.id,now(),now(),p.id]);
  await run("UPDATE member_applications SET status='UNDER_REVIEW',updated_at=datetime('now') WHERE id=?",[row.member_application_id]);
  await audit(req.user.id,'MEMBERSHIP_2027_PAYMENT_CONFIRMED','membership_2027_applications',p.id,{amount_ngn:row.payment_amount_ngn,member_application_id:row.member_application_id});
 });
 res.json(200,{message:'Payment confirmed. The linked membership application is now in the existing Admin Application Queue for final approval. Issue the separate POS and guarantor forms as applicable.'});
});
membership2027Router.post('/api/admin/membership-2027/:id/issue-private-forms',adminOnly,async(req,res,p)=>{
  const row=await get('SELECT * FROM membership_2027_applications WHERE id=?',[p.id]);
  if(!row) throw new HttpError(404,'Application not found.');
  if(row.payment_status!=='CONFIRMED') throw new HttpError(409,'Confirm payment before issuing private forms.');
  const plan=tiers[row.membership_tier],issued=[];
  if(plan.guarantors){
    const existing=await all("SELECT id,slot,status FROM membership_2027_private_links WHERE application_id=? AND form_type='GUARANTOR'",[p.id]);
    for(let slot=1;slot<=2;slot++) if(!existing.some(x=>x.slot===slot&&x.status==='COMPLETED')){
      const token=crypto.randomBytes(32).toString('base64url'),prior=existing.find(x=>x.slot===slot);
      if(prior) await run("UPDATE membership_2027_private_links SET token_hash=?,status='PENDING',created_at=?,completed_at=NULL WHERE id=?",[hash(token),now(),prior.id]);
      else await run("INSERT INTO membership_2027_private_links (id,application_id,token_hash,form_type,slot,status,created_at) VALUES (?,?,?,'GUARANTOR',?,'PENDING',?)",[crypto.randomUUID(),p.id,hash(token),slot,now()]);
      issued.push({type:'GUARANTOR',slot,url:`https://obitcooperative.com/guarantor-2027.html#token=${token}`});
    }
  }
  if(row.membership_tier!=='STANDARD'&&!await get("SELECT id FROM membership_2027_pos_applications WHERE application_id=?",[p.id])){
    const prior=await get("SELECT id FROM membership_2027_private_links WHERE application_id=? AND form_type='POS'",[p.id]);
    const token=crypto.randomBytes(32).toString('base64url');
    if(prior) await run("UPDATE membership_2027_private_links SET token_hash=?,status='PENDING',created_at=?,completed_at=NULL WHERE id=?",[hash(token),now(),prior.id]);
    else await run("INSERT INTO membership_2027_private_links (id,application_id,token_hash,form_type,status,created_at) VALUES (?,?,?,'POS','PENDING',?)",[crypto.randomUUID(),p.id,hash(token),now()]);
    issued.push({type:'POS',url:`https://obitcooperative.com/pos-application-2027.html#token=${token}`});
  }
  await audit(req.user.id,'MEMBERSHIP_2027_PRIVATE_FORMS_ISSUED','membership_2027_applications',p.id,{count:issued.length});
  res.json(200,{issued});
});
