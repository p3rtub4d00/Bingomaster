import test from 'node:test';
import assert from 'node:assert/strict';
import {referralSimulationEnabled,setReferralSimulation} from '../server/referral-simulation.js';
import fs from 'node:fs';
test('nova instalação desativada e ações independentes por locatário',()=>{
 const a={},b={referralSimulation:false};
 assert.equal(referralSimulationEnabled(a),false);
 setReferralSimulation(a,'referralSimulationOn');
 assert.equal(referralSimulationEnabled(a),true);
 assert.equal(referralSimulationEnabled(b),false);
 setReferralSimulation(b,'referralSimulationOn');
 setReferralSimulation(a,'referralSimulationOff');
 assert.equal(referralSimulationEnabled(a),false);
 assert.equal(referralSimulationEnabled(b),true);
 assert.throws(()=>setReferralSimulation(a,'other'));
 assert.equal(referralSimulationEnabled({referralSimulation:'true'}),false);
});
test('controle incluído no cadastro, ação protegida e resposta da licença individual',()=>{
 const s=fs.readFileSync(new URL('../server/index.js',import.meta.url),'utf8');
 assert.match(s,/referralSimulation:\{type:Boolean,default:false\}/);
 assert.ok(s.indexOf("app.use('/api/master',auth)")<s.indexOf("app.post('/api/master/bingos/:id/action'"));
 assert.match(s,/referralSimulation:referralSimulationEnabled\(current\)/);
 assert.match(s,/case 'referralSimulationOn':case 'referralSimulationOff':setReferralSimulation\(b,action\)/);
});
