import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import {createRenewals} from '../server/renewals.js';
const id='ORD01HRYFWNYRE1MR1E60MW3X0T2P';
function order(reference='invoice-1',amount='49.90'){
 return {id,type:'online',user_id:'55',country_code:'BRA',external_reference:reference,status:'action_required',status_detail:'waiting_transfer',total_amount:amount,
 transactions:{payments:[{amount,status:'action_required',status_detail:'waiting_transfer',date_of_expiration:new Date(Date.now()+30*60000).toISOString(),payment_method:{id:'pix',type:'bank_transfer',qr_code:'recovered-qr',qr_code_base64:'image'}}]}};
}
async function fixture(run,{rows=[],lookupError=false,amount='49.90',conflict=false,networkOnce=false,rejectOnce=false}={}){
 const Invoice=mongoose.models.MasterRenewal;
 const originals={findOne:Invoice.findOne,findOneAndUpdate:Invoice.findOneAndUpdate,findById:Invoice.findById,create:Invoice.create,updateOne:Invoice.updateOne};
 const invoice={_id:'invoice-1',bingoId:'bingo',openKey:'bingo',accountId:'55',amountCents:4990,createdAt:new Date(Date.now()-5*60000),expiresAt:new Date(Date.now()+26*60000),save:async()=>{}};
 let updates=0,lookups=0;const posts=[];
 Invoice.findOne=async()=>invoice;
 Invoice.findOneAndUpdate=async(q,u)=>{updates++;if(invoice.requestKey&&!(q.requestRejected===true&&q.requestKey===invoice.requestKey&&invoice.requestRejected))return null;Object.assign(invoice,u.$set);return invoice;};
 Invoice.findById=async()=>invoice;
 Invoice.updateOne=async(q,u)=>{Object.assign(invoice,u.$set);};
 Invoice.create=async()=>assert.fail('must reuse the existing invoice');
 const bingo={id:'bingo',name:'Teste',monthlyCents:4990,suspended:true,dueDate:new Date('2026-12-19')};
 const account={contaId:'55',userId:'55',accessToken:'private',live:true};
 const renewals=createRenewals({Bingo:{updateOne:async()=>{}},Payment:{},Audit:{},gestor:{paraPagamento:async()=>account,paraNovaCobranca:async()=>account},origin:'https://master.test',env:{MERCADOPAGO_API:'orders'},
 fetchImpl:async(url,options)=>{
  if(url.endsWith('/users/me'))return{ok:true,json:async()=>({id:55,site_id:'MLB',tags:[]})};
  if(url.includes('/v1/orders?')){
   lookups++;const u=new URL(url);assert.equal(u.searchParams.get('external_reference'),'invoice-1');
   assert.ok(new Date(u.searchParams.get('end_date'))-new Date(u.searchParams.get('begin_date'))<=30*86400000);
   return lookupError?{ok:false,status:403,json:async()=>({error:'forbidden'})}:{ok:true,json:async()=>({data:rows,paging:{total:String(rows.length)}})};
  }
  if(options.method==='POST'){
   posts.push({key:options.headers['X-Idempotency-Key'],body:JSON.parse(options.body)});
   if(networkOnce&&posts.length===1)throw new TypeError('network error');
   if(rejectOnce&&posts.length===1)return{ok:false,status:400,json:async()=>({error:'bad_request'})};
   if(conflict)return{ok:false,status:409,json:async()=>({errors:[{code:'idempotency_key_already_used'}]})};
  }
  return{ok:true,json:async()=>order('invoice-1',amount)};
 }});
 try{await run({renewals,invoice,bingo,posts,get updates(){return updates;},get lookups(){return lookups;}});}
 finally{for(const [key,value]of Object.entries(originals))Invoice[key]=value;}
}
test('legacy unissued invoice gets a persistent new request key only after an empty provider lookup',()=>fixture(async f=>{
 const result=await f.renewals.renew(f.bingo,'person@example.com');
 assert.equal(result.id,'invoice-1');assert.equal(result.qr,'recovered-qr');assert.equal(f.posts.length,1);assert.equal(f.lookups,1);
 assert.ok(f.invoice.requestKey);assert.equal(f.updates,1);
 assert.equal(f.posts[0].body.external_reference,'invoice-1');assert.equal(f.bingo.suspended,true);
 const again=await f.renewals.renew(f.bingo,'person@example.com');assert.equal(again.id,result.id);assert.equal(f.posts.length,1);
}));
test('an existing remote order is recovered without creating any new charge',()=>fixture(async f=>{
 const result=await f.renewals.renew(f.bingo,'person@example.com');
 assert.equal(result.qr,'recovered-qr');assert.equal(f.invoice.paymentId,id);assert.equal(f.posts.length,0);assert.equal(f.updates,0);assert.equal(f.bingo.suspended,true);
},{rows:[{id,external_reference:'invoice-1'}]}));
test('a lost create response retries the same persisted body and key, even if the form email changes',()=>fixture(async f=>{
 await assert.rejects(f.renewals.renew(f.bingo,'person@example.com'),/network error/);
 const key=f.invoice.requestKey;
 const result=await f.renewals.renew(f.bingo,'changed@example.com');
 assert.equal(result.qr,'recovered-qr');assert.equal(f.invoice.requestKey,key);assert.equal(f.posts.length,2);
 assert.equal(f.posts[0].key,f.posts[1].key);assert.deepEqual(f.posts[0].body,f.posts[1].body);
},{networkOnce:true}));
test('409 does not blindly rotate a durable request key or fabricate payment approval',()=>fixture(async f=>{
 await assert.rejects(f.renewals.renew(f.bingo,'person@example.com'),e=>e.mpHttpStatus===409);
 const key=f.invoice.requestKey;
 await assert.rejects(f.renewals.renew(f.bingo,'person@example.com'),e=>e.mpHttpStatus===409);
 assert.equal(f.invoice.requestKey,key);assert.equal(f.posts[0].key,f.posts[1].key);assert.equal(f.bingo.suspended,true);
},{conflict:true}));
test('a failed provider lookup never creates a replacement charge',()=>fixture(async f=>{
 await assert.rejects(f.renewals.renew(f.bingo,'person@example.com'),e=>e.mpHttpStatus===403);
 assert.equal(f.posts.length,0);assert.equal(f.updates,0);
},{lookupError:true}));
test('ambiguous matches and a wrong reference stop recovery before any new charge',async()=>{
 for(const rows of [[{id,external_reference:'other'}],[{id,external_reference:'invoice-1'},{id:id+'A',external_reference:'invoice-1'}]]){
  await fixture(async f=>{await assert.rejects(f.renewals.renew(f.bingo,'person@example.com'));assert.equal(f.posts.length,0);assert.equal(f.invoice.paymentId,undefined);},{rows});
 }
});
test('a recovered amount mismatch cannot attach a payment or reopen the license',()=>fixture(async f=>{
 await assert.rejects(f.renewals.renew(f.bingo,'person@example.com'),/divergente/);
 assert.equal(f.posts.length,0);assert.equal(f.invoice.paymentId,undefined);assert.equal(f.bingo.suspended,true);
},{rows:[{id,external_reference:'invoice-1'}],amount:'1.00'}));


test('correcting a definitively rejected payload renews the request key only after the provider lookup is empty',()=>fixture(async f=>{
 await assert.rejects(f.renewals.renew(f.bingo,'person@example.com'),e=>e.mpHttpStatus===400);
 const key=f.invoice.requestKey;assert.equal(f.invoice.requestRejected,true);
 const result=await f.renewals.renew(f.bingo,'corrected@example.com');
 assert.equal(result.qr,'recovered-qr');assert.notEqual(f.invoice.requestKey,key);
 assert.notEqual(f.posts[0].key,f.posts[1].key);assert.equal(f.posts[1].body.payer.email,'corrected@example.com');
 assert.equal(f.lookups,2);assert.equal(f.invoice.requestRejected,false);
},{rejectOnce:true}));
