const form=document.getElementById('applicationForm'),message=document.getElementById('message');
const tierInfo={STANDARD:{fee:10000,first:15000},SILVER:{fee:25000,first:25000},GOLD:{fee:35000,first:35000},DIAMOND:{fee:50000,first:50000}};
function showMessage(t,ok=false){message.textContent=t;message.className=ok?'alert alert-success':'alert alert-error';}
function fileData(file){return new Promise((resolve,reject)=>{if(!file)return reject(new Error('Select both NIN document sides.'));if(file.size>3*1024*1024)return reject(new Error('Each NIN file must be 3 MB or smaller.'));const r=new FileReader();r.onload=()=>resolve({mime:file.type,data:String(r.result).split(',')[1]});r.onerror=()=>reject(new Error('Could not read the selected document.'));r.readAsDataURL(file);});}
function token(){return sessionStorage.getItem('obit_2027_application_token');}
async function loadStatus(){
 const id=sessionStorage.getItem('obit_2027_application_id');if(!id||!token())return;
 const a=await OBIT.get('/api/membership-2027/applications/'+encodeURIComponent(id),{token:token()});
 const paymentPanel=document.getElementById('paymentPanel');
 document.getElementById('statusPanel').hidden=false;
 if(a.nin_status==='APPROVED'&&a.payment_status==='NOT_SUBMITTED'){
  paymentPanel.hidden=false;
  if(!paymentPanel.dataset.loaded){
   const p=await OBIT.get('/api/membership-2027/payment-instructions');
   document.getElementById('bankDetails').innerHTML='<p><strong>Bank:</strong> '+p.bank_name+'<br><strong>Account name:</strong> '+p.account_name+'<br><strong>Account number:</strong> '+p.account_number+'</p><p>Support WhatsApp: '+p.support_phone+'</p>';
   document.getElementById('paymentForm').elements.amount_ngn.value=a.registration_fee_ngn+(a.membership_tier==='STANDARD'?a.monthly_dues_ngn:0);
   document.getElementById('applicationSummary').textContent='NIN documents approved. Initial amount due for '+a.membership_tier+': ₦'+(a.registration_fee_ngn+(a.membership_tier==='STANDARD'?a.monthly_dues_ngn:0)).toLocaleString('en-NG')+'.';
   paymentPanel.dataset.loaded='1';
  }
 }else{
  paymentPanel.hidden=true;
  if(a.payment_status==='AWAITING_CONFIRMATION')document.getElementById('paymentStatus').textContent='Payment details are awaiting management confirmation.';
  if(a.payment_status==='CONFIRMED')document.getElementById('paymentStatus').textContent='Payment confirmed. Your linked membership application is now in the final Admin Portal review queue.';
 }
 let status='NIN review: '+a.nin_status+'. Payment: '+a.payment_status+'.';
 if(a.member_application_status)status+=' Membership review: '+a.member_application_status+'.';
 if(a.member_code)status+=' Member ID: '+a.member_code+'.';
 if(a.nin_status==='PENDING_REVIEW')status+=' Management will review your NIN documents before payment is enabled.';
 document.getElementById('statusText').textContent=status;
 let box=document.getElementById('duesPaymentBox');if(!box){box=document.createElement('div');box.id='duesPaymentBox';document.getElementById('statusPanel').append(box);}
 const month=new Date().toISOString().slice(0,7);
 if(a.monthly_dues_start_date&&month>=a.monthly_dues_start_date.slice(0,7)&&!(a.dues||[]).some(d=>d.period===month)){
  box.innerHTML='<h3>Monthly dues payment</h3><form id="monthlyDuesForm"><label class="field">Dues month<input name="period" type="month" min="'+a.monthly_dues_start_date.slice(0,7)+'" max="'+month+'" value="'+month+'" required></label><label class="field">Amount (₦)<input name="amount_ngn" type="number" value="'+a.monthly_dues_ngn+'" readonly></label><label class="field">Bank transfer reference<input name="reference" required minlength="4"></label><label class="field">Payment date<input name="payment_date" type="date" required></label><button class="btn btn-primary">Submit monthly dues</button></form><p id="duesMessage" role="status"></p>';
  document.getElementById('monthlyDuesForm').addEventListener('submit',async e=>{e.preventDefault();const d=Object.fromEntries(new FormData(e.currentTarget).entries());try{await OBIT.post('/api/membership-2027/applications/'+id+'/dues',{period:d.period,amount_ngn:Number(d.amount_ngn),reference:d.reference,payment_date:d.payment_date},{token:token()});document.getElementById('duesMessage').textContent='Dues submitted for management confirmation.';e.currentTarget.hidden=true;}catch(err){document.getElementById('duesMessage').textContent=err.message;}});
 }else if((a.dues||[]).some(d=>d.period===month)){box.textContent='Monthly dues for '+month+' have been submitted. Current status: '+a.dues.find(d=>d.period===month).status+'.';}else box.innerHTML='';
}
form.addEventListener('submit',async e=>{e.preventDefault();const btn=document.getElementById('submitApplication');btn.disabled=true;try{const d=Object.fromEntries(new FormData(form).entries());const front=await fileData(d.nin_front),back=await fileData(d.nin_back);const result=await OBIT.post('/api/membership-2027/applications',{full_name:d.full_name,phone:d.phone,email:d.email,date_of_birth:d.date_of_birth,gender:d.gender,address:d.address,state:d.state,lga:d.lga,occupation:d.occupation,next_of_kin_name:d.next_of_kin_name,next_of_kin_phone:d.next_of_kin_phone,membership_type:d.membership_type,membership_tier:d.membership_tier,nin_number:d.nin_number,nin_front:front,nin_back:back,accepted_terms:form.elements.accepted_terms.checked,accepted_privacy:form.elements.accepted_privacy.checked});sessionStorage.setItem('obit_2027_application_id',result.id);sessionStorage.setItem('obit_2027_application_token',result.application_token);form.closest('section').hidden=true;document.getElementById('paymentPanel').hidden=true;document.getElementById('statusPanel').hidden=false;document.getElementById('statusText').textContent='Your application and NIN documents have been received. Management must review the NIN documents before payment is enabled.';showMessage('Application submitted securely. Keep this browser session open and refresh your application status for the NIN review result.',true);}catch(err){showMessage(err.message);}finally{btn.disabled=false;}});
document.getElementById('paymentForm').addEventListener('submit',async e=>{e.preventDefault();const f=e.currentTarget,b=Object.fromEntries(new FormData(f).entries());try{await OBIT.post('/api/membership-2027/applications/'+sessionStorage.getItem('obit_2027_application_id')+'/payment',{amount_ngn:Number(b.amount_ngn),reference:b.reference,payment_date:b.payment_date},{token:token()});document.getElementById('paymentStatus').textContent='Payment details submitted. Management will check the bank credit and confirm it in the Admin Portal. POS and guarantor forms are issued after confirmation.';f.hidden=true;await loadStatus();}catch(err){document.getElementById('paymentStatus').textContent=err.message;}});
document.getElementById('refreshStatus').addEventListener('click',()=>loadStatus().catch(e=>showMessage(e.message)));
if(sessionStorage.getItem('obit_2027_application_id')&&token()){form.closest('section').hidden=true;document.getElementById('paymentPanel').hidden=false;OBIT.get('/api/membership-2027/payment-instructions').then(p=>document.getElementById('bankDetails').innerHTML='<p><strong>Bank:</strong> '+p.bank_name+'<br><strong>Account name:</strong> '+p.account_name+'<br><strong>Account number:</strong> '+(p.account_number||'Management will provide the account number through the official support channel.')+'</p>');loadStatus().catch(e=>showMessage(e.message));}