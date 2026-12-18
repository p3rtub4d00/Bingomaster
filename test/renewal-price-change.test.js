import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import {createRenewals} from '../server/renewals.js';
const oldId='ORD01HRYFWNYRE1MR1E60MW3X0T2P',newId='ORD01HRYFWNYRE1MR1E60MW3X0T2Q';
async function fixture(run,{paid=false,racePaid=false,cancelFails=false,cancelDelay=0,draft=false,uncertain=false,canceled=false}={}){
 const Invoice=mongoose.models.MasterRenewal;
 const names=['findOne','findById','findOneAndUpdate','create','updateOne'];
 const originals=Object.fromEntries(names.map(n=>[n,Invoice[n]])),originalSession=mongoose.startSession;
 const docs=new Map();
 const old={_id:'invoice-old',bingoId:'bingo',openKey:'bingo',amountCents:250,accountId:'55',createdAt:new Date(),expiresAt:new Date(Date.now()+1800000),...(!draft?{paymentId:oldId,qr:'old-qr'}:{}),...(uncertain?{requestKey:'unknown-request',requestBody:{external_reference:'invoice-old',transaction_amount:2.5}}:{}),save:async()=>{}};
 docs.set(old._id,old);
 const bingo={id:'bingo',name:'Teste',monthlyCents:100,dueDate:new Date('2099-12-31T12:00:00Z'),suspended:true,save:async()=>{}};
 const posts=[],cancelKeys=[],payments=[];let cancelCount=0,created=0,oldStatus=paid?'processed':canceled?'canceled':'action_required';
 Invoice.findOne=async()=>[...docs.values()].find(x=>x.openKey==='bingo')||null;
 Invoice.findById=id=>({session:async()=>docs.get(String(id)),then:resolve=>Promise.resolve(docs.get(String(id))).then(resolve)});
 Invoice.findOneAndUpdate=async(q,u)=>{
  const doc=docs.get(String(q._id));if(!doc||doc.paymentId)return null;
  Object.assign(doc,u.$set);for(const k of Object.keys(u.$unset||{}))delete doc[k];return doc;
 };
 Invoice.create=async data=>{
  assert.equal([...docs.values()].some(x=>x.openKey==='bingo'),false);
  created++;const doc={...data,_id:'invoice-new',createdAt:new Date(),save:async()=>{}};docs.set(doc._id,doc);return doc;
 };
 Invoice.updateOne=async(q,u)=>{
  const doc=docs.get(String(q._id));
  if(!doc||doc.appliedAt)return{matchedCount:0};
  Object.assign(doc,u.$set);for(const k of Object.keys(u.$unset||{}))delete doc[k];return{matchedCount:1};
 };
 mongoose.startSession=async()=>({withTransaction:async fn=>fn(),endSession:async()=>{}});
 function response(id,reference,amount,status){
  return{id,type:'online',country_code:'BRA',user_id:'55',external_reference:reference,total_amount:amount,total_paid_amount:status==='processed'?amount:'0',status,status_detail:status==='processed'?'accredited':status==='canceled'?'canceled':'waiting_transfer',last_updated_date:new Date().toISOString(),
   transactions:{payments:[{amount,paid_amount:status==='processed'?amount:'0',status,status_detail:status==='processed'?'accredited':status==='canceled'?'canceled':'waiting_transfer',date_of_expiration:new Date(Date.now()+1800000).toISOString(),payment_method:{id:'pix',type:'bank_transfer',qr_code:id===oldId?'old-qr':'new-qr',qr_code_base64:'image'}}]}};
 }
 const account={contaId:'55',userId:'55',accessToken:'private',live:true};
 const renewals=createRenewals({Bingo:{findOne:()=>({session:async()=>bingo}),updateOne:async()=>{}},Payment:{create:async rows=>payments.push(...rows)},Audit:{create:async()=>{}},gestor:{paraPagamento:async()=>account,paraNovaCobranca:async()=>account},origin:'https://master.test',env:{MERCADOPAGO_API:'orders'},
 fetchImpl:async(url,options)=>{
  if(url.endsWith('/users/me'))return{ok:true,json:async()=>({id:55,site_id:'MLB',tags:[]})};
  if(url.includes('/v1/orders?'))return{ok:true,json:async()=>({data:[],paging:{total:'0'}})};
  if(url.endsWith('/cancel')){
   cancelCount++;cancelKeys.push(options.headers['X-Idempotency-Key']);assert.equal(options.method,'POST');assert.equal(options.body,undefined);
   if(racePaid){oldStatus='processed';return{ok:false,status:409,json:async()=>({error:'invalid_status'})};}
   if(cancelFails)return{ok:false,status:500,json:async()=>({error:'internal_error'})};
   if(cancelCount>cancelDelay)oldStatus='canceled';
   return{ok:true,json:async()=>({id:oldId,status:oldStatus})};
  }
  if(options.method==='POST'){
   assert.ok(draft||oldStatus==='canceled','new charge cannot precede confirmed cancellation');
   const body=JSON.parse(options.body);posts.push(body);
   return{ok:true,json:async()=>response(newId,body.external_reference,body.total_amount,'action_required')};
  }
  if(url.endsWith('/'+oldId))return{ok:true,json:async()=>response(oldId,'invoice-old','2.50',oldStatus)};
  const active=docs.get(draft?'invoice-old':'invoice-new');
  return{ok:true,json:async()=>response(newId,active._id,'1.00','action_required')};
 }});
 try{await run({renewals,bingo,old,docs,posts,payments,cancelKeys,get cancelCount(){return cancelCount;},get created(){return created;}});}
 finally{for(const [n,v]of Object.entries(originals))Invoice[n]=v;mongoose.startSession=originalSession;}
}
test('price change cancels the old unpaid Pix before issuing R$1 and preserves the old snapshot',()=>fixture(async f=>{
 const results=await Promise.all(Array.from({length:5},()=>f.renewals.renew(f.bingo,'person@example.com')));
 assert.equal(f.cancelCount,1);assert.equal(f.created,1);assert.equal(f.posts.length,1);
 assert.equal(results[0].amountCents,100);assert.equal(results[0].qr,'new-qr');assert.equal(f.posts[0].total_amount,'1.00');
 assert.equal(f.old.amountCents,250);assert.ok(f.old.replacedAt);assert.equal(f.old.replacementAmountCents,100);assert.equal(f.old.openKey,undefined);
 const again=await f.renewals.renew(f.bingo,'person@example.com');assert.equal(again.id,results[0].id);assert.equal(f.posts.length,1);
 assert.equal(f.payments.length,0);assert.equal(f.bingo.suspended,true);
}));
test('failed cancellation cannot release the old invoice or create another Pix',()=>fixture(async f=>{
 await assert.rejects(f.renewals.renew(f.bingo,'person@example.com'),e=>e.mpHttpStatus===500);
 assert.equal(f.posts.length,0);assert.equal(f.created,0);assert.equal(f.old.openKey,'bingo');assert.equal(f.old.amountCents,250);
},{cancelFails:true}));
test('pending cancellation is retried with the same key and no replacement until confirmed',()=>fixture(async f=>{
 await assert.rejects(f.renewals.renew(f.bingo,'person@example.com'),/ainda não confirmado/);
 assert.equal(f.posts.length,0);assert.equal(f.old.openKey,'bingo');
 const result=await f.renewals.renew(f.bingo,'person@example.com');
 assert.equal(result.amountCents,100);assert.equal(f.cancelKeys[0],f.cancelKeys[1]);assert.equal(f.posts.length,1);
},{cancelDelay:1}));
test('a payment approved before repricing is reconciled at its original price without cancellation',()=>fixture(async f=>{
 const result=await f.renewals.renew(f.bingo,'person@example.com');
 assert.equal(result.paid,true);assert.equal(result.amountCents,250);assert.equal(f.cancelCount,0);assert.equal(f.posts.length,0);
 assert.equal(f.payments.length,1);assert.equal(f.payments[0].amountCents,250);assert.equal(f.bingo.suspended,false);
},{paid:true}));
test('payment winning the cancel race is reconciled without issuing a second charge',()=>fixture(async f=>{
 const result=await f.renewals.renew(f.bingo,'person@example.com');
 assert.equal(result.paid,true);assert.equal(result.amountCents,250);assert.equal(f.cancelCount,1);assert.equal(f.posts.length,0);
 assert.equal(f.payments.length,1);assert.equal(f.payments[0].amountCents,250);assert.equal(f.old.amountCents,250);
},{racePaid:true}));
test('an unissued draft takes the edited monthly price only after an empty remote lookup',()=>fixture(async f=>{
 const result=await f.renewals.renew(f.bingo,'person@example.com');
 assert.equal(result.amountCents,100);assert.equal(f.cancelCount,0);assert.equal(f.created,0);assert.equal(f.posts[0].total_amount,'1.00');
},{draft:true}));
test('an uncertain draft request is not repriced or reissued after an empty lookup',()=>fixture(async f=>{
 await assert.rejects(f.renewals.renew(f.bingo,'person@example.com'),/precisa ser conciliada/);
 assert.equal(f.posts.length,0);assert.equal(f.old.amountCents,250);assert.equal(f.old.requestKey,'unknown-request');
},{draft:true,uncertain:true}));


test('a cancellation already completed remotely is reused without another cancel request',()=>fixture(async f=>{
 const result=await f.renewals.renew(f.bingo,'person@example.com');assert.equal(result.amountCents,100);
 assert.equal(f.cancelCount,0);assert.equal(f.posts.length,1);assert.equal(f.old.amountCents,250);
},{canceled:true}));
