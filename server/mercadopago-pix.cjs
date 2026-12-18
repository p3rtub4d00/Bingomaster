// Pix Orders adapter. Numeric historical payment IDs continue to use Payments GET.
// Reference: https://www.mercadopago.com.br/developers/pt/docs/checkout-api-orders/resources/migrate-payments-to-orders
const {randomUUID,createHash}=require('node:crypto');
const isOrder=id=>/^ORD[A-Z0-9]{10,60}$/.test(String(id));
const validId=id=>isOrder(id)||/^\d{1,30}$/.test(String(id));
const fail=message=>Object.assign(new Error(message),{status:503,statusCode:503});
function cents(value){
 if(!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(String(value)))throw fail('Valor Pix inválido.');
 const n=Math.round(Number(value)*100);
 if(!Number.isSafeInteger(n)||n<=0)throw fail('Valor Pix inválido.');
 return n;
}
function orderBody(body,now=Date.now()){
 if(body.payment_method_id!=='pix'||body.application_fee!=null)throw fail('Orders aceita somente Pix sem split nesta integração.');
 const reference=String(body.external_reference||randomUUID()).replace(/^ad:/,'ad-');
 if(!/^[A-Za-z0-9_-]{1,64}$/.test(reference))throw fail('Referência externa Orders inválida.');
 const amount=(cents(body.transaction_amount)/100).toFixed(2);
 const payment={amount,payment_method:{id:'pix',type:'bank_transfer'}};
 if(body.expiration_time){
  const duration=/^PT([1-9]\d*)M$/.exec(body.expiration_time);
  if(!duration||Number(duration[1])<30||Number(duration[1])>43200)throw fail('Duração do Pix Orders inválida.');
  payment.expiration_time=body.expiration_time;
 }else if(body.date_of_expiration){
  const seconds=Math.ceil((new Date(body.date_of_expiration).getTime()-now)/1000);
  if(!Number.isFinite(seconds)||seconds<=0||seconds>2592000)throw fail('Data de validade do Pix Orders inválida.');
  // Absolute expiry stays byte-for-byte identical on idempotent retries.
  payment.date_of_expiration=new Date(body.date_of_expiration).toISOString();
 }
 return {type:'online',processing_mode:'automatic',total_amount:amount,
  external_reference:reference,
  description:body.description,payer:body.payer,transactions:{payments:[payment]}};
}
function normalize(order,account,production){
 if(!isOrder(order.id)||order.type!=='online')throw fail('Order inválida.');
 if(order.user_id&&String(order.user_id)!==String(account.id))throw fail('Recebedor da order divergente.');
 if(order.country_code&&order.country_code!=='BRA')throw fail('País da order divergente.');
 const payments=order.transactions?.payments||[];
 if(payments.length>1)throw fail('Order com múltiplos pagamentos não suportada.');
 const p=payments[0],method=p?.payment_method||{};
 let approved=false;
 if(order.status==='processed'&&p?.status==='processed'&&order.status_detail==='accredited'&&p.status_detail==='accredited'){
  approved=Boolean(order.user_id&&order.country_code==='BRA'&&production&&
   method.id==='pix'&&method.type==='bank_transfer'&&
   cents(order.total_amount)===cents(p.amount)&&cents(order.total_paid_amount)===cents(order.total_amount)&&
   !order.transactions?.refunds?.length&&!order.transactions?.chargebacks?.length);
 }
 const status=approved?'approved':({canceled:'cancelled',failed:'rejected',refunded:'refunded',charged_back:'charged_back'}[order.status]||'pending');
 return {id:order.id,status,status_detail:order.status_detail,provider_status:order.status,recipient_verified:Boolean(order.user_id&&String(order.user_id)===String(account.id)),
  external_reference:typeof order.external_reference==='string'?order.external_reference.replace(/^ad-/,'ad:'):order.external_reference,transaction_amount:order.total_amount,payment_method_id:method.id,
  currency_id:order.country_code==='BRA'?'BRL':undefined,live_mode:production===true,
  collector_id:String(account.id),date_approved:approved?order.last_updated_date:undefined,
  date_of_expiration:p?.date_of_expiration,
  point_of_interaction:{transaction_data:{qr_code:method.qr_code||'',qr_code_base64:method.qr_code_base64||'',ticket_url:method.ticket_url||''}}};
}
function createPixClient({context,fetchImpl=globalThis.fetch,env=process.env}){
 async function call(path,body,key,method){
  const response=await fetchImpl('https://api.mercadopago.com'+path,{
   method:method||(body?'POST':'GET'),redirect:'error',signal:AbortSignal.timeout(10000),
   headers:{Authorization:'Bearer '+context.accessToken,'Content-Type':'application/json',...(key?{'X-Idempotency-Key':key}:{})},
   ...(body?{body:JSON.stringify(body)}:{})});
  if(!response.ok){
   let detail;try{detail=await response.json();}catch{}
   const entries=[detail?.error,...(Array.isArray(detail?.errors)?detail.errors.map(x=>x?.code):[]),...(Array.isArray(detail?.cause)?detail.cause.map(x=>x?.code):[])];
   const codes=[...new Set(entries.filter(x=>(typeof x==='string'||typeof x==='number')&&/^[a-zA-Z0-9_.-]{1,80}$/.test(String(x))).map(String))].slice(0,5);
   const error=fail('Mercado Pago recusou a solicitação (HTTP '+response.status+(codes.length?'; '+codes.join(', '):'')+').');
   error.mpHttpStatus=response.status;error.mpCodes=codes;throw error;
  }
  return response.json();
 }
 let identity;
 async function account(){
  if(!identity)identity=call('/users/me').then(a=>{
   if(!a.id||a.site_id!=='MLB'||!Array.isArray(a.tags)||a.tags.includes('test_user')||
     (context.userId&&String(a.id)!==String(context.userId)))throw fail('Conecte uma conta brasileira de produção válida.');
   return a;
  });
  return identity;
 }
 // Direct tokens require an explicit production declaration; OAuth persists live_mode.
 const production=()=>context.live===true||(context.live==null&&env.MERCADOPAGO_ORDERS_PRODUCTION==='true');
 async function readOrder(id){
  const a=await account(),order=await call('/v1/orders/'+encodeURIComponent(id));
  if(String(order.id)!==String(id))throw fail('Order consultada divergente.');
  return normalize(order,a,production());
 }
 return {
  async create({body,idempotencyKey}){
   if(env.MERCADOPAGO_API!=='orders'){
    if(env.MERCADOPAGO_API&&env.MERCADOPAGO_API!=='payments')throw fail('MERCADOPAGO_API inválida.');
    return call('/v1/payments',body,createHash('sha256').update(String(body.external_reference||randomUUID())).digest('hex'));
   }
   if(!production())throw fail('Confirme as credenciais de produção para Orders.');
   const a=await account(),payload=orderBody(body);
   const key=createHash('sha256').update(idempotencyKey||payload.external_reference).digest('hex');
   let order=await call('/v1/orders',payload,key);
   if(!isOrder(order.id))throw fail('Mercado Pago não retornou o ID da order.');
   const createdId=order.id;
   // Orders may create the transaction asynchronously. Do not approve from a create response.
   for(let n=0;n<5&&!order.transactions?.payments?.[0]?.payment_method?.qr_code;n++){
    await new Promise(r=>setTimeout(r,300));
    const updated=await call('/v1/orders/'+encodeURIComponent(createdId));
    if(String(updated.id)!==String(createdId))throw fail('Order consultada divergente.');
    order=updated;
   }
   const result=normalize(order,a,production());
   if(!result.point_of_interaction.transaction_data.qr_code){
    const error=fail('Pix ainda em processamento. Aguarde e tente novamente com a mesma referência.');
    error.orderId=createdId;throw error;
   }
   result.status='pending';return result;
  },
  async cancel({id,reference,amountCents}){
   if(!isOrder(id)||!production())throw fail('A cobrança anterior precisa ser conciliada antes de alterar o valor.');
   function verify(p){if(!p.recipient_verified||p.currency_id!=='BRL'||p.payment_method_id!=='pix'||p.external_reference!==String(reference)||cents(p.transaction_amount)!==amountCents)throw fail('Cobrança anterior divergente. Cancelamento não realizado.');}
   const current=await readOrder(id);verify(current);
   if(current.status==='approved'||current.status==='cancelled')return current;
   if(!['created','action_required'].includes(current.provider_status))throw fail('A cobrança anterior está em processamento. Aguarde a confirmação antes de alterar o valor.');
   let cancellationError;
   try{await call('/v1/orders/'+encodeURIComponent(id)+'/cancel',undefined,createHash('sha256').update('cancel:'+id).digest('hex'),'POST');}catch(e){cancellationError=e;}
   const updated=await readOrder(id);verify(updated);
   if(updated.status==='approved'||updated.status==='cancelled')return updated;
   if(cancellationError)throw cancellationError;
   throw fail('Cancelamento do Pix anterior ainda não confirmado. Aguarde e atualize esta cobrança.');
  },
  async findByReference({reference,from}){
   if(!production())throw fail('Confirme as credenciais de produção para Orders.');
   if(!/^[A-Za-z0-9_-]{1,64}$/.test(String(reference)))throw fail('Referência de recuperação inválida.');
   const begin=new Date(from),end=new Date();
   if(!Number.isFinite(begin.getTime())||begin>end||end-begin>30*86400000)throw fail('A emissão antiga precisa de conciliação antes de emitir outro Pix.');
   await account();
   const query=new URLSearchParams({external_reference:String(reference),begin_date:begin.toISOString(),end_date:end.toISOString(),type:'online',page:'1',page_size:'100'});
   const result=await call('/v1/orders?'+query);
   if(!Array.isArray(result.data)||result.data.length>1||Number(result.paging?.total)>1)throw fail('Não foi possível identificar uma única cobrança anterior. Confira no Mercado Pago.');
   if(!result.data.length)return null;
   const row=result.data[0];
   if(!isOrder(row.id)||row.external_reference!==String(reference))throw fail('Cobrança encontrada com referência divergente.');
   const payment=await readOrder(row.id);
   if(payment.external_reference!==String(reference))throw fail('Referência da cobrança consultada divergente.');
   return payment;
  },
  async get({id}){
   if(!validId(id))throw fail('Identificador de pagamento inválido.');
   return isOrder(id)?readOrder(id):call('/v1/payments/'+encodeURIComponent(id));
  }
 };
}
module.exports={createPixClient,orderBody,normalize,isOrder,validId};

