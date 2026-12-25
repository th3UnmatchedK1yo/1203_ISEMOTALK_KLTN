import {describe,it} from 'vitest'
import assert from 'node:assert/strict'
import request from 'supertest'
import {createApp} from '../src/app'
import {hashPassword,verifyPassword,sameOriginWrite} from '../src/auth'
import {makeApp,RESULTS_JSON} from './helpers'

describe('Session authentication',()=>{
 it('uses salted hashes and rejects wrong or malformed credentials',()=>{const a=hashPassword('a-strong-test-password');const b=hashPassword('a-strong-test-password');assert.notEqual(a,b);assert.ok(verifyPassword('a-strong-test-password',a));assert.equal(verifyPassword('wrong',a),false);assert.equal(verifyPassword('anything','broken'),false)})
 it('requires same-origin write requests and does not accept attacker origin',()=>{assert.ok(sameOriginWrite('https://demo.example','demo.example',true,[]));assert.equal(sameOriginWrite('https://evil.example','demo.example',true,[]),false);assert.equal(sameOriginWrite(undefined,'demo.example',true,[]),false);assert.equal(sameOriginWrite('http://demo.example','demo.example',true,[]),false)})
 it('protects all API data, binds actor to session, and revokes login on logout',async()=>{
  const t=makeApp();const oldAdmin=process.env.ISEMO_ADMIN_PASSWORD,oldQa=process.env.ISEMO_QA_PASSWORD
  process.env.ISEMO_ADMIN_PASSWORD='strong-admin-test-password';process.env.ISEMO_QA_PASSWORD='strong-reviewer-test-password'
  try{
   const app=createApp({db:t.db,config:{...t.config,authDisabled:false},client:t.client,pipeline:t.pipeline});const api=request(app);const host='localhost:5173',origin='http://localhost:5173';
   for(const url of ['/api/calls','/api/analytics','/api/export/feedback.jsonl','/api/calls/DEMO-0001/audio','/api/system/status'])assert.equal((await api.get(url)).status,401)
   assert.equal((await api.post('/api/auth/login').set('Host',host).set('Origin','https://evil.test').send({username:'admin',password:process.env.ISEMO_ADMIN_PASSWORD})).status,403)
   const logged=await api.post('/api/auth/login').set('Host',host).set('Origin',origin).send({username:'qa_reviewer',password:process.env.ISEMO_QA_PASSWORD});assert.equal(logged.status,200);assert.equal(logged.body.user.username,'qa_reviewer');const cookie=String(logged.headers['set-cookie'][0]);assert.match(cookie,/HttpOnly/i);assert.match(cookie,/SameSite=Lax/i);const token=cookie.split(';')[0];
   assert.equal((await api.get('/api/auth/me').set('Cookie',token)).status,200);assert.equal((await api.get('/api/calls').set('Cookie',token)).status,200)
   const created=await api.post('/api/calls/import').set('Host',host).set('Origin',origin).set('Cookie',token).attach('results',Buffer.from(JSON.stringify(RESULTS_JSON)),'results.json');assert.equal(created.status,202);await t.pipeline.onIdle()
   assert.equal((await api.get('/api/audit-logs').set('Cookie',token)).status,403)
   assert.equal((await api.delete(`/api/calls/${created.body.id}`).set('Host',host).set('Origin',origin).set('Cookie',token)).status,403)
   assert.equal((await api.get(`/api/calls/${created.body.id}/audit-logs`).set('Cookie',token)).status,200)
   assert.deepEqual((await api.get('/api/analytics').set('Cookie',token)).body.recentAuditLogs,[])
   const c=(await api.get(`/api/calls/${created.body.id}`).set('Cookie',token)).body;const reviewed=await api.put(`/api/calls/${c.id}/review`).set('Host',host).set('Origin',origin).set('Cookie',token).send({baseVersion:c.version,actor:'spoof',overallNote:'reviewed',complete:false});assert.equal(reviewed.status,200);assert.ok(reviewed.body.auditLogs.some((a:{actor:string})=>a.actor==='qa_reviewer'));assert.ok(!reviewed.body.auditLogs.some((a:{actor:string})=>a.actor==='spoof'))
   const missing=await api.put('/api/calls/'+c.id+'/review').set('Host',host).set('Origin',origin).set('Cookie',token)
     .send({baseVersion:reviewed.body.version,opStatus:'compliant',emoStatus:'customer_frustrated',complete:true})
   assert.equal(missing.status,409)
   assert.equal(missing.body.code,'incomplete_sheet')
   assert.equal((await api.get('/api/study/'+c.id+'?arm=A')).status,401)
   assert.equal((await api.get('/api/usage')).status,401)
   const admin=await api.post('/api/auth/login').set('Host',host).set('Origin',origin).send({username:'admin',password:process.env.ISEMO_ADMIN_PASSWORD});assert.equal(admin.status,200)
   const adminCookie=String(admin.headers['set-cookie'][0]).split(';')[0]
   assert.equal((await api.get('/api/audit-logs').set('Cookie',adminCookie)).status,200)
   assert.equal((await api.get(`/api/calls/${c.id}/export.feedback.jsonl`).set('Cookie',token)).status,200)
   assert.equal((await api.delete(`/api/calls/${c.id}`).set('Host',host).set('Origin',origin).set('Cookie',adminCookie)).status,204)
   const out=await api.post('/api/auth/logout').set('Host',host).set('Origin',origin).set('Cookie',token);assert.equal(out.status,204);assert.equal((await api.get('/api/calls').set('Cookie',token)).status,401)
  }finally{if(oldAdmin===undefined)delete process.env.ISEMO_ADMIN_PASSWORD;else process.env.ISEMO_ADMIN_PASSWORD=oldAdmin;if(oldQa===undefined)delete process.env.ISEMO_QA_PASSWORD;else process.env.ISEMO_QA_PASSWORD=oldQa;t.cleanup()}
 })
})
