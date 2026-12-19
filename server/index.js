import webhookMP from './validar-webhook-mp.cjs';
import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import {rateLimit} from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import crypto from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {hash,inputBingo,licenseState,equalSecret} from './domain.js';
import {proxyAds,sealManagementKey} from './ads-proxy.js';
import {createNotifications} from './notifications.js';
import {registerNetworkAds} from './network-ads.js';
import mpOAuth from './mercadopago-oauth.cjs';
import {createRenewals} from './renewals.js';
import {parseDueDate} from './billing-dates.js';
import {credentialService,mongoCredentialStore,issueRecovery,consumeRecovery} from './passwords.js';
const schema=new mongoose.Schema({name:String,owner:String,phone:String,billingEmail:String,url:String,monthlyCents:Number,dueDate:Date,suspended:{type:Boolean,default:false},demoMode:{type:Boolean,default:false},temporaryUnlockUntil:Date,lastSeenAt:Date,licenseHash:{type:String,select:false},managementKey:{type:String,select:false},adminRecoveryHash:{type:String,select:false},adminRecoveryExpiresAt:{type:Date,select:false},adminRecoveryLicenseHash:{type:String,select:false},deletedAt:Date},{timestamps:true});
const Bingo=mongoose.model('Bingo',schema);
const Audit=mongoose.model('Audit',new mongoose.Schema({action:String,bingoId:String,details:Object},{timestamps:true}));
const Payment=mongoose.model('Payment',new mongoose.Schema({bingoId:String,amountCents:Number,reference:String,paidAt:Date},{timestamps:true}));
const MasterCredential=mongoose.model('MasterCredential',new mongoose.Schema({_id:String,hash:{type:String,required:true},version:{type:String,required:true}},{timestamps:true}));
export function createApp({password,secret,origin,production=false,credentials=credentialService({bootstrap:password})}) {
 const gestor=mpOAuth.criarGestorMercadoPago({...mpOAuth.criarModelos(mongoose),env:{...process.env,BASE_URL:origin}});
 const renewals=createRenewals({Bingo,Payment,Audit,gestor,origin});
 const app=express(); app.set('trust proxy',1);app.disable('x-powered-by');
 app.use(helmet(),cookieParser());
 app.use('/api/master/bingos/:id/ads',authEarly,express.json({limit:'12mb'}));
 app.use('/api/master/ads',authEarly,express.json({limit:'12mb'}));
 app.use('/api/ads',rateLimit({windowMs:60000,limit:60}),express.json({limit:'12mb'}));
 app.use(express.json({limit:'32kb'}));
 function authEarly(req,res,next){return auth(req,res,next);}
 app.use('/api',rateLimit({windowMs:60000,limit:180,standardHeaders:'draft-7',legacyHeaders:false}));
 app.use('/api',(req,res,next)=>{if(!['GET','HEAD','OPTIONS'].includes(req.method) && !['/license/check','/license/renew','/license/ads','/license/ads/impression','/license/consume-admin-recovery','/billing/webhook'].includes(req.path) && req.get('origin')!==origin)return res.status(403).json({error:'Origem não autorizada.'});next();});
 async function auth(req,res,next){try{const data=jwt.verify(req.cookies.master,secret,{algorithms:['HS256']});if(data.role!=='master'||!await credentials.sessionValid(data.version))throw Error();req.masterVersion=data.version;next();}catch{res.status(401).json({error:'Entre novamente.'});}}
 const networkAds=registerNetworkAds({app,auth:(req,res,next)=>auth(req,res,()=>{if(req.method!=='GET')res.once('finish',()=>{if(res.statusCode<400)Audit.create({action:'network_ads_'+req.method.toLowerCase(),details:{path:req.path}}).catch(()=>{});});next();}),Bingo,gestor,origin});
 const notifications=createNotifications({Bingo,Payment,Advertisement:networkAds.Advertisement,secret,origin});
 notifications.routes(app,auth);app.locals.startNotifications=()=>{notifications.tick();const timer=setInterval(()=>notifications.tick(),60000);timer.unref();return timer;};
 async function licenseAuth(req,res,next){const b=await Bingo.findOne({_id:mongoose.isValidObjectId(req.body.id)?req.body.id:null,deletedAt:null}).select('+licenseHash');if(!b||!equalSecret(hash(String(req.body.key||'')),b.licenseHash))return res.status(401).json({error:'Licença inválida.'});if(licenseState(b)!=='active')return res.status(403).json({error:'Instalação indisponível.'});req.bingo=b;next();}
 app.post('/api/license/ads',licenseAuth,async(req,res)=>res.set('Cache-Control','no-store').json(await networkAds.feed(req.bingo.id)));
 app.post('/api/license/ads/impression',licenseAuth,async(req,res)=>{await networkAds.impression(req.bingo.id,req.body.adId);res.json({success:true});});
 app.get('/anuncie',(_,res)=>res.sendFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../public/anuncie.html')));
 app.get('/health',(_,res)=>res.status(mongoose.connection.readyState===1?200:503).json({ok:mongoose.connection.readyState===1}));
 app.post('/api/login',rateLimit({windowMs:900000,limit:10}), async(req,res)=>{const version=await credentials.authenticate(req.body?.password);if(!version)return res.status(401).json({error:'Senha inválida.'});res.cookie('master',jwt.sign({role:'master',version},secret,{expiresIn:'8h'}),{httpOnly:true,secure:production,sameSite:'strict',maxAge:28800000,path:'/'}).json({ok:true});});
 app.post('/api/license/consume-admin-recovery',rateLimit({windowMs:60000,limit:10}),async(req,res)=>{
  const {id,key,codigo}=req.body||{};
  if(!mongoose.isValidObjectId(id)||!await consumeRecovery({Bingo,id,key,code:codigo}))return res.status(401).json({error:'Código inválido ou expirado.'});
  res.set('Cache-Control','no-store').json({ok:true});
 });
 app.post('/api/logout',(_,res)=>res.clearCookie('master',{path:'/'}).json({ok:true}));
 app.get('/api/session',auth,(_,res)=>res.json({ok:true}));
 app.post('/api/license/check',async(req,res)=>{
  const b=await Bingo.findOne({_id:mongoose.isValidObjectId(req.body.id)?req.body.id:null,deletedAt:null}).select('+licenseHash');
  if(!b||!equalSecret(hash(String(req.body.key||'')),b.licenseHash))return res.status(401).json({error:'Licença inválida.'});
  await renewals.check(b.id).catch(()=>{});await Bingo.updateOne({_id:b.id},{$set:{lastSeenAt:new Date()}});
  const current=await Bingo.findById(b.id);res.json({id:current.id,status:licenseState(current),dueDate:current.dueDate,demoMode:current.demoMode===true});
 });
 app.post('/api/license/renew',async(req,res)=>{
  const bingo=await Bingo.findOne({_id:mongoose.isValidObjectId(req.body.id)?req.body.id:null,deletedAt:null}).select('+licenseHash');
  if(!bingo||!equalSecret(hash(String(req.body.key||'')),bingo.licenseHash))return res.status(401).json({error:'Licença inválida.'});
  if(licenseState(bingo)==='active')return res.json({paid:true,dueDate:bingo.dueDate});
  res.json(await renewals.renew(bingo,req.body.email||bingo.billingEmail));
 });
 app.post('/api/billing/webhook',async(req,res)=>{try{
  const secrets=[process.env.MERCADOPAGO_WEBHOOK_SECRET,process.env.MERCADOPAGO_OAUTH_WEBHOOK_SECRET].filter(Boolean);
  if(!webhookMP.validarWebhookMP(req,req.body,secrets))return res.sendStatus(401);
  if(!['payment','order','orders'].includes(req.body?.type))return res.sendStatus(200);
  const id=req.body.data.id;await Promise.all([renewals.webhook(id),networkAds.webhook(id)]);res.sendStatus(200);
 }catch{res.sendStatus(503);}});
 app.get('/api/oauth/mercadopago/callback',async(req,res)=>{
  res.set('Referrer-Policy','no-referrer');
  try{await gestor.concluir({state:req.query.state,code:req.query.code,sessionID:req.cookies.master_mp_nonce||'',cancelado:Boolean(req.query.error)});res.clearCookie('master_mp_nonce',{path:'/'}).redirect('/?mercadopago=conectado');}
  catch{res.redirect('/?mercadopago=erro');}
 });
 app.use('/api/master',auth);
 app.post('/api/master/change-password',rateLimit({windowMs:900000,limit:5}),async(req,res)=>{
  await credentials.change(req.body?.atual,req.body?.nova,req.body?.confirmacao,req.masterVersion);
  res.clearCookie('master',{path:'/'}).set('Cache-Control','no-store').json({ok:true});
 });
 app.post('/api/master/bingos/:id/admin-recovery',rateLimit({windowMs:900000,limit:5}),async(req,res)=>{
  if(!mongoose.isValidObjectId(req.params.id))return res.status(404).json({error:'Instalação não encontrada.'});
  if(await credentials.authenticate(req.body?.password)!==req.masterVersion)return res.status(400).json({error:'Senha atual do Master incorreta.'});
  const issued=await issueRecovery({Bingo,id:req.params.id});
  if(!issued)return res.status(404).json({error:'Instalação não encontrada.'});
  await audit('admin_recovery_created',req.params.id);
  res.set('Cache-Control','no-store').json(issued);
 });
 app.get('/api/master/mercadopago',async(_,res)=>res.json(await gestor.status()));
 app.post('/api/master/mercadopago/connect',async(req,res)=>{const nonce=crypto.randomBytes(32).toString('hex');const url=await gestor.iniciar(nonce);res.cookie('master_mp_nonce',nonce,{httpOnly:true,secure:production,sameSite:'lax',maxAge:600000,path:'/'}).json({url});});
 app.post('/api/master/mercadopago/disconnect',async(_,res)=>{await gestor.desconectar();res.json({ok:true});});
 app.get('/api/master/bingos',async(_,res)=>{const rows=await Bingo.find({deletedAt:null}).sort({createdAt:-1}).lean();res.json(rows.map(b=>({...b,status:licenseState(b)})));});
 const audit=(action,bingoId,details={})=>Audit.create({action,bingoId,details});
 app.post('/api/master/bingos',async(req,res)=>{const data=inputBingo(req.body),key=crypto.randomBytes(32).toString('hex');const b=await Bingo.create({...data,licenseHash:hash(key),managementKey:sealManagementKey(key,secret)});await audit('create',b.id);res.status(201).json({id:b.id,licenseKey:key});});
 app.patch('/api/master/bingos/:id',async(req,res)=>{const data=inputBingo(req.body);const b=await Bingo.findOneAndUpdate({_id:req.params.id,deletedAt:null},data,{new:true});if(!b)return res.status(404).json({error:'Bingo não encontrado.'});await audit('edit',b.id,data);res.json({ok:true});});
 app.post('/api/master/bingos/:id/action',async(req,res)=>{const b=await Bingo.findOne({_id:req.params.id,deletedAt:null});if(!b)return res.status(404).json({error:'Bingo não encontrado.'});const action=req.body.action;let licenseKey;
 switch(action){case 'demoOn':b.demoMode=true;break;case 'demoOff':b.demoMode=false;break;case 'suspend':b.suspended=true;break;case 'unlock':b.suspended=false;break;case 'temporary':b.suspended=false;b.temporaryUnlockUntil=new Date(Date.now()+86400000);break;case 'dueDate':b.dueDate=parseDueDate(req.body.dueDate);b.temporaryUnlockUntil=null;break;case 'rotate':b.adminRecoveryHash=undefined;b.adminRecoveryExpiresAt=undefined;b.adminRecoveryLicenseHash=undefined;licenseKey=crypto.randomBytes(32).toString('hex');b.licenseHash=hash(licenseKey);b.managementKey=sealManagementKey(licenseKey,secret);break;case 'archive':b.deletedAt=new Date();break;default:return res.status(400).json({error:'Ação inválida.'});}
 await b.save();await audit(action,b.id,{dueDate:b.dueDate,demoMode:b.demoMode===true});res.json({ok:true,...(licenseKey?{licenseKey}:{})});});
 app.post('/api/master/bingos/:id/payments',async(req,res)=>{if(!await Bingo.exists({_id:req.params.id,deletedAt:null}))return res.status(404).json({error:'Bingo não encontrado.'});const amountCents=Number(req.body.amountCents);if(!Number.isSafeInteger(amountCents)||amountCents<=0)return res.status(400).json({error:'Valor inválido.'});const payment=await Payment.create({bingoId:req.params.id,amountCents,reference:String(req.body.reference||'').slice(0,200),paidAt:new Date()});await audit('payment',req.params.id,{paymentId:payment.id,amountCents});res.status(201).json(payment);});
 app.post('/api/master/bingos/:id/ads-connection',async(req,res)=>{
  const bingo=await Bingo.findOne({_id:req.params.id,deletedAt:null}).select('+licenseHash');
  const key=req.body?.key;
  if(!bingo)return res.status(404).json({error:'Bingo não encontrado.'});
  if(typeof key!=='string'||key.length<32||!equalSecret(hash(key),bingo.licenseHash))return res.status(400).json({error:'Use a licença válida desta instalação.'});
  bingo.managementKey=sealManagementKey(key,secret);await bingo.save();await audit('ads_connection',bingo.id);res.json({ok:true});
 });
 app.all('/api/master/bingos/:id/ads/*path',async(req,res)=>{
  const bingo=await Bingo.findOne({_id:req.params.id,deletedAt:null}).select('+managementKey');
  if(!bingo)return res.status(404).json({error:'Bingo não encontrado.'});
  const path=Array.isArray(req.params.path)?req.params.path.join('/'):String(req.params.path||'');
  try{const result=await proxyAds({bingo,secret,method:req.method,path,body:req.body,query:req.query});
   if(req.method!=='GET'&&result.status<400)await audit('ads_'+req.method.toLowerCase(),bingo.id,{path});
   res.status(result.status).json(result.data);
  }catch(error){res.status(error.statusCode||502).json({success:false,message:error.statusCode?error.message:'Não foi possível acessar a publicidade. Tente novamente.'});}
 });
 app.get('/api/master/payments',async(_,res)=>res.json(await Payment.find().sort({createdAt:-1}).limit(200).lean()));
 app.get('/api/master/audit',async(_,res)=>res.json(await Audit.find().sort({createdAt:-1}).limit(200).lean()));
 app.use(express.static(path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../public')));
 app.use((err,req,res,next)=>{console.error('Request failed:',err.name);if(err.statusCode||err.status)return res.status(err.statusCode||err.status).json({error:err.message});res.status(['ValidationError','CastError'].includes(err.name)||err.statusCode===400||err.message?.includes('válid')?400:500).json({error:err.statusCode===400?err.message:'Não foi possível concluir. Confira os dados e tente novamente.'});});
 return app;
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
 const {MASTER_PASSWORD,JWT_SECRET,MONGODB_URI,APP_URL,NODE_ENV}=process.env;
 if(!MASTER_PASSWORD||MASTER_PASSWORD.length<12||!JWT_SECRET||JWT_SECRET.length<32||!MONGODB_URI||!APP_URL)throw Error('Configure MASTER_PASSWORD (12+), JWT_SECRET (32+), MONGODB_URI e APP_URL.');
 await mongoose.connect(MONGODB_URI);const credentials=credentialService({bootstrap:MASTER_PASSWORD,store:mongoCredentialStore(MasterCredential)});await credentials.current();const app=createApp({password:MASTER_PASSWORD,secret:JWT_SECRET,origin:new URL(APP_URL).origin,production:NODE_ENV==='production',credentials});app.listen(process.env.PORT||3000);app.locals.startNotifications();
}

