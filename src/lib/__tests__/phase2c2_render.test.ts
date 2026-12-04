// Native React static-rendering smoke tests; no additional dependencies or DOM shim.
import { describe, it } from 'vitest'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ApiError } from '@/lib/api'
import { createInitialReviewDraft, getDraftPendingResolutionIds, hasDirtyDraft, patchDraftUtterance, previewDraftUtterances, type ReviewDraftState } from '@/lib/contract'
import { MomentsAndSummaryTab } from '@/components/studio/MomentsAndSummaryTab'
import { QaVerdictTab, type QaVerdictTabProps } from '@/components/studio/QaVerdictTab'
import { AuditLogTab } from '@/components/studio/AuditLogTab'
import type { CallDetail, MomentDto, UtteranceDto, AuditLogEntry } from '@/types/api'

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



function callFixture(): CallDetail {
  const call = makeCallDetail([makeUtterance({id:'u0001', decision:'ABSTAIN', conformalSet:[]})])
  return {...call, momentCount:1, dominantEmotion:null, negativeRatio:null, abstainCount:1, moments:[makeMoment({id:'m1'})]}
}
function auditRow(overrides: Partial<AuditLogEntry> = {}): AuditLogEntry {
  return { id:1, callId:'CALL-0001', utteranceId:'u0001', actor:'qa_reviewer', action:'REVIEW_UTTERANCE', before:null, after:{note:'test'}, createdAt:'2026-12-03T00:00:00Z', ...overrides }
}
function renderQa(call: CallDetail, draft: ReviewDraftState, overrides: Partial<QaVerdictTabProps> = {}): string {
  return renderToStaticMarkup(createElement(QaVerdictTab, {call,draft,
    projectedUtterances:previewDraftUtterances(call,draft), pendingResolutionIds:getDraftPendingResolutionIds(call,draft),
    isDirty:hasDirtyDraft(call,draft),hasOpenInlineEdit:false,isSaving:false,submitError:null,
    onChangeAssessments:()=>{},onChangeActor:()=>{},onChangeOverallNote:()=>{},onJumpToUtterance:()=>{},onSaveDraft:()=>{},onCompleteReview:()=>{}, ...overrides}))
}
function disabledButton(html:string, label:string): boolean {
  const button = (html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? []).find(b=>b.includes(label))
  assert.ok(button, `missing ${label}`)
  return /\sdisabled(?:=""|="disabled"|[\s>])/.test(button.split('>')[0]+'>')
}

describe('2C-2 Part 2 — native React static rendering',()=>{
  it('uses stored model N/A, labels top1 confidence, and preserves raw moment notes',()=>{
    const c=callFixture()
    const html=renderToStaticMarkup(createElement(MomentsAndSummaryTab,{call:c,draftMoments:{m1:{relevance:false,note:'Cần xem  '}},onPatchMoment:()=>{},onSeekMoment:()=>{}}))
    assert.match(html,/Top-1 confidence trung bình/)
    assert.match(html,/kể cả ABSTAIN/)
    assert.match(html,/N\/A/)
    assert.match(html,/value="Cần xem  "/)
    assert.match(html,/Không liên quan/)
  })
  it('locks moment edits after role change but offers explicit undo of dirty review',()=>{
    const c=callFixture()
    const html=renderToStaticMarkup(createElement(MomentsAndSummaryTab,{call:c,draftMoments:{m1:{relevance:true,note:'Nháp'}},hasSpeakerDraftChanges:true,onPatchMoment:()=>{},onSeekMoment:()=>{}}))
    assert.match(html,/Không gửi đồng thời với đổi vai/)
    assert.equal(disabledButton(html,'Liên quan'),true)
    assert.equal(disabledButton(html,'Hoàn tác nháp điểm nóng này'),false)
  })
  it('allows draft save with pending ABSTAIN but blocks completion; bounds pending links',()=>{
    const c=callFixture(),d=createInitialReviewDraft(c);d.overallNote='Nháp '
    const html=renderQa(c,d,{pendingResolutionIds:Array.from({length:100},(_,i)=>`u${i}`)})
    assert.equal(disabledButton(html,'Lưu nháp'),false)
    assert.equal(disabledButton(html,'Hoàn tất thẩm định'),true)
    assert.equal((html.match(/Đi tới u/g)??[]).length,20)
    assert.match(html,/Nháp <\/textarea>/)
  })
  it('blocks both writes after stale version, mixed role edits, or uncertain outcome',()=>{
    const c=callFixture(),d=createInitialReviewDraft(c);d.overallNote='Nháp'
    const mixed=patchDraftUtterance(c,{...d,moments:{m1:{relevance:true}}},'u0001',{speaker:'agent'})
    const variants=[renderQa(c,d,{submitError:new ApiError('x',{status:409,code:'version_conflict',currentVersion:4})}),renderQa(c,d,{reconciliationRequired:true}),renderQa(c,mixed)]
    for(const html of variants){assert.equal(disabledButton(html,'Lưu nháp'),true);assert.equal(disabledButton(html,'Hoàn tất thẩm định'),true)}
  })
  it('renders bounded committed audit history, escapes text and rejects a wrong-call response',()=>{
    const rows=Array.from({length:50},(_,i)=>auditRow({id:i+1,actor:'<script>actor</script>',utteranceId:'old-id',after:{note:'<img src=x>'}}))
    const props={callId:'CALL-0001',auditLogs:rows,requestedLimit:50,validUtteranceIds:['u0001'],hasUnsavedDraft:true,onSelectUtterance:()=>{}}
    const html=renderToStaticMarkup(createElement(AuditLogTab,props))
    assert.match(html,/50 bản ghi đã tải/)
    assert.match(html,/Có thể còn bản ghi cũ hơn/)
    assert.equal((html.match(/Người thao tác \(tên tự khai\)/g)??[]).length,20)
    assert.match(html,/&lt;script&gt;actor&lt;\/script&gt;/)
    assert.doesNotMatch(html,/<script>/)
    assert.doesNotMatch(html,/<button[^>]*>old-id<\/button>/)
    const wrong=renderToStaticMarkup(createElement(AuditLogTab,{...props,auditLogs:[auditRow({callId:'CALL-0002'})]}))
    assert.match(wrong,/Không thể tải lịch sử audit/)
    assert.doesNotMatch(wrong,/qa_reviewer/)
  })
})
