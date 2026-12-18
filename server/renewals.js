import pix from './mercadopago-pix.cjs';
import mongoose from 'mongoose';
import crypto from 'node:crypto';
export function renewalDueDate(dueDate,now=new Date()){
 const base=new Date(Math.max(new Date(dueDate).getTime(),now.getTime()));
 const year=base.getUTCFullYear(),month=base.getUTCMonth()+1,day=base.getUTCDate();
 return new Date(Date.UTC(year,month,Math.min(day,new Date(Date.UTC(year,month+1,0)).getUTCDate()),12));
}
export function validApproval(payment,invoice,account){
 return payment.status==='approved'&&payment.currency_id==='BRL'&&payment.payment_method_id==='pix'&&payment.live_mode===true&&String(payment.id)===String(invoice.paymentId)&&payment.external_reference===String(invoice._id)&&Math.round(Number(payment.transaction_amount)*100)===invoice.amountCents&&(!account.userId||String(payment.collector_id)===account.userId);
}
const Invoice=mongoose.models.MasterRenewal||mongoose.model('MasterRenewal',new mongoose.Schema({bingoId:String,openKey:{type:String,index:{unique:true,partialFilterExpression:{openKey:{$type:'string'}}}},amountCents:Number,accountId:String,requestKey:String,requestRejected:Boolean,requestBody:mongoose.Schema.Types.Mixed,paymentId:{type:String,index:true},qr:String,qrImage:String,expiresAt:Date,appliedAt:Date,dueDate:Date,replacedAt:Date,replacementAmountCents:Number},{timestamps:true}));
const failure=(message,statusCode=503)=>Object.assign(new Error(message),{statusCode});
export function createRenewals({Bingo,Payment,Audit,gestor,origin,fetchImpl=globalThis.fetch,env=process.env}){
 const busy=new Map(),checking=new Map();
 async function mp(account,path,body,key){const client=pix.createPixClient({context:account,fetchImpl,env});return body?client.create({body,idempotencyKey:key}):client.get({id:decodeURIComponent(path.slice(1))});}
 function remember(invoice,payment){
  if(payment.external_reference!==String(invoice._id)||Math.round(Number(payment.transaction_amount)*100)!==invoice.amountCents)throw failure('Cobrança de renovação divergente. Confira no Mercado Pago.');
  invoice.paymentId=String(payment.id);
  const qr=payment.point_of_interaction?.transaction_data;
  if(qr?.qr_code){invoice.qr=qr.qr_code;invoice.qrImage=qr.qr_code_base64;}
  const expiry=new Date(payment.date_of_expiration);
  if(Number.isFinite(expiry.getTime()))invoice.expiresAt=expiry;
 }
 async function recover(invoice){
  const account=await gestor.paraPagamento({mp_conta_id:invoice.accountId});
  const client=pix.createPixClient({context:account,fetchImpl,env});
  const from=new Date(new Date(invoice.createdAt||new Date(invoice.expiresAt).getTime()-31*60000).getTime()-60000);
  const payment=await client.findByReference({reference:String(invoice._id),from});
  if(payment){remember(invoice,payment);await invoice.save();}
 }
 async function reconcile(invoice){
  if(!invoice?.paymentId||invoice.appliedAt)return invoice;
  const account=await gestor.paraPagamento({mp_conta_id:invoice.accountId});
  const payment=await mp(account,'/'+encodeURIComponent(invoice.paymentId));
  if(!validApproval(payment,invoice,account)){
   if(env.MERCADOPAGO_API==='orders'&&payment.point_of_interaction?.transaction_data?.qr_code){remember(invoice,payment);await invoice.save();}
   return invoice;
  }
  const session=await mongoose.startSession();
  try{await session.withTransaction(async()=>{
   const current=await Invoice.findById(invoice._id).session(session);if(current.appliedAt)return;
   const b=await Bingo.findOne({_id:current.bingoId,deletedAt:null}).session(session);if(!b)return;
   b.dueDate=renewalDueDate(b.dueDate);b.suspended=false;b.temporaryUnlockUntil=null;await b.save({session});
   current.appliedAt=new Date();current.dueDate=b.dueDate;current.openKey=undefined;await current.save({session});
   await Payment.create([{bingoId:b.id,amountCents:current.amountCents,reference:'Pix de renovação Mercado Pago #'+current.paymentId,paidAt:new Date(payment.date_approved)}],{session});
   await Audit.create([{action:'renewal_paid',bingoId:b.id,details:{paymentId:current.paymentId,amountCents:current.amountCents,dueDate:b.dueDate}}],{session});
  });}finally{await session.endSession();}
  return Invoice.findById(invoice._id);
 }
 async function replaceIssued(invoice,newAmount){
  const account=await gestor.paraPagamento({mp_conta_id:invoice.accountId});
  const client=pix.createPixClient({context:account,fetchImpl,env});
  const payment=await client.cancel({id:invoice.paymentId,reference:String(invoice._id),amountCents:invoice.amountCents});
  if(payment.status==='approved'){
   const settled=await reconcile(invoice);
   if(settled.appliedAt)return settled;
   throw failure('O pagamento anterior está sendo conciliado. Aguarde antes de emitir outro Pix.');
  }
  if(payment.status!=='cancelled')throw failure('O Pix anterior precisa ser cancelado antes de emitir o novo valor.');
  const released=await Invoice.updateOne({_id:invoice._id,paymentId:invoice.paymentId,appliedAt:null},{$unset:{openKey:1},$set:{replacedAt:new Date(),replacementAmountCents:newAmount}});
  if(released.matchedCount!==1){
   const current=await Invoice.findById(invoice._id);
   if(current?.appliedAt)return current;
   throw failure('A cobrança mudou durante a atualização. Atualize o painel.');
  }
  return null;
 }
 async function check(bingoId){const now=Date.now();if((checking.get(bingoId)||0)>now)return;checking.set(bingoId,now+15000);const invoice=await Invoice.findOne({bingoId,appliedAt:null,paymentId:{$exists:true}}).sort({createdAt:-1});if(invoice)await reconcile(invoice);}
 async function renew(bingo,email){
  if(busy.has(bingo.id))return busy.get(bingo.id);
  const task=(async()=>{
   if(!Number.isSafeInteger(bingo.monthlyCents)||bingo.monthlyCents<=0)throw failure('Defina uma mensalidade maior que zero no cadastro do bingo no Master.',409);
   if(typeof email!=='string'||email.length>180||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw failure('Informe o e-mail do responsável para emitir o Pix.',400);
   let invoice=await Invoice.findOne({openKey:bingo.id});
   if(invoice&&!invoice.paymentId&&env.MERCADOPAGO_API==='orders')await recover(invoice);
   if(invoice&&!invoice.paymentId&&invoice.expiresAt<=new Date()){await Invoice.updateOne({_id:invoice._id},{$unset:{openKey:1}});invoice=null;}
   if(invoice?.paymentId){
    invoice=await reconcile(invoice);if(invoice.appliedAt)return publicInvoice(invoice);
    if(invoice.amountCents!==bingo.monthlyCents){
     if(env.MERCADOPAGO_API!=='orders')throw failure('O Pix anterior mantém o valor original até expirar ou ser conciliado.');
     const settled=await replaceIssued(invoice,bingo.monthlyCents);if(settled)return publicInvoice(settled);
     invoice=null;
    }else if(invoice.expiresAt>new Date())return publicInvoice(invoice);
    else{await Invoice.updateOne({_id:invoice._id},{$unset:{openKey:1}});invoice=null;}
   }
   if(invoice&&!invoice.paymentId&&invoice.amountCents!==bingo.monthlyCents){
    if(env.MERCADOPAGO_API!=='orders'||(invoice.requestKey&&!invoice.requestRejected))throw failure('A emissão anterior precisa ser conciliada antes de atualizar o valor.');
    const changed=await Invoice.findOneAndUpdate({_id:invoice._id,amountCents:invoice.amountCents,paymentId:{$exists:false},...(invoice.requestKey?{requestKey:invoice.requestKey,requestRejected:true}:{requestKey:{$exists:false}})},{$set:{amountCents:bingo.monthlyCents,expiresAt:new Date(Date.now()+31*60000)},$unset:{requestKey:1,requestBody:1,requestRejected:1}},{new:true});
    if(!changed)throw failure('A emissão mudou durante a atualização. Atualize o painel.');
    invoice=changed;
   }
   const account=invoice?await gestor.paraPagamento({mp_conta_id:invoice.accountId}):await gestor.paraNovaCobranca();
   if(!invoice){try{invoice=await Invoice.create({bingoId:bingo.id,openKey:bingo.id,amountCents:bingo.monthlyCents,accountId:account.contaId,expiresAt:new Date(Date.now()+31*60000)});}catch(e){if(e.code===11000)throw failure('Já existe uma emissão em andamento. Tente novamente.',409);throw e;}}
   const body={transaction_amount:invoice.amountCents/100,description:'Mensalidade BingoOn — '+bingo.name,payment_method_id:'pix',external_reference:String(invoice._id),payer:{email},...(env.MERCADOPAGO_API==='orders'?{expiration_time:'PT30M'}:{date_of_expiration:invoice.expiresAt.toISOString()}),notification_url:origin+'/api/billing/webhook'};
   if(env.MERCADOPAGO_API==='orders'&&(!invoice.requestKey||(invoice.requestRejected&&JSON.stringify(invoice.requestBody)!==JSON.stringify(body)))){
    const prepared=await Invoice.findOneAndUpdate({_id:invoice._id,...(invoice.requestKey?{requestKey:invoice.requestKey,requestRejected:true}:{requestKey:{$exists:false}}),paymentId:{$exists:false}},{$set:{requestKey:crypto.randomUUID(),requestBody:body,requestRejected:false}},{new:true});
    invoice=prepared||await Invoice.findById(invoice._id);
    if(!invoice)throw failure('Emissão indisponível. Atualize e tente novamente.');
   }
   if(invoice.paymentId){invoice=await reconcile(invoice);return publicInvoice(invoice);}
   if(env.MERCADOPAGO_API==='orders'&&(!invoice.requestKey||!invoice.requestBody||invoice.requestBody.external_reference!==String(invoice._id)))throw failure('Dados da emissão inconsistentes. Confira esta cobrança antes de emitir outro Pix.');
   let result;
   try{result=await mp(account,'',env.MERCADOPAGO_API==='orders'?invoice.requestBody:body,env.MERCADOPAGO_API==='orders'?invoice.requestKey:String(invoice._id));}
   catch(e){
    if(env.MERCADOPAGO_API==='orders'&&e.mpHttpStatus===400)await Invoice.updateOne({_id:invoice._id,requestKey:invoice.requestKey,paymentId:{$exists:false}},{$set:{requestRejected:true}});
    throw e;
   }
   if(!result.id||!result.point_of_interaction?.transaction_data?.qr_code)throw failure('Mercado Pago não retornou o QR Code. Tente novamente.');
   await Bingo.updateOne({_id:bingo.id},{$set:{billingEmail:email}});
   remember(invoice,result);await invoice.save();
   return publicInvoice(invoice);
  })();busy.set(bingo.id,task);try{return await task;}finally{busy.delete(bingo.id);}
 }
 function publicInvoice(i){if(!i.appliedAt&&!i.qr)throw failure('Pix ainda em processamento. Aguarde e atualize esta cobrança.');return {id:String(i._id),amountCents:i.amountCents,qr:i.qr,qrImage:i.qrImage,expiresAt:i.expiresAt,paid:Boolean(i.appliedAt),dueDate:i.dueDate};}
 async function webhook(paymentId){if(!pix.validId(paymentId))return;const invoice=await Invoice.findOne({paymentId:String(paymentId),appliedAt:null});if(invoice)await reconcile(invoice);}
 return {renew,check,webhook};
}

