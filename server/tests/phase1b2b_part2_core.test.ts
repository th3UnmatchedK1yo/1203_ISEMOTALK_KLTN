import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { it } from 'vitest'
import { loadConfig } from '../src/config'
import { openDb } from '../src/db'
import { parseUtteranceFile, ImportError } from '../src/importers'
import { exportCallEvidenceJson, exportFeedbackJsonl } from '../src/reports'
import { seedDemo } from '../src/seed'
import { resolveStoredAudio, removeCallAudioDirectory } from '../src/storage'
import { probeImportedAudio } from '../src/local-probe'
import { validatePredictions, type InferenceClient } from '../src/inference/client'
import { Pipeline, planStages } from '../src/pipeline'
import * as repo from '../src/repo'

function workspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'isemo-part2-'))
  const config = loadConfig({ dataDir: dir, inferenceTransport: 'multipart', inferenceUrl: 'https://worker.example.test' })
  fs.mkdirSync(config.uploadsDir, { recursive: true })
  const db = openDb(':memory:')
  return { dir, config, db, cleanup() { db.close(); fs.rmSync(dir, { recursive: true, force: true }) } }
}
const wav = () => {
  const count = 16000; const b = Buffer.alloc(44 + count * 2)
  b.write('RIFF'); b.writeUInt32LE(36+count*2,4); b.write('WAVEfmt ',8); b.writeUInt32LE(16,16); b.writeUInt16LE(1,20); b.writeUInt16LE(1,22)
  b.writeUInt32LE(8000,24); b.writeUInt32LE(16000,28); b.writeUInt16LE(2,32); b.writeUInt16LE(16,34); b.write('data',36); b.writeUInt32LE(count*2,40)
  for(let i=0;i<count;i++) b.writeInt16LE(Math.round(4000*Math.sin(i*Math.PI/10)),44+i*2)
  return b
}
const seed = () => {const t=workspace(); try { seedDemo(t.db,t.config); return t } catch(e) {t.cleanup();throw e} }
it('all demo WAV headers agree with DB channel count and duration', () => {
  const t=seed(); try {
    const calls=repo.listCalls(t.db,{pageSize:100}).items; assert.equal(calls.length,12)
    for(const c of calls) {
      const d=repo.getCallDetail(t.db,c.id)!; assert.equal(d.provenance,'mock'); assert.ok(d.hasAudio)
      const file=fs.readFileSync(path.join(t.config.uploadsDir,c.id,'audio.wav'))
      assert.equal(file.readUInt16LE(22),d.channels); assert.equal(file.readUInt32LE(40)/(file.readUInt32LE(24)*d.channels!*2),d.duration)
      assert.equal(file.length,44+file.readUInt32LE(40))
    }
  } finally {t.cleanup()}
})
it('all seeded v2 predictions validate and canonical JSON can re-import', () => {
  const t=seed(); try {
    for(const c of repo.listCalls(t.db,{pageSize:100}).items.filter(c=>c.status==='ready')) {
      const d=repo.getCallDetail(t.db,c.id)!
      const v2=d.utterances.filter(u=>u.metadataStatus==='mock')
      if (d.title.includes('Showcase Contract v2')) {
        const conflict=v2.find(u=>u.abstainReason==='CONFORMAL_AMBIGUOUS_AND_MODAL_CONFLICT')
        assert.ok(conflict?.conflictAlert);assert.ok(conflict.jsdCrossModal!>=0.25)
        const low=v2.find(u=>u.abstainReason==='LOW_ASR_CONFIDENCE');assert.ok(low);assert.ok(low.asrConf!<0.55);assert.equal(low.conflictAlert,false)
      }
      validatePredictions(v2.map(u=>({...u,fused:u.fused!})),v2.map(u=>u.id),true)
      const parsed=parseUtteranceFile(Buffer.from(JSON.stringify(exportCallEvidenceJson(d))),'demo.json',true)
      assert.equal(parsed.utterances.length,d.utterances.length)
      const empty=v2.find(u=>u.text===''); if(empty) {assert.equal(empty.conflictAlert,false);assert.equal(empty.jsdCrossModal,null);assert.equal(empty.gateBeta,0)}
      if(d.reviewStatus==='reviewed') assert.ok(d.utterances.every(u=>u.decision!=='ABSTAIN'||u.review.decision!==null))
    }
  } finally {t.cleanup()}
})
it('seed reset preserves user uploads even with mock provenance and remains idempotent', () => {
  const t=workspace(); try {
    const id='CALL-0001';const rel=path.join(id,'audio.wav');fs.mkdirSync(path.join(t.config.uploadsDir,id));fs.writeFileSync(path.join(t.config.uploadsDir,rel),wav())
    repo.insertCall(t.db,{id,title:'User upload',agentName:'',customerName:'',callDate:'2026-12-02',source:'upload',agentChannel:0,provenance:'mock',audioFile:rel,stageLog:[]})
    assert.equal(seedDemo(t.db,t.config).created,12);assert.equal(seedDemo(t.db,t.config).created,0)
    assert.equal(seedDemo(t.db,t.config,{reset:true}).created,12);assert.ok(repo.getCallRow(t.db,id));assert.ok(fs.existsSync(path.join(t.config.uploadsDir,rel)))
    assert.equal(repo.listCalls(t.db,{pageSize:100}).total,13)
    assert.equal(exportFeedbackJsonl(t.db,'mock'),'') // synthetic seed reviews are not human feedback
  } finally {t.cleanup()}
})
it('seed rollback removes only newly created files and leaves pre-existing orphan directory alone', () => {
  const t=workspace(); try {
    const orphan=path.join(t.config.uploadsDir,'DEMO-0002');fs.mkdirSync(orphan);fs.writeFileSync(path.join(orphan,'keep.txt'),'keep')
    assert.throws(()=>seedDemo(t.db,t.config));assert.equal(repo.listCalls(t.db,{}).total,0)
    assert.deepEqual(fs.readdirSync(t.config.uploadsDir),['DEMO-0002']);assert.equal(fs.readFileSync(path.join(orphan,'keep.txt'),'utf8'),'keep')
  } finally {t.cleanup()}
})
it('audio storage cannot resolve outside root or remove another call directory', () => {
  const t=workspace();try {
    const outside=path.join(t.dir,'outside.wav');fs.writeFileSync(outside,wav());const dir=path.join(t.config.uploadsDir,'CALL-0002');fs.mkdirSync(dir);fs.writeFileSync(path.join(dir,'audio.wav'),wav())
    assert.equal(resolveStoredAudio(t.config.uploadsDir,'../outside.wav'),null)
    assert.equal(resolveStoredAudio(t.config.uploadsDir,'.'),null)
    removeCallAudioDirectory(t.config.uploadsDir,'CALL-0001','CALL-0002/audio.wav');assert.ok(fs.existsSync(dir))
    removeCallAudioDirectory(t.config.uploadsDir,'CALL-0001','../outside.wav');assert.ok(fs.existsSync(outside))
    assert.ok(resolveStoredAudio(t.config.uploadsDir,'CALL-0002/audio.wav'))
    removeCallAudioDirectory(t.config.uploadsDir,'CALL-0002','CALL-0002/audio.wav');assert.ok(!fs.existsSync(dir))
  } finally {t.cleanup()}
})
it('transcript-only import preserves validated ASR confidence but strips model claims', () => {
  const raw={start:0,end:2,text:'x',asrConf:0.63,decision:'AUTO_ACCEPT',fused:'ignore'}
  const p=parseUtteranceFile(Buffer.from(JSON.stringify([raw])),'transcript.json',false).utterances[0];assert.equal(p.asrConf,0.63);assert.equal(p.fused,null);assert.equal(p.decision,undefined)
  assert.throws(()=>parseUtteranceFile(Buffer.from(JSON.stringify([{...raw,asrConf:2}])),'bad.json',false),ImportError)
})
// FFmpeg is a documented runtime dependency for attached audio on remote result-import mode.
// If missing, verify the explicit failure instead of silently calling the remote path endpoint.
it('remote result-import audio uses local probe, never a legacy remote filesystem path', async () => {
  const t=workspace(); try {
    const id='CALL-0001';const rel=path.join(id,'audio.wav');fs.mkdirSync(path.join(t.config.uploadsDir,id));const file=path.join(t.config.uploadsDir,rel);fs.writeFileSync(file,wav())
    let hasTools=true;try {execFileSync('ffprobe',['-version'],{stdio:'ignore'});execFileSync('ffmpeg',['-version'],{stdio:'ignore'})}catch{hasTools=false}
    if(hasTools) {const p=await probeImportedAudio(file,1,10);assert.equal(p.duration,2);assert.equal(p.channels,1);assert.equal(p.sampleRate,8000);assert.equal(p.peaks.length,400);assert.ok(p.peaks.some(x=>x>0))}
    repo.insertCall(t.db,{id,title:'import',agentName:'',customerName:'',callDate:'2026-12-02',source:'results_import',agentChannel:0,provenance:'imported',audioFile:rel,stageLog:planStages('results_import',true)})
    repo.replaceUtterances(t.db,id,[{speaker:'customer',text:'hello',start:0,end:2,fused:{emotion:'neutral',confidence:0.8}}])
    let remoteCalls=0;const unused=async ():Promise<never>=>{remoteCalls++;throw new Error('remote should not be called')}
    const client:InferenceClient={health:unused,probe:unused,transcribe:unused,diarize:unused,emotion:unused,analyze:unused}
    const pipe=new Pipeline(t.db,t.config,client);pipe.enqueue(id);await pipe.onIdle()
    const d=repo.getCallDetail(t.db,id)!;assert.equal(remoteCalls,0);assert.equal(d.status,hasTools?'ready':'failed');assert.equal(d.provenance,'imported');assert.equal(d.utterances[0].fused?.confidence,0.8)
    if(hasTools){assert.equal(d.duration,2);assert.equal(d.channels,1);assert.equal(d.peaks?.length,400)}
    else assert.match(d.error??'',/FFprobe|FFmpeg/)
  } finally {t.cleanup()}
})
