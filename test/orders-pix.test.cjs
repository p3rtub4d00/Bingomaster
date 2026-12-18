const test=require('node:test');
const assert=require('node:assert/strict');
const {createPixClient,orderBody,normalize,validId}=require('../server/mercadopago-pix.cjs');
const id='ORD01HRYFWNYRE1MR1E60MW3X0T2P';
const account={id:55,site_id:'MLB',tags:[]};
const env={MERCADOPAGO_API:'orders',MERCADOPAGO_ORDERS_PRODUCTION:'true'};
function sample(){return {id,type:'online',country_code:'BRA',user_id:'55',external_reference:'invoice',status:'processed',status_detail:'accredited',total_amount:'49.90',total_paid_amount:'49.90',last_updated_date:'2026-12-17T18:00:00Z',transactions:{payments:[{id:'PAY123',status:'processed',status_detail:'accredited',amount:'49.90',paid_amount:'49.90',payment_method:{id:'pix',type:'bank_transfer',qr_code:'pix-code',qr_code_base64:'image'}}]}};}
const body={transaction_amount:49.9,payment_method_id:'pix',payer:{email:'test@example.com'},external_reference:'invoice',notification_url:'https://old.invalid/hook',metadata:{secret:'never-send'}};
test('request sends decimal strings and strips legacy-only properties',()=>{
 const b=orderBody(body);assert.equal(b.total_amount,'49.90');assert.equal(b.transactions.payments[0].payment_method.type,'bank_transfer');assert.equal(b.external_reference,'invoice');assert.equal(b.notification_url,undefined);assert.equal(b.metadata,undefined);
 assert.throws(()=>orderBody({...body,application_fee:1}));assert.throws(()=>orderBody({...body,transaction_amount:1.005}));
});
test('expiration obeys the minimum and rejects expired requests',()=>{
 const now=Date.now();assert.equal(orderBody({...body,date_of_expiration:new Date(now+1860000)},now).transactions.payments[0].date_of_expiration,new Date(now+1860000).toISOString());
 assert.throws(()=>orderBody({...body,date_of_expiration:new Date(now-1000)},now));
});
test('only one fully credited production Pix is approved',()=>{
 const p=normalize(sample(),account,true);assert.equal(p.status,'approved');assert.equal(p.payment_method_id,'pix');assert.equal(p.currency_id,'BRL');assert.equal(p.collector_id,'55');assert.equal(p.transaction_amount,'49.90');
 assert.equal(normalize(sample(),account,false).status,'pending');
 for(const mutate of [
 o=>o.status='action_required',o=>o.status_detail='waiting_transfer',
 o=>o.total_paid_amount='1.00',o=>o.transactions.payments[0].amount='1.00',
 o=>o.transactions.payments[0].status='processing',o=>o.transactions.payments[0].payment_method.id='visa',
 o=>o.transactions.refunds=[{amount:'1.00'}],o=>o.transactions.chargebacks=[{id:'cb'}],
 o=>delete o.user_id,o=>delete o.country_code
 ]){const o=sample();mutate(o);assert.notEqual(normalize(o,account,true).status,'approved');}
});
test('wrong recipient, country, type and multiple payments fail closed',()=>{
 for(const mutate of [o=>o.user_id='99',o=>o.country_code='ARG',o=>o.type='qr',o=>o.transactions.payments.push({...o.transactions.payments[0]})]){
 const o=sample();mutate(o);assert.throws(()=>normalize(o,account,true));}
});
test('IDs accept Orders and historical numeric payments without paths',()=>{
 assert.equal(validId(id),true);assert.equal(validId('123456'),true);
 for(const bad of ['../users/me','PAY123','ORD','',{},'1/search'])assert.equal(validId(bad),false);
});
function mocked(overrides={}){
 const calls=[];const fetchImpl=async(url,options)=>{
 calls.push({url,options});
 if(url.endsWith('/users/me'))return {ok:true,json:async()=>({...account,...overrides.account})};
 return {ok:true,json:async()=>overrides.order||sample()};
 };return {calls,client:createPixClient({context:{accessToken:'private',...overrides.context},env,fetchImpl})};
}
test('create uses Orders and repeated reference has stable idempotency',async()=>{
 const {client,calls}=mocked();const first=await client.create({body});await client.create({body});
 assert.equal(first.status,'pending');assert.equal(first.id,id);
 const posts=calls.filter(c=>c.options.method==='POST');assert.equal(posts.length,2);
 assert.equal(posts[0].options.headers['X-Idempotency-Key'],posts[1].options.headers['X-Idempotency-Key']);
 assert.equal(posts[0].url,'https://api.mercadopago.com/v1/orders');assert.equal(posts[0].options.redirect,'error');
});
test('get retrieves authoritative state and checks resource ID',async()=>{
 const {client,calls}=mocked();assert.equal((await client.get({id})).status,'approved');
 assert.equal(calls.at(-1).url,'https://api.mercadopago.com/v1/orders/'+id);
 const wrong=mocked({order:{...sample(),id:'ORD12345678901234567890'}});await assert.rejects(wrong.client.get({id}));
});
test('test users and wrong OAuth accounts are rejected',async()=>{
 for(const overrides of [{account:{tags:['test_user']}},{context:{userId:'99'}}]){
 const {client}=mocked(overrides);await assert.rejects(client.create({body}));}
 const {client}=mocked({context:{live:false}});await assert.rejects(client.create({body}));
});
test('historical numeric IDs use Payments GET in either creation mode',async()=>{
 const {client,calls}=mocked();await client.get({id:'123'});
 assert.equal(calls.length,1);assert.equal(calls[0].url,'https://api.mercadopago.com/v1/payments/123');
});
test('Orders failure never downgrades silently to Payments',async()=>{
 const calls=[];const client=createPixClient({context:{accessToken:'private'},env,fetchImpl:async(url)=>{
 calls.push(url);return url.endsWith('/users/me')?{ok:true,json:async()=>account}:{ok:false,status:403};
 }});await assert.rejects(client.create({body}));assert.equal(calls.some(x=>x.includes('/v1/payments')),false);
});
test('asynchronous creation polls only the same order',async()=>{
 let post=true;const client=createPixClient({context:{accessToken:'private'},env,fetchImpl:async(url)=>{
 if(url.endsWith('/users/me'))return{ok:true,json:async()=>account};
 if(post){post=false;return{ok:true,json:async()=>({id,type:'online',status:'processing'})};}
 return{ok:true,json:async()=>sample()};
 }});assert.equal((await client.create({body})).point_of_interaction.transaction_data.qr_code,'pix-code');
});


test('absolute expiry stays stable across retries and payment fees do not change the gross amount',()=>{
 const now=Date.now(),b={...body,date_of_expiration:new Date(now+1860000).toISOString()};
 assert.deepEqual(orderBody(b,now),orderBody(b,now+10000));
 const o=sample();o.transactions.payments[0].paid_amount='47.28';
 assert.equal(normalize(o,account,true).status,'approved');
});

test('advertisement references use only allowed Orders characters while preserving local validation',()=>{
 const b=orderBody({...body,external_reference:'ad:abc123'});assert.equal(b.external_reference,'ad-abc123');
 const o=sample();o.external_reference='ad-abc123';assert.equal(normalize(o,account,true).external_reference,'ad:abc123');
 assert.throws(()=>orderBody({...body,external_reference:'bad:reference'}));
 assert.throws(()=>orderBody({...body,external_reference:'a'.repeat(65)}));
});

test('renewal duration is nested in the Pix transaction and is stable on retries',()=>{
 const b={...body,expiration_time:'PT30M',date_of_expiration:new Date(Date.now()-1000).toISOString()};
 const a=orderBody(b),next=orderBody(b,Date.now()+60000);
 assert.equal(a.transactions.payments[0].expiration_time,'PT30M');
 assert.equal(a.transactions.payments[0].date_of_expiration,undefined);
 assert.equal(a.expiration_time,undefined);assert.deepEqual(a,next);
 for(const expiry of ['PT29M','PT43201M','invalid'])assert.throws(()=>orderBody({...body,expiration_time:expiry}));
});

test('provider rejection reports only status and safe machine codes',async()=>{
 const client=createPixClient({context:{accessToken:'private-token'},env,fetchImpl:async url=>url.endsWith('/users/me')?{ok:true,json:async()=>account}:{ok:false,status:400,json:async()=>({error:'bad_request',errors:[{code:'unsupported_properties',message:'person@example.com private-token'}],cause:[{code:'validation_error',description:'sensitive'}],message:'sensitive response'})}});
 await assert.rejects(client.create({body}),e=>{
  assert.equal(e.mpHttpStatus,400);assert.deepEqual(e.mpCodes,['bad_request','unsupported_properties','validation_error']);
  assert.match(e.message,/unsupported_properties/);
  for(const value of ['person@example.com','private-token','sensitive'])assert.equal(e.message.includes(value),false);
  return true;
 });
});

test('a non-JSON provider error remains controlled without raw body exposure',async()=>{
 const client=createPixClient({context:{accessToken:'private-token'},env,fetchImpl:async url=>url.endsWith('/users/me')?{ok:true,json:async()=>account}:{ok:false,status:502,json:async()=>{throw Error('private response');}}});
 await assert.rejects(client.create({body}),e=>e.mpHttpStatus===502&&e.mpCodes.length===0&&!e.message.includes('private response'));
});

test('cancellation checks original recipient, reference, value, method and eligible provider state before POST',async()=>{
 for(const change of [o=>delete o.user_id,o=>o.external_reference='other',o=>o.total_amount='1.00',o=>o.transactions.payments[0].payment_method.id='visa',o=>o.status='processing']){
  const o=sample();o.status='action_required';o.status_detail='waiting_transfer';o.transactions.payments[0].status='action_required';o.transactions.payments[0].status_detail='waiting_transfer';change(o);
  let posts=0;const client=createPixClient({context:{accessToken:'private'},env,fetchImpl:async(url,options)=>{
   if(options.method==='POST')posts++;
   return{ok:true,json:async()=>url.endsWith('/users/me')?account:o};
  }});
  await assert.rejects(client.cancel({id,reference:'invoice',amountCents:4990}));assert.equal(posts,0);
 }
});
