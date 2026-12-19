import crypto from 'node:crypto';
import {promisify} from 'node:util';
const scrypt=promisify(crypto.scrypt);
const fail=(statusCode,message)=>Object.assign(new Error(message),{statusCode});
const hashCode=code=>crypto.createHash('sha256').update(code).digest('hex');
export function validPassword(value,confirmation){
 if(typeof value!=='string'||value.length<6||Buffer.byteLength(value)>256||value!==confirmation||!value.trim())throw fail(400,'Use uma senha de pelo menos 6 caracteres e confirme corretamente.');
 if(/^(.)\1+$/.test(value)||/^(?:admin|password|senha|1234567890)+$/i.test(value)||/^(?:123456(?:7(?:8(?:9(?:0)?)?)?)?|654321|abcdef|qwerty|admin\d*|senha\d*|password\d*)$/i.test(value.trim()))throw fail(400,'Escolha uma senha difícil de adivinhar.');
}
async function encode(password){
 const salt=crypto.randomBytes(16).toString('hex');
 const key=await scrypt(password,salt,64,{N:32768,r:8,p:3,maxmem:64*1024*1024});
 return salt+':'+key.toString('hex');
}
async function verify(password,encoded){
 if(typeof password!=='string'||Buffer.byteLength(password)>256)return false;
 const [salt,key]=String(encoded||'').split(':');
 if(!/^[a-f0-9]{32}$/.test(salt)||! /^[a-f0-9]{128}$/.test(key))return false;
 const actual=await scrypt(password,salt,64,{N:32768,r:8,p:3,maxmem:64*1024*1024});
 return crypto.timingSafeEqual(actual,Buffer.from(key,'hex'));
}
export function memoryCredentialStore(){
 let doc;
 return {read:async()=>doc,init:async value=>(doc??=value),replace:async(version,value)=>{if(doc?.version!==version)return false;doc=value;return true;}};
}
export function mongoCredentialStore(Model){
 return {read:()=>Model.findById('master').lean(),
 init:async value=>{try{return await Model.findOneAndUpdate({_id:'master'},{$setOnInsert:value},{upsert:true,new:true}).lean();}catch(e){if(e.code!==11000)throw e;return Model.findById('master').lean();}},
 replace:async(version,value)=>(await Model.updateOne({_id:'master',version},{$set:value})).modifiedCount===1};
}
export function credentialService({bootstrap,store=memoryCredentialStore()}){
 let initializing;
 async function current(){
  const saved=await store.read();if(saved)return saved;
  if(!initializing){initializing=(async()=>{if(typeof bootstrap!=='string'||bootstrap.length<12)throw fail(503,'Credencial inicial do Master não configurada.');return store.init({hash:await encode(bootstrap),version:crypto.randomUUID()});})().finally(()=>{initializing=undefined;});}
  return initializing;
 }
 async function authenticate(password){const doc=await current();return await verify(password,doc.hash)?doc.version:null;}
 async function sessionValid(version){return typeof version==='string'&&(await current()).version===version;}
 async function change(atual,nova,confirmacao,expectedVersion){
  validPassword(nova,confirmacao);
  const doc=await current();if(doc.version!==expectedVersion||!await verify(atual,doc.hash))throw fail(400,'Senha atual incorreta ou sessão expirada.');
  if(await verify(nova,doc.hash))throw fail(400,'Escolha uma senha diferente da atual.');
  const value={hash:await encode(nova),version:crypto.randomUUID()};
  if(!await store.replace(doc.version,value))throw fail(409,'A senha foi alterada em outra sessão.');
 }
 return {current,authenticate,sessionValid,change};
}
export async function issueRecovery({Bingo,id,now=Date.now}){
 const code=crypto.randomBytes(32).toString('hex'),expiresAt=new Date(now()+15*60000);
 const bingo=await Bingo.findOne({_id:id,deletedAt:null}).select('+licenseHash');
 if(!bingo)return null;
 const updated=await Bingo.updateOne({_id:id,deletedAt:null,licenseHash:bingo.licenseHash},{$set:{adminRecoveryHash:hashCode(code),adminRecoveryExpiresAt:expiresAt,adminRecoveryLicenseHash:bingo.licenseHash}});
 return updated.matchedCount===1?{code,expiresAt}:null;
}
export async function consumeRecovery({Bingo,id,key,code,now=Date.now}){
 if(typeof key!=='string'||key.length>256||typeof code!=='string'||! /^[a-f0-9]{64}$/.test(code))return false;
 const licenseHash=hashCode(key);
 const result=await Bingo.updateOne({_id:id,deletedAt:null,licenseHash,adminRecoveryLicenseHash:licenseHash,adminRecoveryHash:hashCode(code),adminRecoveryExpiresAt:{$gt:new Date(now())}},{$unset:{adminRecoveryHash:1,adminRecoveryExpiresAt:1,adminRecoveryLicenseHash:1}});
 return result.modifiedCount===1;
}
