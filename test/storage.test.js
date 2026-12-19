import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {loadDomains, updateDomains, atomicJSON, loadConfig, setup} from '../src/storage.js';
const temp = () => fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'filter-test-'));
test('whitelist exact domains, normalization, locking and malformed fail closed', t => {
 const dir=temp(); t.after(()=>fs.rmSync(dir,{recursive:true,force:true})); const file=path.join(dir,'domains.json');
 atomicJSON(file,{domains:[]}); assert.deepEqual(updateDomains(file,'add','EXAMPLE.com'),['example.com']);
 assert.deepEqual(loadDomains(file),['example.com']);
 for(const value of ['*.example.com','https://example.com','x@example.com',' example.com','example.com.']) assert.throws(()=>updateDomains(file,'add',value));
 fs.writeFileSync(file+'.lock',''); assert.throws(()=>updateDomains(file,'remove','example.com')); fs.unlinkSync(file+'.lock');
 assert.deepEqual(updateDomains(file,'remove','example.com'),[]);
 fs.writeFileSync(file,'broken'); assert.throws(()=>loadDomains(file)); assert.throws(()=>updateDomains(file,'add','example.com'));
});
test('setup external private files; reject unsafe config and repository runtime paths', t=>{
 const dir=temp(); t.after(()=>fs.rmSync(dir,{recursive:true,force:true})); const file=path.join(dir,'config.json');
 setup(file); const c=loadConfig(file); assert.equal(c.apply,false); assert.equal(c.model.provider,'jev');assert.equal(c.model.consent,false);
 assert.equal(fs.statSync(file).mode&0o777,0o600); assert.equal(fs.statSync(c.whitelistFile).mode&0o777,0o600);
 assert.throws(()=>setup(file));
 atomicJSON(file,{...c,apply:'false'}); assert.throws(()=>loadConfig(file));
 for(const patch of [{pubsub:42},{model:{...c.model,consent:'yes'}},{model:{...c.model,provider:'mystery'}},{reconcileSeconds:0},{whitelistFile:c.tokenFile},{mdoel:{provider:'none'}}]){
  atomicJSON(file,{...c,...patch}); assert.throws(()=>loadConfig(file));
 }
 atomicJSON(file,{...c,tokenFile:path.resolve('token.json')}); assert.throws(()=>loadConfig(file));
});
