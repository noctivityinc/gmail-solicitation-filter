import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {setup,loadConfig,atomicJSON} from '../src/storage.js';

test('optional OAuth config preserves Desktop and strictly validates Web configuration',t=>{
 const dir=fs.mkdtempSync(path.join(process.env.TMPDIR||os.tmpdir(),'oauth-config-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'config.json'), c=setup(file);
 assert.equal(loadConfig(file).oauth,undefined);
 for(const oauth of [{mode:'desktop'},{mode:'web',redirectUri:'https://auth.example.com/filter-auth/callback',listenPort:8765}]){
  atomicJSON(file,{...c,oauth});assert.deepEqual(loadConfig(file).oauth,oauth);
 }
 for(const oauth of [null,{},[],{mode:'unknown'},{mode:'desktop',listenPort:8765},
  ...['http://auth.example.com/a/callback','https://user:pass@auth.example.com/a/callback','https://auth.example.com/a/callback?q=1','https://auth.example.com/a/callback#x','https://auth.example.com/a/callback?','https://auth.example.com/a/callback#','https://auth.example.com/','https://auth.example.com/a/../callback','https://auth.example.com/a%2fb/callback'].map(redirectUri=>({mode:'web',redirectUri,listenPort:8765})),
  {mode:'web',redirectUri:'https://auth.example.com/a/callback',listenPort:0},
  {mode:'web',redirectUri:'https://auth.example.com/a/callback',listenPort:8765,listenHost:'0.0.0.0'}]){
  atomicJSON(file,{...c,oauth});assert.throws(()=>loadConfig(file),/OAuth/);
 }
});
