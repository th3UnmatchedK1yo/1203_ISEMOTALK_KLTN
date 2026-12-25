import {describe,it} from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {sameOriginWrite} from '../src/auth'
import {cleanupStaleUploads} from '../src/startup-cleanup'
describe('Final production constraints',()=>{
 it('uses the configured HTTPS origin, not an attacker-controlled Host',()=>{
  const origin='https://app.example.test'
  assert.ok(sameOriginWrite(origin,'app.example.test',true,[],origin))
  assert.equal(sameOriginWrite('https://evil.test','evil.test',true,[],origin),false)
  assert.equal(sameOriginWrite(origin,'evil.test',true,[],origin),false)
  assert.equal(sameOriginWrite('http://app.example.test','app.example.test',true,[],origin),false)
 })
 it('cleans only known regular temporary upload files',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'isemo-clean-'))
  try{const dir=path.join(root,'.tmp');fs.mkdirSync(dir);fs.writeFileSync(path.join(root,'audio.wav'),'keep');fs.writeFileSync(path.join(dir,'manual-note.txt'),'keep');fs.writeFileSync(path.join(dir,'11111111-2222-3333-4444-555555555555.wav'),'remove');assert.equal(cleanupStaleUploads(root),1);assert.ok(fs.existsSync(path.join(root,'audio.wav')));assert.ok(fs.existsSync(path.join(dir,'manual-note.txt')))}finally{fs.rmSync(root,{recursive:true,force:true})}
 })
})
