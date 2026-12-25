import assert from 'node:assert/strict'
import { it } from 'vitest'
import { openDb, type DB } from '../src/db'
import type { Prediction } from '../src/domain'
import { parseUtteranceFile, ImportError, parseTime, parseEmotion } from '../src/importers'
import { buildAnalytics, exportCallEvidenceJson, exportFeedbackJsonl, exportReviewsCsv, exportAnalyticsCsv } from '../src/reports'
import * as repo from '../src/repo'

const angry: Prediction = { emotion: 'angry', confidence: 0.7, probs: { neutral: 0.1, happy: 0.1, sad: 0.1, angry: 0.7 } }
const neutral: Prediction = { emotion: 'neutral', confidence: 0.8, probs: { neutral: 0.8, happy: 0.1, sad: 0.05, angry: 0.05 } }
const base = { speaker: 'customer' as const, text: 'Original', start: 0, end: 3, acoustic: angry, lexical: angry, fused: angry,
  gateBeta: 0.3, jsdCrossModal: 0, jsdBasis: 'base2_exposed_modalities', asrConf: 0.8, reliabilityScore: 0.5, conformalSet: ['angry'] as const,
  decision: 'AUTO_ACCEPT' as const, abstainReason: null, conflictAlert: false, metadataStatus: 'mock' as const }
const accept = (patch: Partial<repo.NewUtterance> = {}): repo.NewUtterance => ({ ...base, conformalSet: ['angry'], ...patch })
const abstain = (patch: Partial<repo.NewUtterance> = {}): repo.NewUtterance => accept({ decision: 'ABSTAIN', conformalSet: [], abstainReason: 'CONFORMAL_EMPTY', ...patch })
const legacy = (patch: Partial<repo.NewUtterance> = {}): repo.NewUtterance => ({ speaker: 'customer', text: 'Legacy', start: 0, end: 3, fused: { emotion: 'neutral', confidence: 0.8 }, ...patch })
const parseJson = (rows: unknown[], requireFused = true) => parseUtteranceFile(Buffer.from(JSON.stringify({ utterances: rows })), 'call.json', requireFused).utterances
const rejects = (rows: unknown[]) => assert.throws(() => parseJson(rows), ImportError)
function withDb(fn: (db: DB) => void) { const db = openDb(':memory:'); try { fn(db) } finally { db.close() } }
function ready(db: DB, id: string, rows: repo.NewUtterance[], provenance: 'mock' | 'imported' | 'real' = 'mock', date = '2026-12-02') {
  repo.insertCall(db, { id, title: id, agentName: '', customerName: '', callDate: date, source: 'results_import', agentChannel: 0, provenance, stageLog: [] })
  repo.replaceUtterances(db, id, rows)
  repo.updateCall(db, id, { status: 'ready', duration: 10 })
  repo.refreshDerived(db, id)
}
function verdict(db: DB, id: string, uid: string, decision: string, emotion: string | null) {
  db.prepare('UPDATE utterances SET review_decision=?, review_emotion=? WHERE call_id=? AND id=?').run(decision, emotion, id, uid)
}

it('round trips full v2 evidence including original text, original role, zero, false, empty and null without carrying reviewer verdict', () => withDb(db => {
  const rows = [abstain({ text: 'Edited', originalText: 'Original', speaker: 'agent', originalSpeaker: 'customer' }), legacy({ start: 3, end: 6, originalText: null, originalSpeaker: null })]
  ready(db, 'CALL-0001', rows)
  verdict(db, 'CALL-0001', 'u0001', 'corrected', 'sad')
  const source = repo.getCallDetail(db, 'CALL-0001')!
  const exported = exportCallEvidenceJson(source)
  const parsed = parseUtteranceFile(Buffer.from(JSON.stringify(exported)), 'copy.json', true)
  ready(db, 'CALL-0002', parsed.utterances, 'imported')
  const copy = repo.getCallDetail(db, 'CALL-0002')!
  const [a,b] = copy.utterances
  assert.deepEqual(a.fused, angry); assert.deepEqual(a.acoustic, angry); assert.deepEqual(a.lexical, angry)
  assert.equal(a.originalText, 'Original'); assert.equal(a.text, 'Edited'); assert.equal(a.originalSpeaker, 'customer'); assert.equal(a.speaker, 'agent')
  assert.equal(a.jsdCrossModal, 0); assert.equal(a.conflictAlert, false); assert.deepEqual(a.conformalSet, []); assert.equal(a.metadataStatus, 'mock')
  assert.equal(a.review.decision, null); assert.equal(a.textEdited, true); assert.equal(a.speakerEdited, true)
  assert.equal(b.originalText, null); assert.equal(b.originalSpeaker, null); assert.equal(b.conflictAlert, null); assert.equal(b.conformalSet, null); assert.equal(b.fused?.probs, undefined)
  assert.equal(copy.provenance, 'imported')
}))
it('audio-only results and timed transcript-only segments are supported without fabricated text predictions', () => {
  const row = accept({ text: '', lexical: null, gateBeta: 0, jsdCrossModal: null, jsdBasis: null, asrConf: null })
  assert.equal(parseJson([row])[0].text, ''); assert.equal(parseJson([row])[0].lexical, null)
  assert.equal(parseJson([row])[0].gateBeta, 0)
  const transcript = parseJson([{ text: '', start: 0, end: 3, fused: 'ignored malformed metadata' }], false)[0]
  assert.equal(transcript.text, ''); assert.equal(transcript.fused, null); assert.equal(transcript.decision, undefined)
  rejects([{ ...row, gateBeta: 0.2 }]); rejects([{ ...row, lexical: neutral }]); rejects([{ ...row, conflictAlert: true }])
})
it('rejects malformed JSON roots, rows, timestamps, and prototype aliases with ImportError', () => {
  assert.throws(() => parseUtteranceFile(Buffer.from('null'), 'bad.json', true), ImportError)
  rejects([null]); rejects([[]]); rejects([{ ...legacy(), text: {} }]); rejects([{ ...legacy(), start: '1:99' }])
  assert.equal(parseTime('01:02:03.5'), 3723.5); assert.equal(parseTime('7,25'), 7.25)
  assert.equal(parseEmotion('constructor'), null); assert.equal(parseEmotion('__proto__'), null)
})
it('does not invent 100 percent confidence and handles explicit percentages', () => {
  rejects([{ ...legacy(), fused: { emotion: 'neutral' } }])
  assert.equal(parseJson([{ ...legacy(), fused: { emotion: 'neutral', probs: neutral.probs } }])[0].fused?.confidence, 0.8)
  assert.equal(parseJson([{ ...legacy(), fused: { emotion: 'neutral', confidence: '0.5%' } }])[0].fused?.confidence, 0.005)
  rejects([{ ...legacy(), fused: { emotion: 'neutral', confidence: true } }])
})
it('rejects invalid probabilities, inconsistent argmax/confidence, and orphan probability vectors', () => {
  rejects([accept({ fused: { ...angry, confidence: 0.6 } })]); rejects([accept({ fused: { ...angry, emotion: 'sad', confidence: 0.1 } })])
  rejects([{ ...accept(), fused: { ...angry, probs: { ...angry.probs, extra: 0 } } }]); rejects([{ ...legacy(), fused: { probs: angry.probs } }])
  rejects([accept({ fused: { ...angry, probs: { neutral: 0.1, happy: 0.1, sad: 0.1, angry: 0.69 } } })])
})
it('rejects contradictory selective fields while preserving incomplete abstention', () => {
  rejects([accept({ conformalSet: [] })]); rejects([accept({ conformalSet: ['angry', 'angry'] })]); rejects([accept({ reliabilityScore: null })])
  rejects([{ ...accept(), metadataStatus: 'bogus' }]); rejects([abstain({ abstainReason: null })]); rejects([accept({ metadataStatus: 'incomplete' })])
  const p = parseJson([abstain({ conformalSet: null, metadataStatus: 'incomplete', reliabilityScore: null, abstainReason: 'MODEL_METADATA_UNAVAILABLE', conflictAlert: null })])[0]
  assert.equal(p.decision, 'ABSTAIN'); assert.equal(p.conformalSet, null); assert.equal(p.conflictAlert, null)
})
it('CSV parser supports camelCase metadata, explicit false, and quoted probability JSON', () => {
  const probs = JSON.stringify(angry.probs).replace(/"/g, '""')
  const csv = `start,end,speaker,text,fused_emotion,fused_confidence,fused_probs,conflictAlert,gateBeta,conformalSet,decision,abstainReason\n0,3,customer,hello,angry,70%,"${probs}",false,0,[],ABSTAIN,CONFORMAL_EMPTY\n`
  const row = parseUtteranceFile(Buffer.from(csv), 'a.csv', true).utterances[0]
  assert.deepEqual(row.fused?.probs, angry.probs); assert.equal(row.conflictAlert, false); assert.equal(row.gateBeta, 0); assert.deepEqual(row.conformalSet, [])
  assert.throws(() => parseUtteranceFile(Buffer.from('start,end,text,text\n0,3,a,b'), 'bad.csv', false), ImportError)
  assert.throws(() => parseUtteranceFile(Buffer.from('call_id,start,end,text\nA,0,2,a\nB,2,4,b'), 'multi.csv', false), ImportError)
})
it('selective coverage denominator excludes legacy and unknown decisions', () => withDb(db => {
  ready(db, 'CALL-0001', [accept(), abstain({ start: 3, end: 6 }), legacy({ start: 6, end: 9 })])
  const a = buildAnalytics(db, {})
  assert.equal(a.selective.totalPredicted, 3); assert.equal(a.selective.decisionKnown, 2); assert.equal(a.selective.decisionUnknown, 1)
  assert.equal(a.selective.abstainRate, 0.5); assert.equal(a.selective.autoAcceptRate, 0.5); assert.equal(a.selective.emptyConformal, 1)
  ready(db, 'CALL-0002', [legacy()], 'imported')
  assert.equal(buildAnalytics(db, { provenance: 'imported' }).selective.abstainRate, null)
}))
it('compares only human-reviewed automatic labels with an unchanged transcript', () => withDb(db => {
  ready(db, 'CALL-0001', [
    accept(), accept({start:3,end:4}), abstain({start:4,end:5}),
    accept({start:5,end:6, text:'Edited', originalText:'Before'}), accept({start:6,end:7}),
  ])
  assert.equal(buildAnalytics(db, {}).selective.reviewedAcceptedMismatchRate, null)
  verdict(db,'CALL-0001','u0001','corrected','sad')
  verdict(db,'CALL-0001','u0002','confirmed',null)
  verdict(db,'CALL-0001','u0003','corrected','happy')
  verdict(db,'CALL-0001','u0004','corrected','neutral')
  const s = buildAnalytics(db, {}).selective
  assert.equal(s.autoAccept, 4)
  assert.equal(s.comparableAccepted, 2)
  assert.equal(s.acceptedMismatches, 1)
  assert.equal(s.reviewedAcceptedMismatchRate, .5)
}))

it('keeps JSD equality below the strict conflict threshold in counts, queue and report', () => withDb(db => {
  ready(db, 'CALL-0001', [accept({conflictAlert:null, jsdCrossModal:.25})])
  ready(db, 'CALL-0002', [accept({conflictAlert:null, jsdCrossModal:.250001})])
  assert.equal(repo.getCallDetail(db,'CALL-0001')!.conflictCount, 0)
  assert.equal(repo.getCallDetail(db,'CALL-0002')!.conflictCount, 1)
  assert.equal(repo.listCalls(db,{labels:true}).total,1)
  const m=buildAnalytics(db,{}).modality
  assert.equal(m.jsdAssessed,2)
  assert.equal(m.jsdConflicts,1)
}))
it('keeps accepted model, final hybrid, and actual reviewed human emotion separate', () => withDb(db => {
  ready(db, 'CALL-0001', [accept(), abstain({ start: 3, end: 6 }), accept({ start: 6, end: 9, text: 'Edited', originalText: 'Before' })])
  verdict(db, 'CALL-0001', 'u0002', 'corrected', 'sad')
  const a = buildAnalytics(db, {})
  assert.equal(a.modelCustomerEmotion.angry, 2); assert.equal(a.customerEmotion.angry, 1); assert.equal(a.customerEmotion.sad, 1)
  assert.equal(a.humanCustomerEmotion.sad, 1); assert.equal(a.humanCustomerEmotion.angry, 0); assert.equal(a.usableCustomerUtterances, 2)
  assert.equal(a.selective.resolvedAbstain, 1); assert.equal(a.selective.unreviewedEdited, 1)
}))
it('separates confirmation actions from label matching and excludes edited inputs from comparison', () => withDb(db => {
  ready(db, 'CALL-0001', [abstain(), accept({ start: 3, end: 6, text: 'Edited', originalText: 'Before' }), accept({ start: 6, end: 9 })])
  verdict(db, 'CALL-0001', 'u0001', 'corrected', 'angry'); verdict(db, 'CALL-0001', 'u0002', 'confirmed', null); verdict(db, 'CALL-0001', 'u0003', 'corrected', 'sad')
  const q = buildAnalytics(db, {}).modelQuality
  assert.equal(q.reviewed, 3); assert.equal(q.confirmationRate, 1/3); assert.equal(q.comparableReviewed, 2); assert.equal(q.labelMatchRate, 0.5); assert.equal(q.editedInputReviews, 1)
  assert.deepEqual(q.topCorrections, [{ from: 'angry', to: 'sad', count: 1 }])
}))
it('does not manufacture negative ratio for all abstain and keeps legacy reviewed unresolved in label queue', () => withDb(db => {
  ready(db, 'CALL-0001', [abstain()]); repo.updateCall(db, 'CALL-0001', { reviewStatus: 'reviewed' })
  const a = buildAnalytics(db, {})
  assert.equal(a.finalCustomerNegativeRatio, null); assert.equal(a.labelQueue[0].negativeRatio, null); assert.equal(a.review.reviewed, 0); assert.equal(a.inconsistentReviewed, 1)
  assert.equal(repo.getCallDetail(db, 'CALL-0001')!.negativeRatio, null)
  assert.equal(a.attentionTotal, repo.listCalls(db, { attention: true }).total)
  assert.equal(a.labelQueueTotal, repo.listCalls(db, { labels: true }).total)
}))
it('distinguishes JSD-assessed and legacy conflict from unavailable modal evidence', () => withDb(db => {
  ready(db, 'CALL-0001', [accept({ lexical: neutral, jsdCrossModal: 0.3, conflictAlert: true }),
    abstain({ start: 3, end: 6, lexical: neutral, metadataStatus: 'incomplete', jsdCrossModal: null, conflictAlert: null, jsdBasis: null }),
    legacy({ start: 6, end: 9, acoustic: {emotion:'angry',confidence:0.8}, lexical: {emotion:'neutral',confidence:0.8} })])
  const m = buildAnalytics(db, {}).modality
  assert.equal(m.utterancesWithBoth, 3); assert.equal(m.assessed, 2); assert.equal(m.unknown, 1); assert.equal(m.conflicts, 2)
  assert.equal(m.jsdAssessed, 1); assert.equal(m.jsdConflicts, 1); assert.equal(m.legacyConflicts, 1)
}))
it('applies date/provenance filters to dashboard audit summaries without transcript payloads', () => withDb(db => {
  ready(db, 'CALL-0001', [legacy()], 'mock', '2026-12-01T23:00:00Z'); ready(db, 'CALL-0002', [legacy()], 'imported', '2026-12-02')
  for (const id of ['CALL-0001','CALL-0002']) repo.insertAuditLog(db, { callId: id, action: 'EDIT', before: {text:'private'}, after: {text:'private2'} })
  const a = buildAnalytics(db, { from: '2026-12-01', to: '2026-12-01', provenance: 'mock' })
  assert.equal(a.totals.calls, 1); assert.equal(a.recentAuditLogs.length, 1); assert.equal(a.recentAuditLogs[0].callId, 'CALL-0001')
  assert.equal(a.recentAuditLogs[0].before, null); assert.equal(a.recentAuditLogs[0].after, null); assert.equal(a.daily.at(-1)?.date, '2026-12-01'); assert.equal(a.daily.at(-1)?.calls, 1)
}))
it('feedback JSONL exports reviewed labels only and preserves model evidence and provenance', () => withDb(db => {
  ready(db, 'CALL-0001', [abstain(), accept({ start: 3, end: 6 })])
  verdict(db, 'CALL-0001', 'u0001', 'corrected', 'sad')
  const lines = exportFeedbackJsonl(db, 'mock').trim().split('\n').map(s => JSON.parse(s))
  assert.equal(lines.length, 1); assert.equal(lines[0].annotation_type, 'reviewer_feedback'); assert.equal(lines[0].human_emotion, 'sad')
  assert.deepEqual(lines[0].probs_cal, angry.probs); assert.deepEqual(lines[0].conformal_set, []); assert.equal(lines[0].conflict_alert, false)
  assert.equal(lines[0].provenance, 'mock'); assert.equal(exportFeedbackJsonl(db, 'real'), '')
}))
it('CSV reports contain vectors, full precision, null-safe fields, and formula-injection protection', () => withDb(db => {
  ready(db, 'CALL-0001', [abstain({ text: '  =1+1', start: 0.001, end: 3.123456, abstainReason: 'CONFORMAL_EMPTY' })])
  const csv = exportReviewsCsv(db, ['CALL-0001'])
  assert.equal(csv.charCodeAt(0), 0xfeff); assert.match(csv, /acoustic_probs,lexical_probs,fused_probs/); assert.match(csv, /0\.001,3\.123456/); assert.match(csv, /' {2}=1\+1/)
  const row = parseUtteranceFile(Buffer.from(csv), 'review.csv', true).utterances[0]
  assert.deepEqual(row.fused?.probs, angry.probs); assert.deepEqual(row.conformalSet, []); assert.equal(row.conflictAlert, false)
  assert.match(exportAnalyticsCsv(db, {}), /decision_known/)
}))
