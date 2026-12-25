import assert from 'node:assert/strict'
import { it } from 'vitest'
import { openDb, type DB } from '../src/db'
import { finalEmotion } from '../src/domain'
import { validateAnalyzeResult } from '../src/inference/client'
import type { EmotionPredictionItem, InferenceClient, AnalyzeResult } from '../src/inference/client'
import { loadConfig } from '../src/config'
import { Pipeline, planStages } from '../src/pipeline'
import { applyReview, swapCallSpeakers, ReviewBody, SwapSpeakersBody, HttpError, type ReviewInput } from '../src/review'
import * as repo from '../src/repo'

const fused = { emotion: 'angry' as const, confidence: 0.7, probs: { neutral: 0.1, happy: 0.1, sad: 0.1, angry: 0.7 } }
const neutral = { emotion: 'neutral' as const, confidence: 0.8, probs: { neutral: 0.8, happy: 0.1, sad: 0.05, angry: 0.05 } }
const prediction = (id = 'u0001'): EmotionPredictionItem => ({ id, acoustic: fused, lexical: fused, fused, gateBeta: 0.3,
  jsdCrossModal: 0, jsdBasis: 'base2_exposed_modalities', asrConf: 0.8, reliabilityScore: 0.5,
  conformalSet: ['angry'], decision: 'AUTO_ACCEPT', conflictAlert: false, metadataStatus: 'mock', abstainReason: null })
const abstain = (id = 'u0001'): EmotionPredictionItem => ({ ...prediction(id), conformalSet: [], decision: 'ABSTAIN', abstainReason: 'CONFORMAL_EMPTY' })
const withDb = (fn: (db: DB) => void) => {
  const db = openDb(':memory:')
  try { fn(db) } finally { db.close() }
}
function ready(db: DB, utts: repo.NewUtterance[] = [{ speaker: 'customer', text: 'original', start: 0, end: 3, asrConf: 0.62 }], id = 'CALL-0001') {
  repo.insertCall(db, { id, title: 'Call ordinary', agentName: 'Agent', customerName: 'Customer', callDate: '2026-12-02', source: 'upload', agentChannel: 0,
    audioFile: 'a.wav', speakerSource: 'channel', stageLog: [] })
  repo.replaceUtterances(db, id, utts)
  repo.updateCall(db, id, { status: 'ready', duration: 15, channels: 2 })
  return id
}
function detail(db: DB, id: string) { return repo.getCallDetail(db, id)! }
function review(db: DB, id: string, input: Partial<ReviewInput> = {}) {
  return applyReview(db, id, { baseVersion: detail(db, id).version, utterances: {}, moments: {}, ...input })
}
function status(error: unknown, n: number, code?: string): boolean {
  return error instanceof HttpError && error.status === n && (code === undefined || error.extra.code === code)
}

it('round-trips full v2 metadata, false, zero and [] distinctly from SQL NULL', () => withDb(db => {
  const id = ready(db, [
    { speaker: 'customer', text: 'legacy', start: 0, end: 3, fused: { emotion: 'neutral', confidence: 0.8 } },
    { speaker: 'customer', text: 'v2', start: 3, end: 6 },
  ])
  repo.setPredictions(db, id, { u0002: abstain('u0002') })
  const [a, b] = detail(db, id).utterances
  assert.equal(a.conflictAlert, null); assert.equal(a.conformalSet, null); assert.equal(a.metadataStatus, null)
  assert.equal(a.fused?.probs, undefined)
  assert.deepEqual(b.fused?.probs, fused.probs); assert.deepEqual(b.acoustic?.probs, fused.probs); assert.deepEqual(b.lexical?.probs, fused.probs)
  assert.equal(b.conflictAlert, false); assert.deepEqual(b.conformalSet, []); assert.equal(b.jsdCrossModal, 0)
  assert.equal(b.metadataStatus, 'mock'); assert.equal(b.jsdBasis, 'base2_exposed_modalities'); assert.equal(b.abstainReason, 'CONFORMAL_EMPTY')
  assert.equal(b.gateBeta, 0.3); assert.equal(b.asrConf, 0.8); assert.equal(b.reliabilityScore, 0.5)
  assert.equal(detail(db, id).riskScore, null)
  assert.equal((db.prepare('SELECT conformal_set FROM utterances WHERE id=?').get('u0002') as {conformal_set:string}).conformal_set, '[]')
  repo.refreshDerived(db, id)
  assert.equal(detail(db, id).abstainCount, 1)
}))
it('preserves missing ASR confidence on legacy predict and applies explicit null', () => withDb(db => {
  const id = ready(db)
  const legacy = { id: 'u0001', acoustic: null, lexical: null, fused: { emotion: 'neutral' as const, confidence: 0.8 } }
  repo.setPredictions(db, id, { u0001: legacy })
  assert.equal(detail(db, id).utterances[0].asrConf, 0.62)
  repo.setPredictions(db, id, { u0001: { ...legacy, asrConf: null } })
  assert.equal(detail(db, id).utterances[0].asrConf, null)
}))
it('does not invent a legacy conflict for incomplete v2 metadata', () => withDb(db => {
  const id = ready(db)
  repo.setPredictions(db, id, { u0001: { ...abstain(), acoustic: fused, lexical: neutral, conflictAlert: null, jsdCrossModal: null, metadataStatus: 'incomplete' } })
  assert.equal(detail(db, id).utterances[0].agreement, null)
  assert.equal(detail(db, id).utterances[0].conflictAlert, null)
  assert.equal(repo.refreshDerived(db, id).conflictCount, 0)
}))
it('strict target IDs and outer transaction rollback prevent partial prediction commits', () => withDb(db => {
  const id = ready(db)
  assert.throws(() => repo.setPredictions(db, id, { u0001: prediction('wrong') }), /ID mismatch/)
  assert.throws(() => db.transaction(() => {
    repo.replaceUtterances(db, id, [{ speaker: 'agent', text: 'replacement', start: 0, end: 2 }])
    repo.setPredictions(db, id, { u0001: prediction(), u9999: prediction('u9999') })
  })(), /target not found/)
  const u = detail(db, id).utterances[0]
  assert.equal(u.text, 'original'); assert.equal(u.fused, null)
}))
it('onlyUnknown speaker update preserves existing speaker and original evidence', () => withDb(db => {
  const id = ready(db, [{ speaker: 'agent', text: 'a', start: 0, end: 2 }, { speaker: 'unknown', text: 'b', start: 2, end: 4 }])
  repo.setSpeakers(db, id, { u0001: 'customer', u0002: 'customer' }, true)
  const [a,b] = detail(db,id).utterances
  assert.equal(a.speaker,'agent'); assert.equal(b.speaker,'customer'); assert.equal(b.originalSpeaker,'customer')
}))
it('unscored and previously reviewed abstentions stay in label queue', () => withDb(db => {
  const id = ready(db)
  repo.setPredictions(db,id,{u0001:abstain()}); repo.refreshDerived(db,id)
  assert.equal(detail(db,id).priority,'unscored')
  repo.updateCall(db,id,{reviewStatus:'reviewed'})
  assert.equal(repo.listCalls(db,{labels:true}).total,1)
  assert.equal(repo.listCalls(db,{}).counts.attention,0)
  assert.equal(repo.listCalls(db,{}).counts.needsUncertaintyReview,1)
  assert.throws(()=>review(db,id,{complete:true}), e=>status(e,409,'incomplete_assessment'))
  const resolved = review(db,id,{utterances:{u0001:{decision:'confirmed'}},opStatus:'compliant',emoStatus:'customer_frustrated',complete:true})
  assert.equal(resolved.reviewStatus,'reviewed'); assert.equal(resolved.unreviewedAbstainCount,0)
  assert.equal(finalEmotion(resolved.utterances[0]),'angry'); assert.equal(resolved.utterances[0].decision,'ABSTAIN')
  assert.equal(repo.listCalls(db,{attention:true}).total,0)
  assert.equal(repo.listCalls(db,{labels:true}).total,0)
  assert.equal(repo.listCalls(db,{abstain:true}).total,1) // historical model decision is retained
  assert.equal(repo.listCalls(db,{}).counts.needsUncertaintyReview,0)
}))
it('clearing a human decision reopens a completed call', () => withDb(db => {
  const id=ready(db); repo.setPredictions(db,id,{u0001:abstain()})
  review(db,id,{utterances:{u0001:{decision:'corrected',emotion:'sad'}},opStatus:'compliant',emoStatus:'customer_frustrated',complete:true})
  const r=review(db,id,{utterances:{u0001:{decision:null}}})
  assert.equal(r.reviewStatus,'in_progress'); assert.equal(r.reviewedAt,null)
  assert.equal(repo.listCalls(db,{labels:true}).total,1)
}))
it('audio-only blank transcript supports human verdict and note', () => withDb(db => {
  const id=ready(db,[{speaker:'customer',text:'',start:0,end:3}])
  repo.setPredictions(db,id,{u0001:{...abstain(),lexical:null,jsdCrossModal:null,conflictAlert:null,gateBeta:0,asrConf:null}})
  const r=review(db,id,{utterances:{u0001:{decision:'corrected',emotion:'angry',note:'Listened to audio'}},opStatus:'compliant',emoStatus:'customer_frustrated',complete:true})
  assert.equal(r.utterances[0].text,''); assert.equal(finalEmotion(r.utterances[0]),'angry')
}))
it('transcript edit preserves original evidence, clears stale verdict, and requires fresh review', () => withDb(db => {
  const id=ready(db); repo.setPredictions(db,id,{u0001:prediction()})
  review(db,id,{utterances:{u0001:{decision:'confirmed'}},opStatus:'compliant',emoStatus:'confirmed_calm',complete:true})
  const r=review(db,id,{utterances:{u0001:{text:'new transcript'}}})
  const u=r.utterances[0]
  assert.equal(u.originalText,'original'); assert.equal(u.text,'new transcript'); assert.equal(u.textEdited,true)
  assert.deepEqual(u.fused,fused); assert.equal(u.review.decision,null); assert.equal(finalEmotion(u),null)
  assert.equal(r.reviewStatus,'in_progress'); assert.equal(r.opStatus,'unassessed'); assert.equal(r.emoStatus,'unassessed')
  assert.equal(repo.listCalls(db,{labels:true}).total,1)
  assert.throws(()=>review(db,id,{complete:true}),e=>status(e,409,'incomplete_assessment'))
  assert.equal(review(db,id,{utterances:{u0001:{decision:'corrected',emotion:'angry'}},opStatus:'compliant',emoStatus:'customer_frustrated',complete:true}).reviewStatus,'reviewed')
}))
it('moment updates audit exact before/after and preserve unspecified note', () => withDb(db => {
  const id=ready(db,[{speaker:'customer',text:'a',start:0,end:3,fused:neutral},{speaker:'customer',text:'b',start:3,end:6,fused}])
  const mid=detail(db,id).moments[0].id
  review(db,id,{actor:'reviewer',moments:{[mid]:{relevance:true,note:'keep'}}})
  const r=review(db,id,{moments:{[mid]:{relevance:false}}})
  assert.equal(r.moments[0].note,'keep')
  const log=r.auditLogs.find(a=>a.action==='REVIEW_MOMENT')!
  assert.deepEqual(log.before,{momentId:mid,review:{relevance:true,note:'keep'}})
  assert.deepEqual(log.after,{momentId:mid,review:{relevance:false,note:'keep'}})
}))
it('review mutations and all audit logs roll back on later invalid patch', () => withDb(db => {
  const id=ready(db); repo.setPredictions(db,id,{u0001:prediction()})
  const v=detail(db,id).version
  assert.throws(()=>review(db,id,{utterances:{u0001:{decision:'confirmed'},bad:{note:'invalid'}}}),e=>status(e,400))
  assert.equal(detail(db,id).version,v); assert.equal(detail(db,id).utterances[0].review.decision,null); assert.equal(repo.listAuditLogs(db,id).length,0)
  // Force DB audit insertion failure after mutation, verify atomic rollback.
  db.exec("CREATE TRIGGER deny_audit BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT,'audit blocked'); END")
  assert.throws(()=>review(db,id,{utterances:{u0001:{decision:'confirmed'}}}),/audit blocked/)
  assert.equal(detail(db,id).utterances[0].review.decision,null); assert.equal(detail(db,id).version,v)
}))
it('swap roles flips stereo mapping, resets assessment, and invalidates obsolete moments', () => withDb(db => {
  const id=ready(db,[{speaker:'customer',text:'a',start:0,end:3,fused:neutral},{speaker:'customer',text:'b',start:3,end:6,fused},{speaker:'agent',text:'c',start:6,end:8,fused:neutral}])
  const mid=detail(db,id).moments[0].id
  const done=review(db,id,{moments:{[mid]:{relevance:true,note:'old'}},opStatus:'compliant',emoStatus:'customer_frustrated',complete:true})
  assert.throws(()=>swapCallSpeakers(db,id,done.version-1),e=>status(e,409,'version_conflict'))
  const r=swapCallSpeakers(db,id,done.version,'qa')
  assert.equal(r.agentChannel,1); assert.equal(r.speakerSource,'provided'); assert.equal(r.reviewStatus,'in_progress')
  assert.equal(r.opStatus,'unassessed'); assert.equal(r.emoStatus,'unassessed'); assert.equal(r.utterances[0].speaker,'agent')
  assert.equal(r.utterances[0].originalSpeaker,'customer'); assert.deepEqual(r.utterances[1].fused,fused)
  assert.ok(r.auditLogs.some(a=>a.action==='INVALIDATE_MOMENT_REVIEW'))
  assert.ok(r.auditLogs.some(a=>a.action==='SWAP_SPEAKERS' && a.actor==='qa'))
  assert.equal(swapCallSpeakers(db,id,r.version).agentChannel,0)
}))
it('literal search and legacy sort keys remain safe and usable', () => withDb(db => {
  ready(db); assert.equal(repo.listCalls(db,{search:'%'}).total,0); assert.equal(repo.listCalls(db,{search:'_'}).total,0)
  assert.equal(repo.listCalls(db,{sort:'status'}).total,1); assert.equal(repo.listCalls(db,{sort:'review'}).total,1)
  assert.equal(repo.listCalls(db,{sort:'constructor'}).total,1)
}))
it('review schema defaults and required swap version', () => {
  assert.deepEqual(ReviewBody.parse({baseVersion:1}),{baseVersion:1,utterances:{},moments:{}})
  assert.equal(SwapSpeakersBody.safeParse({}).success,false)
  assert.equal(SwapSpeakersBody.safeParse({baseVersion:0}).success,false)
  assert.equal(SwapSpeakersBody.safeParse({baseVersion:1}).success,true)
})

function queued(db: DB, source: 'upload' | 'transcript_import' = 'upload') {
  const id = 'CALL-0001'
  repo.insertCall(db, { id, title: 'Queued', agentName: '', customerName: '', callDate: '2026-12-02', source, agentChannel: 1,
    audioFile: 'a.wav', stageLog: planStages(source, true) })
  return id
}
const mockAnalyze = (): AnalyzeResult => ({
  stageDurationsMs: {validate: 31, transcribe: 1200.5, emotion: 250},
  contractVersion: 'ra_alser_v2', provenance: 'mock', speakerSource: 'channel', probe: { duration: 6, channels: 2, sampleRate: 16000, peaks: [0, 1] },
  utterances: [{ id: 'remote-x', speaker: 'customer', text: 'a', start: 0, end: 3, asrConf: 0.8 }, { id: 'remote-y', speaker: 'agent', text: 'b', start: 3, end: 6, asrConf: 0.8 }],
  predictions: [abstain('remote-y'), prediction('remote-x')],
})
it('accepts legacy timings and rejects malformed worker timings', () => {
  assert.doesNotThrow(() => validateAnalyzeResult({...mockAnalyze(),stageDurationsMs:undefined}))
  for (const ms of [-1, Infinity, NaN]) {
    assert.throws(() => validateAnalyzeResult({...mockAnalyze(),stageDurationsMs:{emotion:ms}}))
  }
})
const unused = async (): Promise<never> => { throw new Error('Unexpected legacy endpoint') }
it('multipart pipeline persists remapped IDs and all v2 fields atomically; failure leaves no partial results', async () => {
  const db = openDb(':memory:')
  try {
    const id = queued(db)
    let calls = 0
    const client: InferenceClient = { health: unused, probe: unused, transcribe: unused, diarize: unused, emotion: unused,
      analyze: async (req) => { calls++; assert.equal(req.agentChannel, 1); assert.match(req.jobId!,/^[a-f0-9]{32}$/); return mockAnalyze() } }
    const pipe = new Pipeline(db, loadConfig({ inferenceTransport: 'multipart', inferenceUrl: 'http://localhost:8001' }), client)
    // Abort the second prediction update, after the first has already been written.
    db.exec("CREATE TRIGGER deny_second BEFORE UPDATE OF fu_emotion ON utterances WHEN NEW.id = 'u0002' BEGIN SELECT RAISE(ABORT,'second prediction blocked'); END")
    pipe.enqueue(id); await pipe.onIdle()
    assert.equal(detail(db,id).status,'failed'); assert.equal(detail(db,id).utterances.length,0); assert.equal(detail(db,id).duration,0)
    db.exec('DROP TRIGGER deny_second')
    pipe.enqueue(id); await pipe.onIdle()
    const r=detail(db,id)
    assert.deepEqual(r.stageLog.map(s => s.inferenceMs), [31, 1200.5, undefined, 250, undefined])
    assert.equal(calls,2); assert.equal(r.status,'ready'); assert.equal(r.progress,100); assert.equal(r.abstainCount,1)
    assert.equal(r.utterances[0].decision,'AUTO_ACCEPT'); assert.deepEqual(r.utterances[1].conformalSet,[])
    assert.equal(r.utterances[1].decision,'ABSTAIN'); assert.deepEqual(r.utterances[0].fused?.probs,fused.probs)
    assert.equal(r.utterances[1].metadataStatus,'mock'); assert.equal(r.utterances[1].conflictAlert,false)
    assert.equal(repo.listCalls(db,{labels:true}).total,1)
  } finally { db.close() }
})
it('legacy pipeline forwards saved ASR confidence and agent channel through SQLite', async () => {
  const db=openDb(':memory:')
  try {
    const id=queued(db)
    const client: InferenceClient={health:unused,probe:async()=>({duration:6,channels:2,sampleRate:16000,peaks:[0,1]}),
      transcribe:async()=>({segments:[{start:0,end:3,text:'a',speaker:'customer',asrConf:0.61}],speakerSource:'channel',provenance:'mock'}),diarize:unused,
      emotion:async(req)=>{
        assert.equal(req.agentChannel,1); assert.equal(req.utterances[0].asrConf,0.61)
        return {provenance:'mock',predictions:[{id:req.utterances[0].id,acoustic:null,lexical:null,fused:{emotion:'neutral',confidence:0.8}}]}
      }}
    const pipe=new Pipeline(db,loadConfig({inferenceTransport:'legacy',inferenceUrl:'http://localhost:8001'}),client)
    pipe.enqueue(id); await pipe.onIdle()
    const r=detail(db,id); assert.equal(r.status,'ready'); assert.equal(r.utterances[0].asrConf,0.61); assert.equal(r.utterances[0].decision,null)
  } finally { db.close() }
})
