import pix from './mercadopago-pix.cjs';
import mongoose from 'mongoose';
export function renewalDueDate(dueDate,now=new Date()){
 const base=new Date(Math.max(new Date(dueDate).getTime(),now.getTime()));
 const year=base.getUTCFullYear(),month=base.getUTCMonth()+1,day=base.getUTCDate();
 return new Date(Date.UTC(year,month,Math.min(day,new Date(Date.UTC(year,month+1,0)).getUTCDate()),12));
}
export function validApproval(payment,invoice,account){
 return payment.status==='approved'&&payment.currency_id==='BRL'&&payment.payment_method_id==='pix'&&payment.live_mode===true&&String(payment.id)===String(invoice.paymentId)&&payment.external_reference===String(invoice._id)&&Math.round(Number(payment.transaction_amount)*100)===invoice.amountCents&&(!account.userId||String(payment.collector_id)===account.userId);
}
const Invoice=mongoose.models.MasterRenewal||mongoose.model('MasterRenewal',new mongoose.Schema({bingoId:String,openKey:{type:String,index:{unique:true,partialFilterExpression:{openKey:{$type:'string'}}}},amountCents:Number,accountId:String,paymentId:{type:String,index:true},qr:String,qrImage:String,expiresAt:Date,appliedAt:Date,dueDate:Date},{timestamps:true}));
const failure=(message,statusCode=503)=>Object.assign(new Error(message),{statusCode});
export function createRenewals({Bingo,Payment,Audit,gestor,origin,fetchImpl=globalThis.fetch,env=process.env}){
 const busy=new Map(),checking=new Map();
 async function mp(account,path,body){const client=pix.createPixClient({context:account,fetchImpl,env});return body?client.create({body}):client.get({id:decodeURIComponent(path.slice(1))});}
 async function reconcile(invoice){
  if(!invoice?.paymentId||invoice.appliedAt)return invoice;
  const account=await gestor.paraPagamento({mp_conta_id:invoice.accountId});
  const payment=await mp(account,'/'+encodeURIComponent(invoice.paymentId));
  if(!validApproval(payment,invoice,account))return invoice;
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
 async function check(bingoId){const now=Date.now();if((checking.get(bingoId)||0)>now)return;checking.set(bingoId,now+15000);const invoice=await Invoice.findOne({bingoId,appliedAt:null,paymentId:{$exists:true}}).sort({createdAt:-1});if(invoice)await reconcile(invoice);}
 async function renew(bingo,email){
  if(busy.has(bingo.id))return busy.get(bingo.id);
  const task=(async()=>{
   if(!Number.isSafeInteger(bingo.monthlyCents)||bingo.monthlyCents<=0)throw failure('Defina uma mensalidade maior que zero no cadastro do bingo no Master.',409);
   if(typeof email!=='string'||email.length>180||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw failure('Informe o e-mail do responsável para emitir o Pix.',400);
   let invoice=await Invoice.findOne({openKey:bingo.id});
   if(invoice&&!invoice.paymentId&&invoice.expiresAt<=new Date()){await Invoice.updateOne({_id:invoice._id},{$unset:{openKey:1}});invoice=null;}
   if(invoice?.paymentId){invoice=await reconcile(invoice);if(invoice.appliedAt)return publicInvoice(invoice);if(invoice.expiresAt>new Date())return publicInvoice(invoice);await Invoice.updateOne({_id:invoice._id},{$unset:{openKey:1}});invoice=null;}
   const account=invoice?await gestor.paraPagamento({mp_conta_id:invoice.accountId}):await gestor.paraNovaCobranca();
   if(!invoice){try{invoice=await Invoice.create({bingoId:bingo.id,openKey:bingo.id,amountCents:bingo.monthlyCents,accountId:account.contaId,expiresAt:new Date(Date.now()+31*60000)});}catch(e){if(e.code===11000)throw failure('Já existe uma emissão em andamento. Tente novamente.',409);throw e;}}
   const result=await mp(account,'',{transaction_amount:invoice.amountCents/100,description:'Mensalidade BingoOn — '+bingo.name,payment_method_id:'pix',external_reference:String(invoice._id),payer:{email},...(env.MERCADOPAGO_API==='orders'?{expiration_time:'PT30M'}:{date_of_expiration:invoice.expiresAt.toISOString()}),notification_url:origin+'/api/billing/webhook'},String(invoice._id));
   if(!result.id||!result.point_of_interaction?.transaction_data?.qr_code)throw failure('Mercado Pago não retornou o QR Code. Tente novamente.');
   await Bingo.updateOne({_id:bingo.id},{$set:{billingEmail:email}});
   const providerExpiry=new Date(result.date_of_expiration);
   if(env.MERCADOPAGO_API==='orders'&&Number.isFinite(providerExpiry.getTime())&&providerExpiry>new Date())invoice.expiresAt=providerExpiry;
   invoice.paymentId=String(result.id);invoice.qr=result.point_of_interaction.transaction_data.qr_code;invoice.qrImage=result.point_of_interaction.transaction_data.qr_code_base64;await invoice.save();
   return publicInvoice(invoice);
  })();busy.set(bingo.id,task);try{return await task;}finally{busy.delete(bingo.id);}
 }
 function publicInvoice(i){return {id:String(i._id),amountCents:i.amountCents,qr:i.qr,qrImage:i.qrImage,expiresAt:i.expiresAt,paid:Boolean(i.appliedAt),dueDate:i.dueDate};}
 async function webhook(paymentId){if(!pix.validId(paymentId))return;const invoice=await Invoice.findOne({paymentId:String(paymentId),appliedAt:null});if(invoice)await reconcile(invoice);}
 return {renew,check,webhook};
}

