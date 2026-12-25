import { describe, it } from 'vitest'
import assert from 'node:assert/strict'
import { nextMomentRelevance, resolveMomentDraftView, getQaCompletionBlockReason, getQaSaveBlockReason, formatAuditPayloadSafe, getAuditActionLabelVi, paginateAuditLogs, getMomentDraftSafety, getAuditLimit, validateStudioAuditLogs, isUncertainReviewOutcome } from '@/lib/studioReviewTabs'
import { ApiError } from '@/lib/api'
import { buildReviewRequestBody, createInitialReviewDraft, patchDraftUtterance, patchDraftAssessments, getDraftPendingResolutionIds } from '@/lib/contract'
import type { MomentDto, MomentReviewPatch, CallDetail, UtteranceDto, AuditLogEntry } from '@/types/api'

function makeMoment(overrides: Partial<MomentDto> = {}): MomentDto {
  return {
    id: 'escalation:u0004',
    type: 'escalation',
    start: 20,
    end: 28,
    emotion: 'angry',
    fromEmotion: 'neutral',
    description: 'Khách hàng chuyển sang tức giận.',
    utteranceIds: ['u0003', 'u0004'],
    relevance: null,
    note: '',
    ...overrides,
  }
}

function makeUtterance(overrides: Partial<UtteranceDto> = {}): UtteranceDto {
  return {
    id: 'u0001',
    idx: 0,
    speaker: 'customer',
    originalSpeaker: 'customer',
    text: 'Xin chào',
    originalText: 'Xin chào',
    start: 0,
    end: 4,
    acoustic: { emotion: 'neutral', confidence: 0.8, probs: { neutral: 0.8, happy: 0.1, sad: 0.05, angry: 0.05 } },
    lexical: { emotion: 'neutral', confidence: 0.82, probs: { neutral: 0.82, happy: 0.1, sad: 0.04, angry: 0.04 } },
    fused: { emotion: 'neutral', confidence: 0.81, probs: { neutral: 0.81, happy: 0.1, sad: 0.05, angry: 0.04 } },
    agreement: 'high',
    gateBeta: 0.14,
    jsdCrossModal: 0.01,
    jsdBasis: 'calibrated_probs',
    asrConf: 0.9,
    reliabilityScore: 0.75,
    conformalSet: ['neutral'],
    decision: 'AUTO_ACCEPT',
    abstainReason: null,
    conflictAlert: false,
    metadataStatus: 'complete',
    review: { decision: null, emotion: null, note: '' },
    flagged: false,
    textEdited: false,
    speakerEdited: false,
    ...overrides,
  }
}

function makeCallDetail(utterances: UtteranceDto[]): CallDetail {
  return {
    id: 'CALL-0001',
    title: 'Test call',
    agentName: 'NV A',
    customerName: 'KH B',
    callDate: '2026-12-02T10:00:00.000Z',
    duration: 20,
    source: 'upload',
    provenance: 'real',
    status: 'ready',
    stage: null,
    progress: 100,
    error: null,
    priority: 'medium',
    riskScore: 42,
    dominantEmotion: 'neutral',
    negativeRatio: 0,
    momentCount: 0,
    disagreementCount: 0,
    abstainCount: 0,
    conflictCount: 0,
    unreviewedAbstainCount: 0,
    reviewStatus: 'unreviewed',
    opStatus: 'unassessed',
    emoStatus: 'unassessed',
    hasAudio: true,
    utteranceCount: utterances.length,
    reviewedCount: 0,
    updatedAt: '2026-12-02T10:00:00.000Z',
    agentChannel: 0,
    channels: 2,
    speakerSource: 'channel',
    audioUrl: '/api/calls/CALL-0001/audio',
    audioName: 'test.wav',
    peaks: [0.1, 0.5],
    stageLog: [],
    attempts: 1,
    overallNote: '',
    reviewedAt: null,
    version: 3,
    avgConfidence: 0.81,
    escalationCount: 0,
    recoveryCount: 0,
    utterances,
    moments: [],
    auditLogs: [],
  }
}


describe('Package 2C-2 Part 2 — Moments, QA Verdict & Audit Log helpers', () => {
  it('preserves nullable moment relevance (true, false, null) and raw note whitespace while typing', () => {
    const moment = makeMoment({ relevance: null, note: 'Gốc' })
    assert.deepEqual(resolveMomentDraftView(moment, {}), {
      relevance: null,
      note: 'Gốc',
      isDirty: false,
    })

    // Toggling active choice resets cleanly to null
    assert.equal(nextMomentRelevance(null, true), true)
    assert.equal(nextMomentRelevance(true, true), null)
    assert.equal(nextMomentRelevance(true, false), false)
    assert.equal(nextMomentRelevance(false, false), null)

    // Trailing whitespace in note is preserved during typing without marking whitespace-only trim differences incorrectly
    const patches: Record<string, MomentReviewPatch> = {
      [moment.id]: { relevance: true, note: 'Cần nghe lại   ' },
    }
    const view = resolveMomentDraftView(moment, patches)
    assert.equal(view.relevance, true)
    assert.equal(view.note, 'Cần nghe lại   ')
    assert.equal(view.isDirty, true)
  })

  it('blocks QA review completion when call is not ready, inline editor is open, saving, or the OP/EMO assessment is incomplete', () => {
    assert.ok(
      getQaCompletionBlockReason({
        callStatus: 'processing',
        opStatus:'compliant', emoStatus:'confirmed_calm', hasFlaggedEvidence:false,
        hasOpenInlineEdit: false,
        isSaving: false,
      })?.includes('Sẵn sàng'),
    )

    assert.ok(
      getQaCompletionBlockReason({
        callStatus: 'ready',
        opStatus:'compliant', emoStatus:'confirmed_calm', hasFlaggedEvidence:false,
        hasOpenInlineEdit: true,
        isSaving: false,
      })?.includes('inline'),
    )

    assert.ok(
      getQaCompletionBlockReason({
        callStatus: 'ready',
        opStatus:'unassessed', emoStatus:'unassessed', hasFlaggedEvidence:false,
        hasOpenInlineEdit: false,
        isSaving: false,
      })?.includes('OP và EMO'),
    )

    assert.ok(
      getQaCompletionBlockReason({
        callStatus: 'ready',
        opStatus:'compliant', emoStatus:'confirmed_calm', hasFlaggedEvidence:false,
        hasOpenInlineEdit: false,
        isSaving: true,
      })?.includes('Đang lưu'),
    )

    assert.equal(
      getQaCompletionBlockReason({
        callStatus: 'ready',
        opStatus:'compliant', emoStatus:'confirmed_calm', hasFlaggedEvidence:false,
        hasOpenInlineEdit: false,
        isSaving: false,
      }),
      null,
    )
  })

  it('renders audit payloads safely with bounded truncation and bounded pagination', () => {
    assert.equal(formatAuditPayloadSafe(null), null)
    assert.equal(formatAuditPayloadSafe(undefined), null)
    assert.equal(getAuditActionLabelVi('SWAP_SPEAKERS'), 'Đảo vai Khách hàng ↔ Nhân viên')
    assert.equal(getAuditActionLabelVi('CUSTOM_ACTION'), 'CUSTOM_ACTION')

    const longStr = 'a'.repeat(600)
    const truncated = formatAuditPayloadSafe(longStr, 100)!
    assert.equal(truncated.length, 101)
    assert.ok(truncated.endsWith('…'))

    const circular: Record<string, unknown> = {}
    circular.self = circular
    assert.equal(formatAuditPayloadSafe(circular), '[Không thể hiển thị dữ liệu JSON]')

    const items = Array.from({ length: 45 }, (_, i) => i + 1)
    const p1 = paginateAuditLogs(items, 1, 20)
    assert.equal(p1.safePage, 1)
    assert.equal(p1.totalPages, 3)
    assert.equal(p1.pageItems.length, 20)

    const pOut = paginateAuditLogs(items, 99, 20)
    assert.equal(pOut.safePage, 3)
    assert.deepEqual(pOut.pageItems, [41, 42, 43, 44, 45])

    const empty = paginateAuditLogs([], 2, 20)
    assert.equal(empty.safePage, 1)
    assert.equal(empty.totalPages, 1)
    assert.deepEqual(empty.pageItems, [])
  })
})
const readyGuard = { callStatus: 'ready' as const, opStatus:'compliant' as const, emoStatus:'confirmed_calm' as const, hasFlaggedEvidence:false, hasOpenInlineEdit: false, isSaving: false, isDirty: true }
function callFixture() {
  const call = makeCallDetail([makeUtterance({id:'u0001'})])
  return { ...call, moments: [makeMoment({id:'m1'})] }
}
function auditRow(overrides: Partial<AuditLogEntry> = {}): AuditLogEntry {
  return { id:1, callId:'CALL-0001', utteranceId:'u0001', actor:'qa_reviewer', action:'REVIEW_UTTERANCE', before:null, after:{note:'test'}, createdAt:'2026-12-03T00:00:00Z', ...overrides }
}

describe('2C-2 Part 2 — hardened review and bounded audit', () => {
  it('preserves explicit null and false relevance even for note-only edits; trim is for serialization only', () => {
    const m = makeMoment({ relevance: false, note:'Gốc' })
    assert.deepEqual(resolveMomentDraftView(m, {[m.id]:{relevance:null,note:'Gốc  '}}), {relevance:null,note:'Gốc  ',isDirty:true})
    assert.deepEqual(resolveMomentDraftView(m, {[m.id]:{relevance:false,note:'Gốc  '}}), {relevance:false,note:'Gốc  ',isDirty:false})
    const c = callFixture(), d = createInitialReviewDraft(c)
    d.moments.m1 = {relevance:false,note:'  Cần xem lại  '}
    assert.equal(resolveMomentDraftView(c.moments[0],d.moments).note,'  Cần xem lại  ')
    assert.deepEqual(buildReviewRequestBody(c,d).moments?.m1,{relevance:false,note:'Cần xem lại'})
  })
  it('detects actual role edits and dirty moment overrides using the audited serializer', () => {
    const c = callFixture(), d = createInitialReviewDraft(c)
    d.moments.m1 = {relevance:true,note:'Quan trọng'}
    const next = patchDraftUtterance(c,d,'u0001',{speaker:'agent'})
    assert.deepEqual(getMomentDraftSafety(c,next),{hasSpeakerDraftChanges:true,hasTranscriptDraftChanges:false,dirtyMomentIds:['m1'],mixedMomentRoleEdits:true})
    assert.ok(getQaSaveBlockReason({...readyGuard,mixedMomentRoleEdits:true})?.includes('đổi vai'))
    assert.ok(getQaCompletionBlockReason({...readyGuard,mixedMomentRoleEdits:true}))
    assert.deepEqual(next.moments.m1,d.moments.m1)
  })
  it('allows role edits after explicit moment undo, and ignores no-op role changes', () => {
    const c = callFixture(), d = createInitialReviewDraft(c)
    d.moments.m1 = {relevance:true}
    const swapped = patchDraftUtterance(c,d,'u0001',{speaker:'agent'})
    const restored = patchDraftUtterance(c,swapped,'u0001',{speaker:'customer'})
    assert.equal(getMomentDraftSafety(c,restored).mixedMomentRoleEdits,false)
    const undo = {...swapped,moments:{m1:{relevance:c.moments[0].relevance,note:c.moments[0].note}}}
    assert.deepEqual(getMomentDraftSafety(c,undo).dirtyMomentIds,[])
    assert.equal(getMomentDraftSafety(c,undo).mixedMomentRoleEdits,false)
  })
  it('allows transcript-only and moment edits without recomputing model evidence; assessments reset and remain independent', () => {
    const c = {...callFixture(),opStatus:'violation' as const,emoStatus:'escalated_risk' as const}
    const d = createInitialReviewDraft(c)
    d.moments.m1 = {relevance:false,note:'QA  '}
    const edited = patchDraftUtterance(c,d,'u0001',{text:'Nội dung mới'})
    assert.equal(getMomentDraftSafety(c,edited).hasTranscriptDraftChanges,true)
    assert.equal(getMomentDraftSafety(c,edited).mixedMomentRoleEdits,false)
    assert.equal(edited.opStatus,'unassessed')
    assert.equal(edited.emoStatus,'unassessed')
    const assessed=patchDraftAssessments(edited,{opStatus:'compliant'})
    assert.equal(assessed.emoStatus,'unassessed')
    assert.equal(c.moments[0].relevance,null)
    assert.deepEqual(getDraftPendingResolutionIds(c,assessed),['u0001'])
  })
  it('refuses calculating draft safety against another version', () => {
    const c=callFixture(), d=createInitialReviewDraft(c)
    assert.throws(()=>getMomentDraftSafety({...c,version:c.version+1},d),/snapshot/)
  })
  it('allows saving in-progress with missing assessments but not completing; no new data cannot save', () => {
    assert.equal(getQaSaveBlockReason({...readyGuard,emoStatus:'unassessed'}),null)
    assert.ok(getQaCompletionBlockReason({...readyGuard,emoStatus:'unassessed'}))
    assert.ok(getQaSaveBlockReason({...readyGuard,isDirty:false}))
    assert.equal(getQaCompletionBlockReason({...readyGuard,isDirty:false}),null)
    assert.ok(getQaCompletionBlockReason({...readyGuard,isDirty:false,alreadyReviewed:true}))
  })
  it('blocks both write actions for conflict, uncertain result, stale draft, disabled and saving', () => {
    for(const patch of [{versionConflict:true},{reconciliationRequired:true},{invalidDraft:true},{disabled:true},{isSaving:true},{hasOpenInlineEdit:true},{callStatus:'failed' as const}]) {
      assert.ok(getQaSaveBlockReason({...readyGuard,...patch}))
      assert.ok(getQaCompletionBlockReason({...readyGuard,...patch}))
    }
  })
  it('classifies actual transport outcomes without retrying writes', () => {
    for (const status of [0,200,202,408,500,502,503,504]) assert.equal(isUncertainReviewOutcome(new ApiError('test',{status})),true)
    for (const status of [400,404,409,413,422]) assert.equal(isUncertainReviewOutcome(new ApiError('test',{status})),false)
    assert.equal(isUncertainReviewOutcome(new Error('network')),true)
  })
  it('bounds pagination with nonfinite input, huge pages, zero and decimals', () => {
    const rows=Array.from({length:200},(_,i)=>i)
    assert.equal(paginateAuditLogs(rows,NaN,Infinity).pageItems.length,20)
    assert.equal(paginateAuditLogs(rows,Infinity,100000).pageItems.length,50)
    assert.equal(paginateAuditLogs(rows,-8,0).pageItems.length,1)
    assert.deepEqual(paginateAuditLogs(rows,2.8,5.5).pageItems,[5,6,7,8,9])
    assert.equal(getAuditLimit(500),200)
    assert.equal(getAuditLimit(NaN),50)
    assert.equal(getAuditLimit(0),1)
  })
  it('rejects wrong-call, duplicate, malformed or over-limit audit responses', () => {
    const row=auditRow()
    assert.deepEqual(validateStudioAuditLogs([row],row.callId),[row])
    assert.throws(()=>validateStudioAuditLogs([row], 'CALL-0002'))
    assert.throws(()=>validateStudioAuditLogs([row,row],row.callId))
    assert.throws(()=>validateStudioAuditLogs([{...row,id:0}],row.callId))
    assert.throws(()=>validateStudioAuditLogs([row,{...row,id:2}],row.callId,1))
    assert.throws(()=>validateStudioAuditLogs(null,row.callId))
  })
  it('renders unknown audit actions as text even for prototype keys', () => {
    for(const key of ['__proto__','constructor','toString','UNKNOWN']) assert.equal(getAuditActionLabelVi(key),key)
  })
  it('bounds deep, broad, cyclic and oversized previews without invoking object getters', () => {
    let deep: unknown='last'
    for(let i=0;i<2000;i++) deep={nested:deep}
    assert.ok(formatAuditPayloadSafe(deep,200)?.includes('…'))
    assert.ok(formatAuditPayloadSafe(Array(100000).fill('x'),100)?.includes('…'))
    assert.equal(formatAuditPayloadSafe('x'.repeat(10000),Infinity)?.length,421)
    assert.equal(formatAuditPayloadSafe('',100),'""')
    let accessed=false
    const bad={get hidden(){accessed=true;throw new Error('getter')}}
    assert.ok(formatAuditPayloadSafe(bad)?.includes('rút gọn'))
    assert.equal(accessed,false)
  })
})
