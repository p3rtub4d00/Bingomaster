import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import {createRenewals} from '../server/renewals.js';
const id='ORD01HRYFWNYRE1MR1E60MW3X0T2P';
for(const mode of ['orders','payments']){
 test(mode+': emits one renewal, preserves invoice on retries and stays suspended until approval',async()=>{
  const Invoice=mongoose.models.MasterRenewal;
  const original={findOne:Invoice.findOne,create:Invoice.create,findOneAndUpdate:Invoice.findOneAndUpdate,findById:Invoice.findById};
  let invoice=null,creates=0;
  const posts=[],bingoWrites=[];
  const expiresAt=new Date(Date.now()+30*60000).toISOString();
  const bingo={id:'bingo',name:'Bingo Teste',monthlyCents:4990,suspended:true,dueDate:new Date('2026-12-19')};
  Invoice.findOne=async()=>invoice;
  Invoice.create=async data=>{creates++;invoice={...data,_id:'invoice-1',save:async()=>{}};return invoice;};
  Invoice.findOneAndUpdate=async(q,u)=>{Object.assign(invoice,u.$set);return invoice;};
  Invoice.findById=async()=>invoice;
  function response(){
   return mode==='orders'?{id,type:'online',user_id:'55',country_code:'BRA',external_reference:'invoice-1',
    status:'action_required',status_detail:'waiting_transfer',total_amount:'49.90',
    transactions:{payments:[{id:'PAY123',amount:'49.90',status:'action_required',status_detail:'waiting_transfer',date_of_expiration:expiresAt,payment_method:{id:'pix',type:'bank_transfer',qr_code:'pix-copy',qr_code_base64:'image'}}]}}:
    {id:'123',status:'pending',transaction_amount:49.9,external_reference:'invoice-1',point_of_interaction:{transaction_data:{qr_code:'pix-copy',qr_code_base64:'image'}}};
  }
  const renewals=createRenewals({
   Bingo:{updateOne:async(q,u)=>bingoWrites.push(u)},Payment:{},Audit:{},
   gestor:{paraNovaCobranca:async()=>({contaId:'55',userId:'55',accessToken:'private',live:true}),paraPagamento:async()=>({contaId:'55',userId:'55',accessToken:'private',live:true})},
   origin:'https://master.test',env:{MERCADOPAGO_API:mode},
   fetchImpl:async(url,options)=>{
    if(url.endsWith('/users/me'))return{ok:true,json:async()=>({id:55,site_id:'MLB',tags:[]})};
    if(options.method==='POST'){
     posts.push({url,body:JSON.parse(options.body)});
     if(mode==='orders'){
      const payment=posts[0].body.transactions.payments[0];
      assert.equal(payment.expiration_time,'PT30M');
      assert.equal(payment.date_of_expiration,undefined);
      assert.equal(posts[0].body.expiration_time,undefined);
     }
    }
    return{ok:true,json:async()=>response()};
   }
  });
  try{
   const [a,b]=await Promise.all([renewals.renew(bingo,'person@example.com'),renewals.renew(bingo,'person@example.com')]);
   assert.equal(a.id,b.id);assert.equal(a.qr,'pix-copy');assert.equal(creates,1);assert.equal(posts.length,1);
   const again=await renewals.renew(bingo,'person@example.com');
   assert.equal(again.id,a.id);assert.equal(posts.length,1);assert.equal(bingo.suspended,true);assert.equal(again.paid,false);
   if(mode==='orders'){
    assert.equal(posts[0].url,'https://api.mercadopago.com/v1/orders');
    assert.equal(a.expiresAt.toISOString(),expiresAt);
    assert.equal(posts[0].body.total_amount,'49.90');
   }else{
    assert.equal(posts[0].url,'https://api.mercadopago.com/v1/payments');
    assert.ok(posts[0].body.date_of_expiration);
    assert.equal(posts[0].body.expiration_time,undefined);
   }
   assert.deepEqual(bingoWrites,[{$set:{billingEmail:'person@example.com'}}]);
  }finally{Invoice.findOne=original.findOne;Invoice.create=original.create;Invoice.findOneAndUpdate=original.findOneAndUpdate;Invoice.findById=original.findById;}
 });
}

