import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
const source=await readFile(new URL('../public/sw.js',import.meta.url),'utf8');
function worker(){const events={};vm.runInNewContext(source,{URL,self:{location:{origin:'https://master.test'},addEventListener:(name,handler)=>events[name]=handler},caches:{},fetch(){throw Error('unexpected fetch');}});return events;}
test('PWA leaves authenticated APIs, mutations and external requests outside its cache',()=>{for(const request of [{method:'GET',url:'https://master.test/api/master/bingos'},{method:'POST',url:'https://master.test/api/logout'},{method:'GET',url:'https://other.test/icon-192.png'}])worker().fetch({request,respondWith(){assert.fail('private request intercepted');}});});
test('PWA manifest has installable icons and an isolated root scope',async()=>{const m=JSON.parse(await readFile(new URL('../public/manifest.webmanifest',import.meta.url),'utf8'));assert.equal(m.display,'standalone');assert.equal(m.start_url,'/');assert.equal(m.scope,'/');for(const size of [192,512]){const icon=m.icons.find(i=>i.sizes===`${size}x${size}`);assert.ok(icon);const bytes=await readFile(new URL('../public'+icon.src,import.meta.url));assert.equal(bytes.readUInt32BE(16),size);assert.equal(bytes.readUInt32BE(20),size);}});
