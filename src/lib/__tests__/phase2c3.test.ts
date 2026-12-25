import {describe,it} from 'vitest'
import assert from 'node:assert/strict'
import {validateStudioSnapshot,prepareStudioReview,canSwapStudio} from '@/lib/studioReview'
import {createInitialReviewDraft,patchDraftUtterance} from '@/lib/contract'
import type {CallDetail,UtteranceDto} from '@/types/api'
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

const guard={hasOpenInlineEdit:false,isSaving:false,versionConflict:false,reconciliationRequired:false}
describe('Studio integration guards',()=>{
 it('validates call identity, version and required arrays before replacing snapshot',()=>{const c=makeCallDetail([makeUtterance()]);assert.equal(validateStudioSnapshot(c,c.id,3),c);assert.throws(()=>validateStudioSnapshot(c,'other'));assert.throws(()=>validateStudioSnapshot(c,c.id,4));assert.throws(()=>validateStudioSnapshot({...c,version:NaN},c.id));assert.throws(()=>validateStudioSnapshot({...c,moments:null} as unknown as CallDetail,c.id))})
 it('save pending draft without completing; complete blocks missing OP/EMO',()=>{const c=makeCallDetail([makeUtterance({decision:'ABSTAIN'})]);const d=patchDraftUtterance(c,createInitialReviewDraft(c),'u0001',{note:'raw   '});const b=prepareStudioReview(c,d,false,guard);assert.equal(b.baseVersion,3);assert.equal(b.complete,false);assert.throws(()=>prepareStudioReview(c,d,true,guard));assert.equal(d.utterances.u0001.note,'raw   ')})
 it('blocks save after version conflict, uncertain outcome, open editor or lock',()=>{const c=makeCallDetail([makeUtterance()]);const d=patchDraftUtterance(c,createInitialReviewDraft(c),'u0001',{flagged:true});for(const flags of [{versionConflict:true},{reconciliationRequired:true},{hasOpenInlineEdit:true},{isSaving:true},{disabled:true}])assert.throws(()=>prepareStudioReview(c,d,false,{...guard,...flags}));assert.equal(d.baseVersion,3);assert.equal(d.utterances.u0001.flagged,true)})
 it('requires clean draft and ready snapshot for swap',()=>{const c=makeCallDetail([makeUtterance()]);const d=createInitialReviewDraft(c);assert.equal(canSwapStudio(c,d,false,false),true);assert.equal(canSwapStudio(c,d,true,false),false);assert.equal(canSwapStudio(c,patchDraftUtterance(c,d,'u0001',{flagged:true}),false,false),false);assert.equal(canSwapStudio(c,d,false,true),false)})
 it('prevents old-version draft serialization against new snapshot',()=>{const c=makeCallDetail([makeUtterance()]);assert.throws(()=>prepareStudioReview({...c,version:4},createInitialReviewDraft(c),true,guard),/snapshot/)})
})

it('requires OP and EMO even with no pending labels, but allows completion with unresolved ABSTAIN', () => {
  const calm = makeCallDetail([makeUtterance()])
  assert.throws(() => prepareStudioReview(calm,createInitialReviewDraft(calm),true,guard),/OP|EMO/)
  const c = makeCallDetail([makeUtterance({decision:'ABSTAIN'})])
  const draft = { ...createInitialReviewDraft(c), opStatus:'compliant' as const, emoStatus:'confirmed_calm' as const }
  const body = prepareStudioReview(c,draft,true,guard)
  assert.equal(body.complete,true)
  assert.equal(body.utterances,undefined)
  assert.throws(() => prepareStudioReview(c,{...draft,emoStatus:'escalated_risk'},true,guard),/gắn cờ/i)
  const flagged = patchDraftUtterance(c,{...draft,emoStatus:'escalated_risk'},'u0001',{flagged:true})
  assert.equal(prepareStudioReview(c,flagged,true,guard).complete,true)
})
