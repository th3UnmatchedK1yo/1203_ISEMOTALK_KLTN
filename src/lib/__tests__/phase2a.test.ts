import { afterEach, describe, it } from 'vitest'
import assert from 'node:assert/strict'
import {
  ApiError, analyticsCsvUrl, callAudioUrl, callExportCsvUrl, callExportJsonUrl,
  deleteCall, feedbackJsonlUrl, getCallDetail, listCalls, reviewsCsvUrl,
  submitCallReview, uploadCall, importCallResults, checkInferenceReadiness,
  getSystemStatus, manualSystemStatusQueryOptions, swapCallSpeakers, retryCall, getAnalytics, getAuditLogs, getCallAuditLogs,
} from '../api'
import {
  buildReviewRequestBody, classifyMetadataKind, createInitialReviewDraft,
  formatConformalSetVi, formatPercent01, formatRiskScore, formatSecondsClock,
  getPendingResolutionIds, isPendingResolution, resolveFinalEmotion, summarizeSystemStatus,
  patchDraftUtterance, patchDraftAssessments, getDraftPendingResolutionIds, hasDirtyDraft,
  previewDraftUtterances, ReviewDraftConflict, hasModalConflict, getAbstainReasonLabelVi,
} from '../contract'
import type { CallDetail, SystemStatusResponse, UtteranceDto } from '../../types/api'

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

function legacy(overrides: Partial<UtteranceDto> = {}): UtteranceDto {
  return makeUtterance({
    acoustic: { emotion: 'angry', confidence: 0.8 }, lexical: { emotion: 'happy', confidence: 0.8 },
    fused: { emotion: 'angry', confidence: 0.8 }, agreement: 'conflict', metadataStatus: null,
    decision: null, conformalSet: null, gateBeta: null, reliabilityScore: null,
    jsdCrossModal: null, jsdBasis: null, conflictAlert: null, asrConf: null, ...overrides,
  })
}

describe('Phase 2A Contract v2 pure helpers', () => {
  it('preserves zero and distinguishes empty from missing conformal sets', () => {
    assert.equal(formatPercent01(null), 'N/A')
    assert.equal(formatPercent01(0), '0.0%')
    assert.equal(formatPercent01(1), '100.0%')
    assert.equal(formatPercent01(80), 'N/A')
    assert.equal(formatRiskScore(null), 'N/A')
    assert.equal(formatRiskScore(0), '0/85')
    assert.match(formatConformalSetVi(null), /N\/A/)
    assert.doesNotMatch(formatConformalSetVi(null), /Legacy/)
    assert.match(formatConformalSetVi([]), /Tập rỗng/)
    assert.equal(formatConformalSetVi(['angry', 'happy']), 'Tức giận, Vui')
    assert.equal(formatSecondsClock(65.9), '01:05')
  })

  it('distinguishes complete, mock, incomplete, legacy and not predicted', () => {
    assert.equal(classifyMetadataKind(makeUtterance()), 'complete')
    assert.equal(classifyMetadataKind(makeUtterance({ metadataStatus: 'mock' })), 'mock')
    assert.equal(classifyMetadataKind(makeUtterance({ metadataStatus: 'incomplete' })), 'incomplete')
    assert.equal(classifyMetadataKind(makeUtterance({ conformalSet: null })), 'incomplete')
    assert.equal(classifyMetadataKind(makeUtterance({ metadataStatus: null })), 'incomplete')
    assert.equal(classifyMetadataKind(legacy()), 'legacy')
    assert.equal(classifyMetadataKind(legacy({ asrConf: 0.9 })), 'legacy')
    assert.equal(classifyMetadataKind(legacy({ decision: 'ABSTAIN' })), 'incomplete')
    assert.equal(classifyMetadataKind(legacy({ fused: null, acoustic: null, lexical: null })), 'unavailable')
    assert.equal(classifyMetadataKind(makeUtterance({ text: '', originalText: '', lexical: null, gateBeta: 0, jsdCrossModal: null, jsdBasis: null, asrConf: null, conflictAlert: false })), 'complete')
    assert.notEqual(getAbstainReasonLabelVi('MODEL_METADATA_UNAVAILABLE'), 'MODEL_METADATA_UNAVAILABLE')
  })

  it('matches backend pending-resolution and hybrid final verdict rules', () => {
    const accept = makeUtterance({ id: 'u1' })
    const abstain = makeUtterance({ id: 'u2', decision: 'ABSTAIN', conformalSet: ['angry', 'happy'] })
    const resolved = makeUtterance({ id: 'u3', decision: 'ABSTAIN', conformalSet: [], review: { decision: 'corrected', emotion: 'sad', note: '' } })
    const edited = makeUtterance({ id: 'u4', textEdited: true })
    const noFused = makeUtterance({ id: 'u5', textEdited: true, fused: null, decision: null })
    assert.equal(isPendingResolution(accept), false)
    assert.equal(isPendingResolution(noFused), false)
    assert.deepEqual(getPendingResolutionIds([accept, abstain, resolved, edited, noFused]), ['u2', 'u4'])
    assert.deepEqual([accept, abstain, resolved, edited, noFused].map(resolveFinalEmotion), ['neutral', null, 'sad', null, null])
    assert.equal(resolveFinalEmotion(legacy()), 'angry')
  })

  it('does not treat legacy disagreement or absent JSD as a v2 conflict', () => {
    assert.equal(hasModalConflict(makeUtterance({ conflictAlert: false, jsdCrossModal: 0.8 })), false)
    assert.equal(hasModalConflict(makeUtterance({ conflictAlert: true })), true)
    assert.equal(hasModalConflict(makeUtterance({ conflictAlert: null, jsdCrossModal: 0.25 })), false)
    assert.equal(hasModalConflict(makeUtterance({ conflictAlert: null, jsdCrossModal: 0.250001 })), true)
    assert.equal(hasModalConflict(makeUtterance({ conflictAlert: null, jsdCrossModal: null, agreement: 'conflict' })), false)
    assert.equal(hasModalConflict(legacy()), true)
    assert.equal(hasModalConflict(legacy({ acoustic: null })), false)
    assert.equal(hasModalConflict(makeUtterance({ lexical: null, conflictAlert: false })), false)
  })

  it('separates unchecked, checking, offline, degraded, mock, mixed and real readiness', () => {
    const c = { adapter: 'checkpoint', ready: true, mock: false, detail: 'ok' }
    const data: SystemStatusResponse = { api: 'ok', inference: { reachable: true, status: 'ok', mode: 'real', device: 'cpu', ffmpeg: true, components: { asr: c, diarization: c, ser: c } } }
    assert.equal(summarizeSystemStatus(undefined, false).tone, 'unchecked')
    assert.equal(summarizeSystemStatus(undefined, false, true).tone, 'checking')
    assert.equal(summarizeSystemStatus(undefined, true).tone, 'offline')
    assert.equal(summarizeSystemStatus({ api: 'ok', inference: { reachable: false, error: 'ECONNREFUSED' } }, false).tone, 'offline')
    assert.equal(summarizeSystemStatus(data, false).tone, 'real')
    assert.equal(summarizeSystemStatus(data, false).ready, true)
    if (!data.inference.reachable) throw new Error('fixture')
    for (const mode of ['mixed', 'mock'] as const) {
      assert.equal(summarizeSystemStatus({ ...data, inference: { ...data.inference, mode } }, false).tone, mode)
    }
    const degraded: SystemStatusResponse = { ...data, inference: { ...data.inference, components: { ...data.inference.components, ser: { ...c, ready: false } } } }
    assert.equal(summarizeSystemStatus(degraded, false).tone, 'degraded')
    assert.equal(summarizeSystemStatus(degraded, false).ready, false)
    assert.equal(summarizeSystemStatus({ api: 'ok' } as SystemStatusResponse, false).tone, 'degraded')
  })

  it('shows checking during a manual re-check even with a cached ready or error result', () => {
    const c = { adapter: 'mock', ready: true, mock: true, detail: 'ok' }
    const data: SystemStatusResponse = { api: 'ok', inference: { reachable: true, status: 'ok', mode: 'mock', device: 'cpu', ffmpeg: true, components: { asr: c, diarization: c, ser: c } } }
    assert.equal(summarizeSystemStatus(data, false).tone, 'mock')
    assert.deepEqual([summarizeSystemStatus(data, false, true).tone, summarizeSystemStatus(data, true, true).tone, summarizeSystemStatus(undefined, true, true).tone], ['checking', 'checking', 'checking'])
    assert.equal(summarizeSystemStatus(data, false, true).ready, false)
    assert.equal(summarizeSystemStatus(data, true, false).tone, 'offline')
  })

  it('omits inherited verdict after transcript edit and retains locked version', () => {
    const call = makeCallDetail([makeUtterance({ id: 'u1', review: { decision: 'confirmed', emotion: null, note: '' } })])
    const draft = createInitialReviewDraft(call, 'qa_linh')
    draft.utterances.u1 = { text: 'Xin chào anh!', decision: 'confirmed' }
    draft.opStatus = 'compliant'
    const body = buildReviewRequestBody(call, draft, false)
    assert.equal(body.baseVersion, 3)
    assert.equal(body.actor, 'qa_linh')
    assert.equal(body.opStatus, 'compliant')
    assert.deepEqual(body.utterances?.u1, { text: 'Xin chào anh!' })
    assert.deepEqual(getDraftPendingResolutionIds(call, draft), ['u1'])
  })

  it('keeps explicit reconfirmation of the same label after changing transcript', () => {
    const call = makeCallDetail([makeUtterance({ id: 'u1', review: { decision: 'confirmed', emotion: null, note: '' } })])
    let draft = patchDraftUtterance(call, createInitialReviewDraft(call), 'u1', { text: 'Xin chào anh!' })
    assert.deepEqual(getDraftPendingResolutionIds(call, draft), ['u1'])
    draft = patchDraftUtterance(call, draft, 'u1', { decision: 'confirmed' })
    assert.deepEqual(buildReviewRequestBody(call, draft).utterances?.u1, { text: 'Xin chào anh!', decision: 'confirmed' })
    assert.deepEqual(getDraftPendingResolutionIds(call, draft), [])
    assert.equal(resolveFinalEmotion(previewDraftUtterances(call, draft)[0]), 'neutral')
    assert.equal(call.utterances[0].text, 'Xin chào')
  })

  it('keeps explicit same corrected label and clears it after a second edit', () => {
    const call = makeCallDetail([makeUtterance({ id: 'u1', review: { decision: 'corrected', emotion: 'sad', note: '' } })])
    let draft = patchDraftUtterance(call, createInitialReviewDraft(call), 'u1', { text: 'Bản sửa 1' })
    draft = patchDraftUtterance(call, draft, 'u1', { decision: 'corrected', emotion: 'sad' })
    assert.deepEqual(buildReviewRequestBody(call, draft).utterances?.u1, { text: 'Bản sửa 1', decision: 'corrected', emotion: 'sad' })
    draft = patchDraftUtterance(call, draft, 'u1', { text: 'Bản sửa 2' })
    assert.deepEqual(buildReviewRequestBody(call, draft).utterances?.u1, { text: 'Bản sửa 2' })
    assert.deepEqual(getDraftPendingResolutionIds(call, draft), ['u1'])
  })

  it('rejects snapshot version or call ID mismatch and unknown IDs without mutating the draft', () => {
    const call = makeCallDetail([makeUtterance()])
    const draft = patchDraftUtterance(call, createInitialReviewDraft(call), 'u0001', { note: 'QA note' })
    assert.throws(() => buildReviewRequestBody({ ...call, version: 4 }, draft), ReviewDraftConflict)
    assert.throws(() => buildReviewRequestBody({ ...call, id: 'CALL-2' }, draft), ReviewDraftConflict)
    assert.throws(() => patchDraftUtterance(call, draft, 'missing', { note: 'x' }))
    assert.equal(draft.baseVersion, 3)
    assert.equal(draft.utterances.u0001.note, 'QA note')
    assert.equal(hasDirtyDraft({ ...call, version: 4 }, draft), true)
  })

  it('preserves existing moment notes and treats effective no-op patches as clean', () => {
    const call = makeCallDetail([makeUtterance()])
    call.moments = [{ id: 'm1', type: 'modality_disagreement', start: 0, end: 4, emotion: null, fromEmotion: null, description: 'Test', utteranceIds: ['u0001'], relevance: true, note: 'keep me' }]
    const draft = createInitialReviewDraft(call)
    draft.utterances.u0001 = { text: 'Xin chào', note: '' }
    draft.moments.m1 = { relevance: true }
    assert.equal(hasDirtyDraft(call, draft), false)
    draft.moments.m1 = { relevance: false }
    assert.equal(hasDirtyDraft(call, draft), true)
    assert.deepEqual(buildReviewRequestBody(call, draft).moments?.m1, { relevance: false })
    draft.moments.m1.note = ''
    assert.deepEqual(buildReviewRequestBody(call, draft).moments?.m1, { relevance: false, note: '' })
  })

  it('resets OP/EMO on evidence edit and permits explicit same-value reassessment', () => {
    const call = { ...makeCallDetail([makeUtterance()]), opStatus: 'compliant' as const, emoStatus: 'confirmed_calm' as const }
    let draft = patchDraftUtterance(call, createInitialReviewDraft(call), 'u0001', { speaker: 'agent' })
    assert.equal(draft.opStatus, 'unassessed')
    assert.equal(draft.emoStatus, 'unassessed')
    draft = patchDraftAssessments(draft, { opStatus: 'compliant', emoStatus: 'confirmed_calm' })
    assert.equal(buildReviewRequestBody(call, draft).opStatus, 'compliant')
    assert.equal(buildReviewRequestBody(call, draft).emoStatus, 'confirmed_calm')
    draft = patchDraftUtterance(call, draft, 'u0001', { text: 'New transcript' })
    assert.equal(buildReviewRequestBody(call, draft).opStatus, 'unassessed')
    assert.equal(buildReviewRequestBody(call, draft).emoStatus, 'unassessed')
  })

  it('supports audio-only human resolution without filling in fabricated transcript', () => {
    const call = makeCallDetail([makeUtterance({ text: '', originalText: '', lexical: null, decision: 'ABSTAIN', conformalSet: [], gateBeta: 0, conflictAlert: false, jsdCrossModal: null, jsdBasis: null, asrConf: null })])
    const draft = patchDraftUtterance(call, createInitialReviewDraft(call), 'u0001', { decision: 'corrected', emotion: 'sad' })
    const u = previewDraftUtterances(call, draft)[0]
    assert.equal(u.text, '')
    assert.equal(u.lexical, null)
    assert.equal(u.gateBeta, 0)
    assert.deepEqual(u.conformalSet, [])
    assert.equal(u.conflictAlert, false)
    assert.equal(resolveFinalEmotion(u), 'sad')
    assert.deepEqual(getDraftPendingResolutionIds(call, draft), [])
  })
})

const originalFetch = globalThis.fetch
function mockFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    calls.push({ url, init })
    return handler(url, init)
  }
  return calls
}
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })

describe('Phase 2A API client', () => {
  afterEach(() => { globalThis.fetch = originalFetch })

  it('encodes IDs, forwards AbortSignal, supports 204 DELETE and all list filters', async () => {
    const calls = mockFetch((_url, init) => init?.method === 'DELETE' ? new Response(null, { status: 204 }) : json({ items: [], total: 0, page: 1, pageSize: 15, counts: { total: 0, attention: 0, processing: 0, failed: 0, needsUncertaintyReview: 0 } }))
    const ac = new AbortController()
    assert.equal(await deleteCall('CALL/0001?x=1', ac.signal), undefined)
    assert.equal(calls[0].url, '/api/calls/CALL%2F0001%3Fx%3D1')
    assert.equal(calls[0].init?.signal, ac.signal)
    assert.equal(calls[0].init?.method, 'DELETE')
    await listCalls({ attention: true, abstain: true, conflict: true, opStatus: 'compliant', emoStatus: 'unassessed', search: '100%', sort: 'risk', dir: 'desc', page: 2, pageSize: 10, provenance: 'mock' })
    assert.equal(calls[1].url, '/api/calls?search=100%25&provenance=mock&opStatus=compliant&emoStatus=unassessed&attention=1&abstain=1&conflict=1&sort=risk&dir=desc&page=2&pageSize=10')
  })

  it('preserves structured 409 error data without retrying mutations', async () => {
    const calls = mockFetch(() => json({ error: 'Còn lượt chưa duyệt', code: 'unresolved_review', utteranceIds: ['u0002', 'u0003'] }, 409))
    await assert.rejects(submitCallReview('CALL-1', { baseVersion: 1, complete: true }), { status: 409, code: 'unresolved_review', utteranceIds: ['u0002', 'u0003'] })
    assert.equal(calls.length, 1)
    mockFetch(() => json({ error: 'Conflict', code: 'version_conflict', currentVersion: 4 }, 409))
    await assert.rejects(swapCallSpeakers('CALL-1', { baseVersion: 3 }), { status: 409, code: 'version_conflict', currentVersion: 4 })
  })

  it('handles non-JSON gateways and rejects malformed or empty successful JSON responses', async () => {
    mockFetch(() => new Response('<html>private reverse proxy details</html>', { status: 502 }))
    await assert.rejects(getCallDetail('CALL-1'), (e: unknown) => e instanceof ApiError && e.status === 502 && !e.message.includes('private'))
    for (const body of ['', 'null', '[]', '{broken', '<html>OK</html>']) {
      mockFetch(() => new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }))
      await assert.rejects(getCallDetail('CALL-1'), { status: 200, code: 'invalid_json' })
    }
    mockFetch(() => new Response(null, { status: 204 }))
    await assert.rejects(getCallDetail('CALL-1'), { code: 'invalid_json' })
  })

  it('normalizes network and body-read failures and preserves cancellation', async () => {
    mockFetch(() => { throw new TypeError('Failed to fetch') })
    await assert.rejects(getCallDetail('CALL-1'), (e: unknown) => e instanceof ApiError && e.status === 0 && e.isNetworkError)
    const abortErr = Object.assign(new Error('Aborted'), { name: 'AbortError' })
    mockFetch(() => { throw abortErr })
    await assert.rejects(getCallDetail('CALL-1'), (e: unknown) => e === abortErr)
    const bodyFail = (e: Error, status: number) => new Response(new ReadableStream({ start(controller) { controller.error(e) } }), { status })
    mockFetch(() => bodyFail(new TypeError('stream failed'), 200))
    await assert.rejects(getCallDetail('CALL-1'), { code: 'network_error' })
    for (const status of [200, 409]) {
      mockFetch(() => bodyFail(abortErr, status))
      await assert.rejects(getCallDetail('CALL-1'), (e: unknown) => e === abortErr)
    }
  })

  it('sends upload/import FormData without a manual boundary or API key', async () => {
    const calls = mockFetch(() => json({ id: 'CALL-0009' }, 202))
    const audio = new File([new Uint8Array([1, 2, 3])], 'sample.wav', { type: 'audio/wav' })
    const transcript = new File(['{}'], 'sample.json', { type: 'application/json' })
    assert.equal((await uploadCall({ audio, transcript, title: ' Test ', agentChannel: 1 })).id, 'CALL-0009')
    await importCallResults({ results: transcript, audio, agentChannel: 0 })
    assert.equal(calls[0].url, '/api/calls/upload')
    assert.equal(calls[1].url, '/api/calls/import')
    for (const call of calls) { assert.ok(call.init?.body instanceof FormData); assert.equal(call.init?.headers, undefined) }
    const first = calls[0].init!.body as FormData
    const second = calls[1].init!.body as FormData
    assert.equal(first.get('title'), 'Test')
    assert.equal(first.get('agentChannel'), '1')
    assert.equal(second.get('agentChannel'), '0')
    assert.equal((second.get('results') as File).name, 'sample.json')
    assert.equal(second.has('transcript'), false)
  })

  it('builds exact export URLs and refuses accidental export-all from an empty selection', () => {
    assert.equal(analyticsCsvUrl({ provenance: 'real', from: '2026-12-01', to: '2026-12-02' }), '/api/export/analytics.csv?provenance=real&from=2026-12-01&to=2026-12-02')
    assert.equal(reviewsCsvUrl({ ids: ['CALL-1', 'CALL-2'], provenance: 'mock' }), '/api/export/reviews.csv?ids=CALL-1%2CCALL-2&provenance=mock')
    assert.equal(feedbackJsonlUrl({ provenance: 'imported' }), '/api/export/feedback.jsonl?provenance=imported')
    assert.equal(callAudioUrl('CALL-1'), '/api/calls/CALL-1/audio')
    assert.equal(callExportCsvUrl('CALL-1'), '/api/calls/CALL-1/export.csv')
    assert.equal(callExportJsonUrl('CALL-1'), '/api/calls/CALL-1/export.json')
    assert.throws(() => reviewsCsvUrl({ ids: [] }))
    assert.equal(reviewsCsvUrl(), '/api/export/reviews.csv')
  })

  it('exposes an explicit-only status query policy and forwards the one requested check', async () => {
    const calls = mockFetch(() => json({ api: 'ok', inference: { reachable: false, error: 'offline' } }))
    const opts = manualSystemStatusQueryOptions
    assert.deepEqual(opts.queryKey, ['system-status'])
    for (const v of [opts.enabled, opts.retry, opts.refetchOnWindowFocus, opts.refetchOnReconnect, opts.refetchOnMount, opts.refetchInterval]) assert.equal(v, false)
    assert.equal(opts.networkMode, 'always')
    assert.equal(opts.staleTime, Infinity)
    assert.equal(calls.length, 0)
    const signal = new AbortController().signal
    await opts.queryFn({ signal })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, '/api/system/status')
    assert.equal(calls[0].init?.signal, signal)
  })

  it('targets manual readiness, audit, analytics and retry endpoints with correct methods', async () => {
    const calls = mockFetch(() => json({}))
    const signal = new AbortController().signal
    await getSystemStatus(signal)
    await checkInferenceReadiness(signal)
    await getAuditLogs(10)
    await getCallAuditLogs('CALL-1', 20)
    await getAnalytics({ provenance: 'real', from: '2026-12-01' })
    await retryCall('CALL-1')
    assert.deepEqual(calls.map(c => c.url), ['/api/system/status', '/api/inference/warmup', '/api/audit-logs?limit=10', '/api/calls/CALL-1/audit-logs?limit=20', '/api/analytics?provenance=real&from=2026-12-01', '/api/calls/CALL-1/retry'])
    assert.equal(calls[1].init?.signal, signal)
    assert.equal(calls[5].init?.method, 'POST')
  })
})

it('keeps quiet P2 abstentions unresolved without prompting until edited or conflicting', () => {
  const t = makeUtterance({decision:'ABSTAIN',conformalSet:['neutral','happy'],conflictAlert:false,jsdCrossModal:0.2,textEdited:false,review:{decision:null,emotion:null,note:''}})
  assert.equal(isPendingResolution(t),false)
  assert.equal(resolveFinalEmotion(t),null)
  assert.equal(isPendingResolution({...t,textEdited:true}),true)
  assert.equal(isPendingResolution({...t,jsdCrossModal:0.26}),true)
})
