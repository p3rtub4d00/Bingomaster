import test from 'node:test';import assert from 'node:assert/strict';
import {credentialService,memoryCredentialStore,issueRecovery,consumeRecovery,validPassword} from '../server/passwords.js';
import {createHash} from 'node:crypto';
const initial='Senha inicial do Master!',nova='T9m$2Q';
test('Master persiste credencial após recriar serviço e invalida versões antigas',async()=>{
 const store=memoryCredentialStore();const original=credentialService({bootstrap:initial,store});
 const version=await original.authenticate(initial);assert.ok(version);
 await assert.rejects(original.change('errada',nova,nova,version),{statusCode:400});
 await original.change(initial,nova,nova,version);
 const restarted=credentialService({bootstrap:initial,store});
 assert.equal(await restarted.authenticate(initial),null);const v=await restarted.authenticate(nova);assert.ok(v);assert.notEqual(v,version);
 assert.equal(await restarted.sessionValid(version),false);assert.equal(await restarted.sessionValid(v),true);
 assert.notEqual((await store.read()).hash,nova);
});
test('código só funciona para a instalação correta, expira, é revogado ou utilizado uma vez',async()=>{
 const id='bingo',key='licenca-ficticia';const hash=createHash('sha256').update(key).digest('hex');
 const row={_id:id,deletedAt:null,licenseHash:hash};
 const match=(q)=>Object.entries(q).every(([field,v])=>v&&typeof v==='object'&&'$gt'in v?row[field]>v.$gt:row[field]===v);
 const Bingo={findOne:q=>({select:async()=>match(q)?{...row}:null}),updateOne:async(q,u)=>{if(!match(q))return {matchedCount:0,modifiedCount:0};Object.assign(row,u.$set||{});for(const k of Object.keys(u.$unset||{}))delete row[k];return {matchedCount:1,modifiedCount:1}}};
 const now=()=>1000;
 const a=await issueRecovery({Bingo,id,now}); assert.ok(a.code);assert.notEqual(row.adminRecoveryHash,a.code);
 assert.equal(await consumeRecovery({Bingo,id:'other',key,code:a.code,now}),false);
 assert.equal(await consumeRecovery({Bingo,id,key:'other',code:a.code,now}),false);
 assert.equal(await consumeRecovery({Bingo,id,key,code:a.code,now:()=>1000+15*60000}),false);
 const b=await issueRecovery({Bingo,id,now});assert.equal(await consumeRecovery({Bingo,id,key,code:a.code,now}),false);
 assert.equal(await consumeRecovery({Bingo,id,key,code:b.code,now}),true);assert.equal(await consumeRecovery({Bingo,id,key,code:b.code,now}),false);
});

test('limite mínimo de seis caracteres e bloqueio de senhas triviais',()=>{
 assert.doesNotThrow(()=>validPassword('T9m$2Q','T9m$2Q'));
 for(const p of ['T9m$2','aaaaaa','123456','654321','admin123','qwerty','senha123'])assert.throws(()=>validPassword(p,p),{statusCode:400});
 assert.throws(()=>validPassword('T9m$2Q','T9m$2Z'),{statusCode:400});
});
