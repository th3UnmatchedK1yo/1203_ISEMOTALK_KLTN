import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb, type DB } from '../src/db'
import { finalEmotion, type Emotion, type Speaker } from '../src/domain'
import { getCallDetail, getCallRow, insertCall, listCalls, refreshDerived, replaceUtterances, updateCall, type NewUtterance } from '../src/repo'
import { buildAnalytics, exportFeedbackJsonl, exportReviewsCsv } from '../src/reports'
import { applyReview, swapCallSpeakers, ReviewBody } from '../src/review'
import { parse } from 'csv-parse/sync'

const assessed = { opStatus:'compliant', emoStatus:'confirmed_calm' } as const
let db: DB
beforeEach(() => { db = openDb(':memory:') })
afterEach(() => { if (db.open) db.close() })
function turn(start: number, end: number, emotion: Emotion = 'angry', speaker: Speaker = 'customer', abstain = false, conflict = false): NewUtterance {
  const fused = { emotion, confidence: 0.9 }
  return { speaker, start, end, text:'Audio', fused, lexical:fused, acoustic:fused,
    decision: abstain ? 'ABSTAIN' : 'AUTO_ACCEPT', conflictAlert: conflict }
}
function seed(utts: NewUtterance[], id = 'QA') {
  insertCall(db, { id, title:id, source:'upload', callDate:'2026-12-17', stageLog:[], agentName:'', customerName:'', agentChannel:0 })
  replaceUtterances(db, id, utts)
  updateCall(db, id, { status:'ready', duration: Math.max(...utts.map(u => u.end)) })
  refreshDerived(db, id)
  return getCallDetail(db, id)!
}
const submit = { baseVersion:1, utterances:{}, moments:{}, complete:true }

it('keeps role-corrected customer, hybrid and all-speaker denominators separate', () => {
  const c = seed([turn(0, 3, 'neutral'), turn(3, 4, 'sad'), turn(4, 6, 'angry', 'agent'), turn(6, 9, 'angry', 'customer', true)])
  expect(c.negativeRatio).toBe(0.25)
  const result = applyReview(db, c.id, {...submit,...assessed, utterances:{u0002:{decision:'corrected',emotion:'neutral'}}})
  expect(result.negativeDurations).toEqual({
    modelCustomer:{ratio:0.25, seconds:4, negativeSeconds:1},
    finalCustomer:{ratio:0, seconds:4, negativeSeconds:0},
    modelAll:{ratio:0.5, seconds:6, negativeSeconds:3},
  })
  const swapped = swapCallSpeakers(db, c.id, result.version)
  expect(swapped.negativeRatio).toBe(1)
  expect(swapped.negativeDurations?.finalCustomer.seconds).toBe(2)
  expect(buildAnalytics(db, {}).modelCustomerEmotion.sad).toBe(1)
})
it('does not assign a score to unknown or agent-only speech and keeps modal conflicts visible', () => {
  const c = seed([turn(0,1,'angry','unknown',false,true),turn(1,2,'neutral','unknown'),turn(2,30,'angry','agent')])
  expect(c.moments.map(m => m.type)).toEqual(['modality_disagreement'])
  expect(c.riskScore).toBeNull()
  expect(c.priority).toBe('unscored')
  expect(c.negativeDurations?.modelAll.negativeSeconds).toBe(29)
  expect(listCalls(db, {priority:'low'}).total).toBe(0)
})
it('does not inflate a short utterance, double count overlap or convert a pause into speech', () => {
  const c = seed([turn(0,0.25), turn(0.25,1,'neutral'), turn(1,12), turn(10,19)])
  expect(c.negativeRatio).toBeCloseTo(18.25 / 19)
  expect(c.moments.some(m => m.type==='sustained_negative')).toBe(false)
  const d = seed([turn(0,9),turn(12,21)], 'pauses')
  expect(d.moments).toHaveLength(0)
  const e = seed([turn(0,12),turn(3,5),turn(14,16)], 'nested')
  expect(e.moments).toHaveLength(0)
  const f=seed([turn(0,12),turn(3,5),turn(14,22)], 'nested20')
  expect(f.moments[0]).toMatchObject({type:'sustained_negative',start:0,end:22,spokenSeconds:20})
})
it('breaks a run after 3s of silence even when the count would otherwise be sufficient', () => {
  expect(seed([turn(0,10),turn(13.01,19),turn(19,24)]).moments).toHaveLength(0)
  expect(seed([turn(0,10),turn(13,18),turn(18,23)], 'boundary').moments[0]).toMatchObject({spokenSeconds:20})
})
it.each([[35,31,4],[43,26,3]])('removes all uncertainty points with %i turns', (n, abstain, conflicts) => {
  const c = seed(Array.from({length:n}, (_,i) => turn(i,i+1,'neutral','customer',i<abstain,i<conflicts)))
  expect(c).toMatchObject({riskScore:null,priority:'unscored',negativeRatio:0,abstainCount:abstain,conflictCount:conflicts})
  const a = buildAnalytics(db, {})
  expect(a.attentionTotal).toBe(0)
  expect(a.labelQueue[0].pendingLabelCount).toBe(abstain) // do not double-count the conflicts
})
it('ranks business and label queues independently and allows a call in both', () => {
  for (let i=0;i<9;i++) seed([turn(0,1,'neutral','unknown',true)],'label-'+i)
  seed([turn(0,8),turn(8,16),turn(16,24),turn(24,25,'angry','agent',false,true)],'high')
  const a = buildAnalytics(db,{})
  expect(a.attention.map(c => c.id)).toEqual(['high'])
  expect(a.attention[0].riskScore).toBe(65)
  expect(a.labelQueueTotal).toBe(10)
  expect(a.labelQueue).toHaveLength(8)
  expect(listCalls(db,{attention:true}).total).toBe(1)
  expect(listCalls(db,{labels:true}).total).toBe(10)
})
it('allows OP+EMO completion with unlabelled ABSTAIN and never exports the top-1 as a verdict', () => {
  const c = seed([turn(0,1,'angry','customer',true)])
  const saved = applyReview(db,c.id,{...submit,...assessed,complete:false})
  const done = applyReview(db,c.id,{...submit,baseVersion:saved.version})
  expect(done.reviewStatus).toBe('reviewed')
  expect(done.unreviewedAbstainCount).toBe(1)
  expect(finalEmotion(done.utterances[0])).toBeNull()
  expect(done.utterances[0].review.decision).toBeNull()
  expect(done.utterances[0].fused).toEqual(c.utterances[0].fused)
  expect(buildAnalytics(db,{})).toMatchObject({review:{reviewed:1}, inconsistentReviewed:0, usableCustomerUtterances:0,
    finalCustomerNegativeRatio:null, attentionTotal:0,labelQueueTotal:1})
  expect(exportFeedbackJsonl(db)).toBe('')
  expect(parse(exportReviewsCsv(db),{columns:true,bom:true})[0]).toMatchObject({review_status:'reviewed',decision:'ABSTAIN',final_emotion:''})
  expect(applyReview(db,c.id,{...submit,complete:undefined,baseVersion:done.version}).reviewStatus).toBe('reviewed')
})
it.each(['opStatus', 'emoStatus'] as const)('rolls back the entire save if %s is missing', key => {
  const c = seed([turn(0,1,'neutral')])
  expect(() => applyReview(db,c.id,{...submit,...assessed,[key]:'unassessed',utterances:{u0001:{note:'bad'}}})).toThrow(/OP|EMO/)
  expect(getCallDetail(db,c.id)).toEqual(c)
})
it('does not silently reuse assessments after role or text edits', () => {
  const c = seed([turn(0,1,'neutral')])
  const saved = applyReview(db, c.id, {...submit,...assessed})
  for (const patch of [{text:'Changed'},{speaker:'agent' as const}]) {
    expect(() => applyReview(db,c.id,{...submit,baseVersion:saved.version,utterances:{u0001:patch}})).toThrow(/OP|EMO/)
  }
  expect(getCallDetail(db,c.id)).toEqual(saved)
})
it('requires a flagged source utterance for serious conclusions, not labels on every turn', () => {
  const c = seed([turn(0,1,'neutral','agent'),turn(1,2,'angry','customer',true)])
  const body = {...submit,...assessed,opStatus:'violation' as const}
  expect(() => applyReview(db,c.id,body)).toThrow(/gắn cờ/i)
  expect(applyReview(db,c.id,{...body,utterances:{u0001:{flagged:true}}}).unreviewedAbstainCount).toBe(1)
})
it('backfills legacy data once without overwriting reviews, model evidence or history', () => {
  const folder = mkdtempSync(join(tmpdir(),'isemo-qa-'))
  const file = join(folder,'test.db')
  try {
    db.close()
    db = openDb(file)
    const c=seed([turn(0,3,'angry','agent')])
    const done = applyReview(db,c.id,{...submit,...assessed,utterances:{u0001:{note:'saved',decision:'confirmed'}}})
    db.prepare("UPDATE calls SET priority='medium', negative_ratio=1, risk_score=40, dominant_emotion='angry'").run()
    // Recreate the pre-upgrade schema even if the test initially opened a fresh DB.
    if ((db.pragma('table_info(calls)') as {name:string}[]).some(v=>v.name==='customer_model_seconds')) db.exec('ALTER TABLE calls DROP COLUMN customer_model_seconds')
    db.close()
    db=openDb(file)
    const upgraded=getCallDetail(db,c.id)!
    expect(upgraded).toMatchObject({negativeRatio:null, priority:'unscored', riskScore:null, updatedAt:done.updatedAt,
      utterances:done.utterances,reviewedAt:done.reviewedAt,reviewStatus:'reviewed',version:done.version,auditLogs:done.auditLogs})
    expect(getCallRow(db,c.id)?.customer_model_seconds).toBe(0)
    db.exec("CREATE TRIGGER fail_again BEFORE UPDATE ON calls BEGIN SELECT RAISE(ABORT,'repeated backfill'); END")
    db.close()
    db=openDb(file)
    expect(getCallDetail(db,c.id)).toEqual(upgraded)
  } finally { if(db.open)db.close(); rmSync(folder,{recursive:true,force:true}) }
})

it('tracks follow-up independently after completion and keeps the original completion time', () => {
  const followUp={owner:'QA Lan',action:'Gọi lại',due:'2027-01-03',outcome:''}
  const c=seed([turn(0,1,'neutral')])
  seed([turn(0,1,'neutral')],'none')
  const done=applyReview(db,c.id,{...submit,...assessed,followUp})
  expect(done.followUp).toEqual(followUp)
  expect(listCalls(db,{followUp:true}).items.map(c=>c.id)).toEqual([c.id])
  expect(listCalls(db,{attention:true}).total).toBe(0)
  const closed=applyReview(db,c.id,{...submit,baseVersion:done.version,complete:undefined,followUp:{...followUp,outcome:'Đã liên hệ'}})
  expect(closed.reviewStatus).toEqual('reviewed')
  expect(closed.reviewedAt).toEqual(done.reviewedAt)
  expect(listCalls(db,{followUp:true}).total).toBe(0)
  expect(closed.auditLogs.some(l=>(l.after as any)?.followUp?.outcome==='Đã liên hệ')).toBe(true)
  expect(()=>applyReview(db,c.id,{...submit,baseVersion:done.version,followUp:null})).toThrow(expect.objectContaining({status:409, extra:expect.objectContaining({code:'version_conflict'})}))
  const cleared=applyReview(db,c.id,{...submit,baseVersion:closed.version,complete:undefined,followUp:null})
  expect(cleared.followUp).toBeNull()
})
it('orders both worklists by their own criterion before pagination',()=>{
  seed([turn(0,1,'neutral','customer',true)],'one')
  seed([turn(0,1,'neutral','customer',true),turn(1,2,'angry','customer',true)],'two')
  seed([turn(0,1),turn(1,2),turn(2,3)],'low-risk')
  seed([turn(0,1,'neutral'),turn(1,2),turn(2,3),turn(3,4)],'high-risk')
  expect(listCalls(db,{labels:true,pageSize:1}).items[0].id).toBe('two')
  expect(listCalls(db,{attention:true,pageSize:1}).items[0].id).toBe('high-risk')
})
it('validates follow-up dates, lengths and blank forms',()=>{
  const followUp={owner:'',action:'',outcome:'',due:''}
  expect(ReviewBody.parse({...submit,followUp}).followUp).toBeNull()
  for(const p of [{owner:'a'.repeat(121)},{due:'2026-02-29'},{due:'tomorrow'},{outcome:'x'.repeat(2001)}]){
    expect(ReviewBody.safeParse({...submit,followUp:{...followUp,...p}}).success).toBe(false)
  }
})

it('keeps the same score across segmentation, overlapping spans and sparse coverage', () => {
  const whole = seed([turn(0,6), turn(6,10,'neutral')])
  const split = seed([turn(0,2), turn(2,4), turn(4,6), turn(6,10,'neutral')], 'split')
  expect(whole.riskScore).toBe(40)
  expect(split.riskScore).toBe(whole.riskScore)
  const sparse = seed([turn(0,1),turn(1,100,'neutral','customer',true)], 'sparse')
  expect(sparse).toMatchObject({customerCoverage:0.01,negativeRatio:1,riskScore:null,priority:'unscored'})
  const half = seed([turn(0,5),turn(2,4),turn(5,10,'neutral','customer',true),turn(10,30,'neutral','agent')], 'half')
  expect(half).toMatchObject({customerCoverage:0.5, riskScore:40})
})

it('recomputes stored v1 priority even when the old model denominator already exists',()=>{
  const folder = mkdtempSync(join(tmpdir(),'isemo-coverage-'))
  try{
    const file=join(folder,'test.db')
    db.close()
    db=openDb(file)
    const ready=seed([turn(0,2),turn(2,4),turn(4,6),turn(6,10,'neutral')])
    db.exec("UPDATE calls SET risk_score=65,priority='high'; ALTER TABLE calls DROP COLUMN customer_speech_seconds")
    db.close()
    db=openDb(file)
    expect(getCallDetail(db,'QA')).toMatchObject({riskScore:40,priority:'medium',customerCoverage:1,updatedAt:ready.updatedAt,version:ready.version})
    expect(listCalls(db,{priority:'high'}).total).toBe(0)
  }finally{if(db.open)db.close();rmSync(folder,{recursive:true,force:true})}
})
