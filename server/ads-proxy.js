import {createCipheriv,createDecipheriv,createHash,randomBytes} from 'node:crypto';
const aesKey=secret=>createHash('sha256').update('BingoMaster:ads:v1:'+secret).digest();
export function sealManagementKey(value,secret){const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',aesKey(secret),iv);const ciphertext=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);return [iv,cipher.getAuthTag(),ciphertext].map(b=>b.toString('base64url')).join('.');}
export function openManagementKey(value,secret){const [iv,tag,encrypted]=value.split('.').map(s=>Buffer.from(s,'base64url'));const decipher=createDecipheriv('aes-256-gcm',aesKey(secret),iv);decipher.setAuthTag(tag);return Buffer.concat([decipher.update(encrypted),decipher.final()]).toString('utf8');}
export function allowedAdsPath(method,path){return (method==='GET'&&(['plans','list'].includes(path)||/^[a-f0-9]{24}\/images$/.test(path)))||(method==='POST'&&['plans','manual'].includes(path))||(method==='POST'&&/^[a-f0-9]{24}\/(status|extend)$/.test(path))||(method==='DELETE'&&/^[a-f0-9]{24}$/.test(path));}
export async function proxyAds({bingo,secret,method,path,body,query,fetchImpl=fetch}){
 if(!allowedAdsPath(method,path))throw Object.assign(Error('Operação não permitida.'),{statusCode:400});
 if(!bingo.managementKey)throw Object.assign(Error('Conecte a publicidade desta instalação ao Master.'),{statusCode:409});
 const target=new URL(bingo.url);if(target.protocol!=='https:'||target.username||target.password)throw Object.assign(Error('URL da instalação inválida.'),{statusCode:400});
 const url=new URL('/admin/ads/'+path,target.origin);
 if(path==='list')url.searchParams.set('page',String(Math.max(1,Math.min(Number(query?.page)||1,10000))));
 const key=openManagementKey(bingo.managementKey,secret);
 const response=await fetchImpl(url,{method,redirect:'error',signal:AbortSignal.timeout(25000),headers:{Authorization:'Bearer '+key,'Content-Type':'application/json','Accept':'application/json'},...(body!==undefined&&!['GET','HEAD'].includes(method)?{body:JSON.stringify(body)}:{})});
 const max=32*1024*1024;let size=0;const chunks=[];
 for await(const chunk of response.body){size+=chunk.length;if(size>max){await response.body.cancel?.().catch(()=>{});throw Object.assign(Error('Resposta muito grande. Reduza o volume de imagens.'),{statusCode:502});}chunks.push(Buffer.from(chunk));}
 let data;try{data=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw Object.assign(Error('A instalação retornou uma resposta inválida.'),{statusCode:502});}
 return {status:response.status,data};
}
