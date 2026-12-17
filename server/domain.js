import crypto from 'node:crypto';
import {parseDueDate} from './billing-dates.js';
export const hash = value => crypto.createHash('sha256').update(value).digest('hex');
export function licenseState(bingo, now = new Date()) {
 if (bingo.suspended) return 'suspended';
 if (bingo.temporaryUnlockUntil && new Date(bingo.temporaryUnlockUntil) > now) return 'active';
 return new Date(bingo.dueDate).toISOString().slice(0,10) < now.toISOString().slice(0,10) ? 'expired' : 'active';
}
export function inputBingo(body) {
 const name=String(body.name||'').trim(), owner=String(body.owner||'').trim();
 if(!name || name.length>120 || !owner || owner.length>120) throw new Error('Informe nome do bingo e responsável (até 120 caracteres).');
 const monthlyCents=Number(body.monthlyCents);
 if(!Number.isSafeInteger(monthlyCents)||monthlyCents<0) throw new Error('Mensalidade inválida.');
 const url=String(body.url||'').trim();
 if(url && new URL(url).protocol!=='https:') throw new Error('Use uma URL HTTPS.');
 const billingEmail=String(body.billingEmail||'').trim();if(billingEmail&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(billingEmail))throw new Error('E-mail inválido.');
 return {name,owner,billingEmail,phone:String(body.phone||'').slice(0,30),url,monthlyCents,dueDate:parseDueDate(body.dueDate)};
}
export function equalSecret(a,b){const x=Buffer.from(hash(String(a))),y=Buffer.from(hash(String(b)));return crypto.timingSafeEqual(x,y);}
