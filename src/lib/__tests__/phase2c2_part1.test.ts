import { describe, it } from 'vitest'
import assert from 'node:assert/strict'
import { beginInlineEdit, buildInlineEditPatch, hasInlineEditChanges, buildEmotionVerdictPatch, getModalityDistribution, getTranscriptWindow, transcriptPageForSelection, getStudioNoteInput, lexicalUnavailableLabel, unitMetric } from '@/lib/studioEvidence'
import { buildReviewRequestBody, createInitialReviewDraft, getDraftPendingResolutionIds, patchDraftUtterance, patchDraftAssessments, previewDraftUtterances, formatConformalSetVi } from '@/lib/contract'
import { getPreviewVerdict, getPreviewConflictKind } from '@/lib/callPreview'
import { filterStudioUtterances } from '@/lib/studioTimeline'
import type { CallDetail, PredictionDto, UtteranceDto } from '@/types/api'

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


describe('2C-2 Part 1 — evidence and staged editor contracts', () => {
  it('uses confirmation for same-label unedited non-ABSTAIN and explicit correction for another label', () => {
    const u = makeUtterance()
    assert.deepEqual(buildEmotionVerdictPatch(u, 'neutral'), { decision: 'confirmed' })
    assert.deepEqual(buildEmotionVerdictPatch(u, 'sad'), { decision: 'corrected', emotion: 'sad' })
    assert.deepEqual(buildEmotionVerdictPatch(makeUtterance({ decision: null }), 'neutral'), { decision: 'confirmed' })
  })
  it('allows explicit same-label ABSTAIN resolution even with an empty LAC set', () => {
    const u = makeUtterance({ decision: 'ABSTAIN', conformalSet: [] })
    const c = makeCallDetail([u]); const d = patchDraftUtterance(c, createInitialReviewDraft(c), u.id, buildEmotionVerdictPatch(u, 'neutral'))
    assert.deepEqual(buildReviewRequestBody(c,d,true).utterances?.[u.id], { decision:'corrected',emotion:'neutral' })
    assert.deepEqual(getDraftPendingResolutionIds(c,d), [])
    const p = previewDraftUtterances(c,d)[0]
    assert.deepEqual(p.conformalSet, []); assert.equal(p.decision, 'ABSTAIN'); assert.equal(getPreviewVerdict(p).humanEmotion, 'neutral')
  })
  it('supports a human label when no fused prediction is available without pretending to confirm model', () => {
    assert.deepEqual(buildEmotionVerdictPatch(makeUtterance({ fused: null, decision: null }), 'angry'), { decision:'corrected',emotion:'angry' })
  })
  it('edits text once, resets prior verdict and assessments, preserves model evidence', () => {
    const u = makeUtterance({review:{decision:'confirmed',emotion:null,note:'old'}})
    const c = {...makeCallDetail([u]), opStatus:'compliant' as const, emoStatus:'confirmed_calm' as const}
    const edit = {...beginInlineEdit(u), text:'  Không hài lòng  '}
    const result = buildInlineEditPatch(u,edit,true)
    if (!result.ok) throw Error(result.message)
    const d = patchDraftUtterance(c,createInitialReviewDraft(c),u.id,result.patch)
    const p = previewDraftUtterances(c,d)[0]
    assert.equal(p.text,'Không hài lòng'); assert.equal(p.originalText,u.originalText); assert.deepEqual(p.fused,u.fused)
    assert.deepEqual(p.acoustic,u.acoustic); assert.deepEqual(p.lexical,u.lexical); assert.equal(p.gateBeta,u.gateBeta); assert.equal(p.review.decision,null)
    assert.equal(d.opStatus,'unassessed'); assert.equal(d.emoStatus,'unassessed'); assert.deepEqual(getDraftPendingResolutionIds(c,d),[u.id])
  })
  it('chooses a fresh explicit same-label corrected verdict after editing and clears pending', () => {
    const u = makeUtterance(); const c=makeCallDetail([u]); let d=patchDraftUtterance(c,createInitialReviewDraft(c),u.id,{text:'Nội dung mới'})
    const p=previewDraftUtterances(c,d)[0]; const patch=buildEmotionVerdictPatch(p,'neutral',true)
    d=patchDraftUtterance(c,d,u.id,patch)
    assert.deepEqual(buildReviewRequestBody(c,d,true).utterances?.[u.id],{text:'Nội dung mới',decision:'corrected',emotion:'neutral'})
    assert.deepEqual(getDraftPendingResolutionIds(c,d),[])
    assert.equal(getPreviewVerdict(previewDraftUtterances(c,d)[0]).humanEmotion,'neutral')
  })
  it('allows same-label explicit correction on actual draft edit even when legacy original text is unavailable', () => {
    const u=makeUtterance({originalText:null}); const c=makeCallDetail([u]); let d=patchDraftUtterance(c,createInitialReviewDraft(c),u.id,{text:'Khác'})
    const p=previewDraftUtterances(c,d)[0]; assert.equal(p.textEdited,false) // backend only knows edited when orig_text exists
    d=patchDraftUtterance(c,d,u.id,buildEmotionVerdictPatch(p,'neutral',p.text!==u.text))
    assert.deepEqual(buildReviewRequestBody(c,d).utterances?.[u.id],{text:'Khác',decision:'corrected',emotion:'neutral'})
  })
  it('reassesses OP and EMO explicitly after a speaker edit, without modifying model output', () => {
    const u=makeUtterance(); const c={...makeCallDetail([u]),opStatus:'compliant' as const,emoStatus:'confirmed_calm' as const}; const r=buildInlineEditPatch(u,{...beginInlineEdit(u),speaker:'agent'},true)
    if (!r.ok) throw Error(r.message)
    let d=patchDraftUtterance(c,createInitialReviewDraft(c),u.id,r.patch)
    assert.equal(d.opStatus,'unassessed'); assert.equal(d.emoStatus,'unassessed')
    d=patchDraftAssessments(d,{opStatus:'compliant',emoStatus:'confirmed_calm'})
    assert.equal(buildReviewRequestBody(c,d).opStatus,'compliant'); assert.equal(buildReviewRequestBody(c,d).emoStatus,'confirmed_calm')
    assert.equal(previewDraftUtterances(c,d)[0].originalSpeaker,'customer')
  })
  it('rejects erasing saved nonempty transcript without audio but allows audio-only or already empty turns', () => {
    const u=makeUtterance(); const blank={...beginInlineEdit(u),text:'  '}
    assert.equal(buildInlineEditPatch(u,blank,false).ok,false)
    assert.deepEqual(buildInlineEditPatch(u,blank,true),{ok:true,patch:{text:''}})
    const empty=makeUtterance({text:'',originalText:''})
    assert.deepEqual(buildInlineEditPatch(empty,{...beginInlineEdit(empty),speaker:'unknown'},false),{ok:true,patch:{speaker:'unknown'}})
    assert.deepEqual(buildInlineEditPatch(u,blank,false,''),{ok:true,patch:{text:''}}) // revert unsaved text of originally empty turn
  })
  it('rejects stale editor identity or changed base content without dropping text', () => {
    const u=makeUtterance(); const edit={...beginInlineEdit(u),text:'Cần giữ'}
    assert.equal(buildInlineEditPatch({...u,id:'other'},edit,true).ok,false)
    assert.equal(buildInlineEditPatch({...u,text:'new'},edit,true).ok,false)
    assert.equal(buildInlineEditPatch({...u,speaker:'agent'},edit,true).ok,false)
    assert.equal(edit.text,'Cần giữ')
  })
  it('rejects oversized text and invalid speaker; no-op does not create a patch', () => {
    const u=makeUtterance(); const e=beginInlineEdit(u)
    assert.equal(buildInlineEditPatch(u,{...e,text:'x'.repeat(4001)},true).ok,false)
    assert.equal(buildInlineEditPatch(u,{...e,speaker:'invalid' as UtteranceDto['speaker']},true).ok,false)
    assert.deepEqual(buildInlineEditPatch(u,e,true),{ok:true,patch:{}})
    assert.equal(hasInlineEditChanges(e),false); assert.equal(hasInlineEditChanges({...e,text:e.text+' '}),true); assert.equal(hasInlineEditChanges(null),false)
  })
  it('preserves raw reviewer note spaces in input while serializing trimmed note', () => {
    const u=makeUtterance({review:{decision:null,emotion:null,note:'saved'}});const c=makeCallDetail([u]);let d=createInitialReviewDraft(c)
    assert.equal(getStudioNoteInput(u,d),'saved'); assert.equal(getStudioNoteInput(null,d),'')
    d=patchDraftUtterance(c,d,u.id,{note:'Cần xem '}); const p=previewDraftUtterances(c,d)[0]
    assert.equal(p.review.note,'Cần xem'); assert.equal(getStudioNoteInput(p,d),'Cần xem ')
    d=patchDraftUtterance(c,d,u.id,{note:''}); assert.equal(getStudioNoteInput(u,d),'')
  })
  it('distinguishes null prediction and top1-only without fabricating a probability vector', () => {
    assert.deepEqual(getModalityDistribution(null),{kind:'missing'})
    assert.deepEqual(getModalityDistribution({emotion:'sad',confidence:.8}),{kind:'top1_only'})
  })
  it('retains exact provided probabilities, zeros and tiny positive values', () => {
    const p:PredictionDto={emotion:'neutral',confidence:.999,probs:{neutral:.999,happy:.001,sad:0,angry:0}}
    const v=getModalityDistribution(p); assert.equal(v.kind,'provided')
    if(v.kind==='provided') assert.equal(v.probs,p.probs)
  })
  it('rejects malformed, incomplete, extra-label, nonfinite and unnormalized probability vectors', () => {
    const p=makeUtterance().fused!; const bad:unknown[]=[{neutral:.8,happy:.1,sad:.1},{...p.probs,extra:0},{...p.probs,angry:NaN},{...p.probs,sad:-.1},{...p.probs,neutral:.2},[]]
    for (const probs of bad) assert.equal(getModalityDistribution({...p,probs:probs as PredictionDto['probs']}).kind,'invalid')
    assert.equal(getModalityDistribution({...p,confidence:.1}).kind,'invalid')
    assert.equal(getModalityDistribution({...p,emotion:'sad'}).kind,'invalid')
  })
  it('preserves zero vs unknown metrics and LAC null vs []', () => {
    for(const v of [null,undefined,NaN,Infinity,-.01,1.01]) assert.equal(unitMetric(v),null)
    assert.equal(unitMetric(0),0);assert.equal(unitMetric(1),1)
    assert.match(formatConformalSetVi([]),/Tập rỗng/);assert.match(formatConformalSetVi(null),/N\/A/)
  })
  it('uses original model text, not edited text, to explain missing lexical predictions', () => {
    assert.match(lexicalUnavailableLabel(makeUtterance({originalText:'',text:'QA added'})),/gốc trống/)
    assert.doesNotMatch(lexicalUnavailableLabel(makeUtterance({originalText:null,text:''})),/gốc trống/)
    assert.doesNotMatch(lexicalUnavailableLabel(makeUtterance({originalText:'hello',text:''})),/gốc trống/)
  })
  it('keeps explicit model conflict flag semantics independent of JSD magnitude', () => {
    const yes=makeUtterance({conflictAlert:true,jsdCrossModal:.01}); const no=makeUtterance({conflictAlert:false,jsdCrossModal:.99})
    assert.equal(getPreviewConflictKind(yes),'jsd');assert.equal(getPreviewConflictKind(no),null)
    assert.deepEqual(filterStudioUtterances([yes,{...no,id:'u2'}],'conflict').map(u=>u.id),[yes.id])
  })
  it('renders bounded pages and keeps a single edited turn reachable outside selected filter', () => {
    const rows=Array.from({length:5000},(_,i)=>({id:`u${i}`}))
    assert.equal(transcriptPageForSelection(rows,'u4999'),99);assert.equal(transcriptPageForSelection(rows,'absent'),null)
    const p=getTranscriptWindow(rows,rows,99,'u0');assert.equal(p.items.length,50);assert.equal(p.items[49].id,'u4999');assert.equal(p.pinnedEdit?.id,'u0')
    const inPage=getTranscriptWindow(rows,rows,99,'u4999');assert.equal(inPage.pinnedEdit,null)
    const hidden=getTranscriptWindow([],rows,99,'u3');assert.equal(hidden.page,0);assert.equal(hidden.pageCount,1);assert.equal(hidden.pinnedEdit?.id,'u3')
    assert.equal(getTranscriptWindow(rows.slice(0,1),rows,Infinity,'missing').page,0)
  })
})
