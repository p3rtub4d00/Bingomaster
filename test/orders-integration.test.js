import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import {createApp} from '../server/index.js';
import {createRenewals,validApproval} from '../server/renewals.js';
import {approvedAdPayment} from '../server/network-ads.js';
import pix from '../server/mercadopago-pix.cjs';
const id='ORD01HRYFWNYRE1MR1E60MW3X0T2P';
function order(reference='invoice'){
 return {id,type:'online',user_id:'55',country_code:'BRA',status:'processed',status_detail:'accredited',
 external_reference:reference,total_amount:'49.90',total_paid_amount:'49.90',last_updated_date:'2026-12-17T18:00:00Z',
 transactions:{payments:[{id:'PAY1',status:'processed',status_detail:'accredited',amount:'49.90',paid_amount:'48.50',payment_method:{id:'pix',type:'bank_transfer'}}]}};
}
test('normalized Orders works through the real renewal and advertisement validators',()=>{
 const invoice={_id:'invoice',paymentId:id,amountCents:4990},account={userId:'55'};
 assert.equal(validApproval(pix.normalize(order(),{id:'55'},true),invoice,account),true);
 assert.equal(validApproval(pix.normalize(order(),{id:'55'},false),invoice,account),false);
 assert.equal(validApproval(pix.normalize(order('other'),{id:'55'},true),invoice,account),false);
 const ad={_id:'ad-id',payment_id:id,valor_pago:49.9};
 assert.equal(approvedAdPayment(pix.normalize(order('ad-ad-id'),{id:'55'},true),ad),true);
 assert.equal(approvedAdPayment(pix.normalize(order('ad-other'),{id:'55'},true),ad),false);
});
test('repeated concurrent Orders renewal notifications apply one month and one payment',async()=>{
 const Invoice=mongoose.models.MasterRenewal;
 const original={findOne:Invoice.findOne,findById:Invoice.findById,startSession:mongoose.startSession};
 const invoice={_id:'invoice',paymentId:id,amountCents:4990,bingoId:'bingo',accountId:'55',appliedAt:null,save:async()=>{}};
 const bingo={id:'bingo',dueDate:new Date('2026-12-31T12:00:00Z'),suspended:true,save:async()=>{}};
 let payments=0,audits=0,queue=Promise.resolve();
 const query=()=>({session:async()=>invoice,then:resolve=>Promise.resolve(invoice).then(resolve)});
 Invoice.findOne=async()=>invoice;Invoice.findById=query;
 mongoose.startSession=async()=>({withTransaction:fn=>{const task=queue.then(fn);queue=task.catch(()=>{});return task;},endSession:async()=>{}});
 try{
 const renewals=createRenewals({
  Bingo:{findOne:()=>({session:async()=>bingo})},
  Payment:{create:async()=>{payments++;}},Audit:{create:async()=>{audits++;}},
  gestor:{paraPagamento:async()=>({accessToken:'private',contaId:'55',userId:'55',live:true})},
  origin:'https://master.test',fetchImpl:async url=>({ok:true,json:async()=>url.endsWith('/users/me')?{id:55,site_id:'MLB',tags:[]}:order()})
 });
 await Promise.all(Array.from({length:20},()=>renewals.webhook(id)));
 assert.equal(payments,1);assert.equal(audits,1);assert.equal(bingo.suspended,false);
 assert.equal(bingo.dueDate.toISOString(),'2027-01-31T12:00:00.000Z');assert.ok(invoice.appliedAt);
 }finally{Invoice.findOne=original.findOne;Invoice.findById=original.findById;mongoose.startSession=original.startSession;}
});
test('Master webhook validates signature before DB reads and accepts the singular order topic',async()=>{
 const previous=process.env.MERCADOPAGO_WEBHOOK_SECRET;
 process.env.MERCADOPAGO_WEBHOOK_SECRET='test-webhook-secret';
 const Invoice=mongoose.models.MasterRenewal,Ad=mongoose.models.MasterAdvertisement;
 const originals={invoice:Invoice.findOne,ad:Ad.findOne};
 let reads=0;Invoice.findOne=async()=>{reads++;return null;};Ad.findOne=async()=>{reads++;return null;};
 const app=createApp({password:'strong-test-password',secret:'s'.repeat(32),origin:'https://master.test'});
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 const url='http://127.0.0.1:'+server.address().port+'/api/billing/webhook?data.id='+id;
 const body=JSON.stringify({type:'order',data:{id},status:'approved'});
 const ts=String(Date.now()),requestId='test-request';
 const signature=crypto.createHmac('sha256',process.env.MERCADOPAGO_WEBHOOK_SECRET).update('id:'+id.toLowerCase()+';request-id:'+requestId+';ts:'+ts+';').digest('hex');
 try{
 const invalid=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body});
 assert.equal(invalid.status,401);assert.equal(reads,0);
 const valid=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json','x-request-id':requestId,'x-signature':'ts='+ts+',v1='+signature},body});
 assert.equal(valid.status,200);assert.equal(reads,2);
 }finally{
 await new Promise(r=>server.close(r));Invoice.findOne=originals.invoice;Ad.findOne=originals.ad;
 if(previous===undefined)delete process.env.MERCADOPAGO_WEBHOOK_SECRET;else process.env.MERCADOPAGO_WEBHOOK_SECRET=previous;
 }
});


test('an already paid remote renewal missing its local ID is recovered once without another POST',async()=>{
 const Invoice=mongoose.models.MasterRenewal;
 const originals={findOne:Invoice.findOne,findById:Invoice.findById,startSession:mongoose.startSession};
 const invoice={_id:'invoice',bingoId:'bingo',openKey:'bingo',accountId:'55',amountCents:4990,createdAt:new Date(),expiresAt:new Date(Date.now()+1800000),save:async()=>{}};
 const bingo={id:'bingo',name:'Teste',monthlyCents:4990,suspended:true,dueDate:new Date('2099-12-31T12:00:00Z'),save:async()=>{}};
 let payments=0;
 Invoice.findOne=async()=>invoice;
 Invoice.findById=()=>({session:async()=>invoice,then:resolve=>Promise.resolve(invoice).then(resolve)});
 mongoose.startSession=async()=>({withTransaction:async fn=>fn(),endSession:async()=>{}});
 const account={contaId:'55',userId:'55',accessToken:'private',live:true};
 try{
 const renewals=createRenewals({Bingo:{findOne:()=>({session:async()=>bingo})},Payment:{create:async()=>{payments++;}},Audit:{create:async()=>{}},gestor:{paraPagamento:async()=>account},origin:'https://master.test',env:{MERCADOPAGO_API:'orders'},fetchImpl:async(url,options)=>{
  assert.notEqual(options.method,'POST');
  return{ok:true,json:async()=>url.endsWith('/users/me')?{id:55,site_id:'MLB',tags:[]}:url.includes('/v1/orders?')?{data:[{id,external_reference:'invoice'}],paging:{total:'1'}}:order()};
 }});
 const paid=await renewals.renew(bingo,'person@example.com');assert.equal(paid.paid,true);assert.equal(invoice.paymentId,id);
 const repeated=await renewals.renew(bingo,'person@example.com');assert.equal(repeated.paid,true);assert.equal(payments,1);
 assert.equal(bingo.suspended,false);assert.equal(bingo.dueDate.toISOString(),'2100-01-31T12:00:00.000Z');
 }finally{Invoice.findOne=originals.findOne;Invoice.findById=originals.findById;mongoose.startSession=originals.startSession;}
});
