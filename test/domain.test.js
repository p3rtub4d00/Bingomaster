import test from 'node:test';import assert from 'node:assert/strict';
import {licenseState,inputBingo,equalSecret} from '../server/domain.js';
import {nextDueDateFromDay,parseDueDate} from '../server/billing-dates.js';
test('vencimento é inclusivo e bloqueio tem prioridade',()=>{const now=new Date('2026-12-16T23:00Z'),b={dueDate:'2026-12-16'};assert.equal(licenseState(b,now),'active');assert.equal(licenseState({...b,dueDate:'2026-12-15'},now),'expired');assert.equal(licenseState({...b,suspended:true,temporaryUnlockUntil:'2027-01-01'},now),'suspended');});
test('liberação temporária expira',()=>{const b={dueDate:'2026-01-01',temporaryUnlockUntil:'2026-12-17'};assert.equal(licenseState(b,new Date('2026-12-16')),'active');assert.equal(licenseState(b,new Date('2026-12-18')),'expired');});
test('data inexistente e mensalidade inválida rejeitadas',()=>{assert.throws(()=>parseDueDate('2026-02-31'));assert.throws(()=>inputBingo({name:'A',owner:'B',monthlyCents:-1,dueDate:'2026-12-31'}));assert.throws(()=>inputBingo({name:'A',owner:'B',monthlyCents:100,url:'javascript:alert(1)',dueDate:'2026-12-31'}));});
test('fim de mês usa último dia válido',()=>{assert.equal(nextDueDateFromDay(31,new Date('2026-02-01')).toISOString().slice(0,10),'2026-02-28');});
test('segredos diferentes são rejeitados',()=>{assert.equal(equalSecret('a','b'),false);assert.equal(equalSecret('a','a'),true);});
