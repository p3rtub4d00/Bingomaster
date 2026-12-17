import mongoose from 'mongoose';
import crypto from 'node:crypto';
import * as webpush from 'web-push';
import mpOAuth from './mercadopago-oauth.cjs';
const model=(name,schema)=>mongoose.models[name]||mongoose.model(name,new mongoose.Schema(schema,{timestamps:true}));
const Notice=model('MasterNotification',{key:{type:String,unique:true},kind:String,title:String,message:String,url:String,readAt:Date,createdAt:{type:Date,default:Date.now,expires:90*86400}});
const Device=model('MasterPushDevice',{hash:{type:String,unique:true},sealed:String,label:String,lastSeenAt:{type:Date,default:Date.now,expires:90*86400}});
const Delivery=model('MasterPushDelivery',{key:{type:String,unique:true},noticeId:String,deviceId:String,status:{type:String,default:'pending'},attempts:{type:Number,default:0},nextAt:{type:Date,default:Date.now},leaseUntil:Date,createdAt:{type:Date,default:Date.now,expires:7*86400}});
const Settings=model('MasterNotificationSettings',{_id:String,startedAt:Date});
const digest=s=>crypto.createHash('sha256').update(s).digest('hex');
export function safeNoticeUrl(value){return ['/', '/#payments','/publicidade.html#ads-list'].includes(value)?value:'/';}
export function validateSubscription(s){
 if(!s||typeof s.endpoint!=='string'||s.endpoint.length>4096)throw Error('Inscrição inválida.');
 const u=new URL(s.endpoint),host=u.hostname;
 const allowed=host==='fcm.googleapis.com'||host==='push.services.mozilla.com'||host.endsWith('.push.services.mozilla.com')||host==='web.push.apple.com'||host.endsWith('.push.apple.com')||host.endsWith('.notify.windows.com');
 if(u.protocol!=='https:'||u.username||u.password||u.hash||(u.port&&u.port!=='443')||!allowed)throw Error('Serviço de push não permitido.');
 for(const [name,size]of [['p256dh',65],['auth',16]])if(typeof s.keys?.[name]!=='string'||!/^[A-Za-z0-9_-]+={0,2}$/.test(s.keys[name])||Buffer.from(s.keys[name],'base64url').length!==size)throw Error('Chaves de inscrição inválidas.');
 return {endpoint:u.href,keys:{p256dh:s.keys.p256dh,auth:s.keys.auth}};
}
export function dueReminder(b,now=new Date()){
 if(!Number.isFinite(new Date(b.dueDate).getTime()))return null;
 const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Porto_Velho'}).format(now),due=new Date(b.dueDate).toISOString().slice(0,10);
 const days=Math.round((Date.parse(due+'T12:00:00Z')-Date.parse(today+'T12:00:00Z'))/86400000);
 const stage=days<0?'expired':days===0?'today':days===1?'one':days<=3?'three':null;if(!stage)return null;
 return {key:`due:${b._id}:${due}:${stage}`,kind:'license',title:days<0?'Licença vencida':'Vencimento de licença',message:`${b.name}: ${days<0?'licença vencida':days===0?'vence hoje':'vence em '+days+' dia(s)'}.`,url:'/'};
}
export function pushMessage(notice){return {title:'Bingo Master',body:notice.kind==='campaign'?'Há uma campanha aguardando aprovação.':notice.kind==='payment'?'Um pagamento foi confirmado.':notice.kind==='test'?'Notificações deste aparelho funcionando.':'Há um aviso de licença para conferir.',url:safeNoticeUrl(notice.url),tag:'master-'+notice._id};}
export function createNotifications({Bingo,Payment,Advertisement,secret,origin,env=process.env,send=webpush.sendNotification.bind(webpush)}){
 const vault=mpOAuth.cofre(secret),publicKey=env.MASTER_VAPID_PUBLIC_KEY,privateKey=env.MASTER_VAPID_PRIVATE_KEY;
 const configured=Boolean(publicKey&&privateKey);let ready;const ensureReady=()=>ready??=Promise.all([Notice.init(),Device.init(),Delivery.init(),Settings.init()]);
 async function notify(n){if(!n?.key)return;try{await Notice.updateOne({key:n.key},{$setOnInsert:{...n,url:safeNoticeUrl(n.url)}},{upsert:true});}catch(e){if(e.code!==11000)throw e;}}
 async function scan(){await ensureReady();
  const settings=await Settings.findOneAndUpdate({_id:'master'},{$setOnInsert:{startedAt:new Date()}},{upsert:true,new:true});
  const [bingos,payments,campaigns]=await Promise.all([Bingo.find({deletedAt:null}).select('name dueDate').lean(),Payment.find({createdAt:{$gte:new Date(Math.max(new Date(settings.startedAt).getTime(),Date.now()-2*86400000))}}).sort({createdAt:-1}).limit(100).lean(),Advertisement.find({status:'pending_approval'}).select('empresa materialRevision').sort({timestamp:-1}).limit(100).lean()]);
  for(const b of bingos){const n=dueReminder(b);if(n)await notify(n);}
  for(const p of payments)await notify({key:'payment:'+p._id,kind:'payment',title:'Pagamento confirmado',message:'Recebimento de '+(p.amountCents/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'})+' registrado. Confira em Recebimentos.',url:'/#payments'});
  for(const a of campaigns){const revision=a.materialRevision||'initial';await notify({key:'campaign:'+a._id+':'+revision,kind:'campaign',title:'Campanha aguardando aprovação',message:a.empresa+' enviou material para revisão.',url:'/publicidade.html#ads-list'});}
 }
 let busy=false;
 async function dispatch(){if(!configured)return;const [devices,notices]=await Promise.all([Device.find().lean(),Notice.find({createdAt:{$gte:new Date(Date.now()-86400000)}}).sort({createdAt:-1}).limit(100).lean()]);
  for(const device of devices)for(const n of notices)if(new Date(n.createdAt)>=new Date(device.createdAt))await Delivery.updateOne({key:n._id+':'+device._id},{$setOnInsert:{noticeId:String(n._id),deviceId:String(device._id)}},{upsert:true}).catch(e=>{if(e.code!==11000)throw e;});
  const batch=await Delivery.find({status:'pending',attempts:{$lt:5},nextAt:{$lte:new Date()},$or:[{leaseUntil:null},{leaseUntil:{$lt:new Date()}}]}).sort({createdAt:1}).limit(20).lean();
  const deviceMap=new Map(devices.map(d=>[String(d._id),d]));
  for(let i=0;i<batch.length;i+=5)await Promise.all(batch.slice(i,i+5).map(async job=>{
   const locked=await Delivery.findOneAndUpdate({_id:job._id,status:'pending',$or:[{leaseUntil:null},{leaseUntil:{$lt:new Date()}}]},{$set:{leaseUntil:new Date(Date.now()+60000)},$inc:{attempts:1}},{new:true});if(!locked)return;
   const device=deviceMap.get(job.deviceId),n=notices.find(n=>String(n._id)===job.noticeId);if(!device||!n){await Delivery.updateOne({_id:job._id},{$set:{status:'skipped'}});return;}
   try{const subscription=validateSubscription(JSON.parse(vault.decrypt(device.sealed)));await send(subscription,JSON.stringify(pushMessage(n)),{TTL:3600,urgency:'normal',timeout:6000,vapidDetails:{subject:origin,publicKey,privateKey}});await Delivery.updateOne({_id:job._id},{$set:{status:'sent',leaseUntil:null}});}
   catch(e){if([404,410].includes(e.statusCode)){await Device.deleteOne({_id:device._id});await Delivery.updateOne({_id:job._id},{$set:{status:'expired'}});}else await Delivery.updateOne({_id:job._id},{$set:{leaseUntil:null,nextAt:new Date(Date.now()+Math.min(3600000,30000*2**locked.attempts))}});}
  }));
 }
 async function tick(){if(busy)return;busy=true;try{await scan();await dispatch();}catch(e){console.error('Notificações Master:',e.name);}finally{busy=false;}}
 function routes(app,auth){
  app.get('/api/master/notifications',auth,async(_,res)=>{await scan();const [items,unread]=await Promise.all([Notice.find().sort({createdAt:-1}).limit(50).lean(),Notice.countDocuments({readAt:null})]);res.set('Cache-Control','no-store').json({items,unread,pushConfigured:configured,publicKey:configured?publicKey:null});});
  app.post('/api/master/notifications/read',auth,async(req,res)=>{const query=req.body.id?{_id:mongoose.isValidObjectId(req.body.id)?req.body.id:null}:{readAt:null};await Notice.updateMany(query,{$set:{readAt:new Date()}});res.json({ok:true});});
  app.post('/api/master/push/subscribe',auth,async(req,res)=>{if(!configured)return res.status(503).json({error:'Push ainda não configurado.'});try{await ensureReady();const s=validateSubscription(req.body.subscription);await Device.updateOne({hash:digest(s.endpoint)},{$set:{sealed:vault.encrypt(JSON.stringify(s)),lastSeenAt:new Date(),label:String(req.headers['user-agent']||'').slice(0,120)}},{upsert:true});res.json({ok:true});}catch{res.status(400).json({error:'Não foi possível registrar este aparelho.'});}});
  app.post('/api/master/push/unsubscribe',auth,async(req,res)=>{if(typeof req.body.endpoint==='string')await Device.deleteOne({hash:digest(req.body.endpoint)});res.json({ok:true});});
  app.post('/api/master/push/test',auth,async(req,res)=>{if(typeof req.body.endpoint!=='string')return res.status(400).json({error:'Ative as notificações neste aparelho.'});const device=await Device.findOne({hash:digest(req.body.endpoint)});if(!device||!configured)return res.status(409).json({error:'Ative as notificações neste aparelho.'});const subscription=validateSubscription(JSON.parse(vault.decrypt(device.sealed)));await send(subscription,JSON.stringify(pushMessage({kind:'test',_id:'test',url:'/'})),{TTL:60,timeout:6000,vapidDetails:{subject:origin,publicKey,privateKey}});res.json({ok:true});});
 }
 return{notify,tick,routes};
}
