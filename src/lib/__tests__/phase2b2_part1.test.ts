import { describe, it } from 'vitest'
import assert from 'node:assert/strict'
import { canExportCall, getCallDetailPollingInterval, getPreviewConflictKind, getPreviewProgress, getPreviewVerdict, loadPreviewCall, requestCallRetry } from '@/lib/callPreview'
import { ApiError } from '@/lib/api'
import type { CallDetail, UtteranceDto } from '@/types/api'

const call = (status: CallDetail['status'] = 'ready'): CallDetail => ({
  id: 'CALL-0001', title: 'Fixture', agentName: '', customerName: '', callDate: '2026-12-02T10:00:00Z', duration: 8,
  source: 'upload', provenance: 'mock', status, stage: null, progress: 100, error: null, priority: 'low', riskScore: null,
  dominantEmotion: null, negativeRatio: null, momentCount: 0, disagreementCount: 0, abstainCount: 0, conflictCount: 0,
  unreviewedAbstainCount: 0, reviewStatus: 'unreviewed', opStatus: 'unassessed', emoStatus: 'unassessed', hasAudio: false,
  utteranceCount: 0, reviewedCount: 0, updatedAt: '2026-12-02T10:00:00Z', agentChannel: 0, channels: null, speakerSource: null,
  audioUrl: null, audioName: null, peaks: null, stageLog: [], attempts: 1, overallNote: '', reviewedAt: null, version: 1,
  avgConfidence: null, escalationCount: 0, recoveryCount: 0, utterances: [], moments: [], auditLogs: [],
})
const utterance = (overrides: Partial<UtteranceDto> = {}): UtteranceDto => ({
  id: 'u1', idx: 0, speaker: 'customer', originalSpeaker: null, text: '', originalText: null, start: 0, end: 4,
  acoustic: { emotion: 'angry', confidence: .8 }, lexical: { emotion: 'happy', confidence: .8 },
  fused: { emotion: 'angry', confidence: .8 }, agreement: 'conflict', gateBeta: null, jsdCrossModal: null,
  jsdBasis: null, asrConf: null, reliabilityScore: null, conformalSet: null, decision: null, abstainReason: null,
  conflictAlert: null, metadataStatus: null, review: { decision: null, emotion: null, note: '' },
  flagged: false, textEdited: false, speakerEdited: false, ...overrides,
})
const reply = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
async function withFetch(mock: typeof fetch, fn: () => Promise<void>) {
  const previous = globalThis.fetch
  globalThis.fetch = mock
  try { await fn() } finally { globalThis.fetch = previous }
}

describe('Package 2B-2 Part 1 preview contract', () => {
  it('polls only queued/processing detail and stops on errors', () => {
    assert.equal(getCallDetailPollingInterval(undefined), false)
    for (const status of ['queued', 'processing'] as const) {
      assert.equal(getCallDetailPollingInterval(call(status)), 2500)
      assert.equal(getCallDetailPollingInterval(call(status), true), false)
    }
    for (const status of ['ready', 'failed'] as const) assert.equal(getCallDetailPollingInterval(call(status)), false)
  })
  it('exports only ready calls and preserves zero progress', () => {
    for (const status of ['queued', 'processing', 'failed'] as const) assert.equal(canExportCall(call(status)), false)
    assert.equal(canExportCall(call()), true)
    for (const value of [-1, 101, Infinity, NaN]) assert.equal(getPreviewProgress(value), null)
    assert.equal(getPreviewProgress(0), 0); assert.equal(getPreviewProgress(100), 100)
  })
  it('labels JSD, explicit alert and legacy disagreement separately', () => {
    assert.equal(getPreviewConflictKind(utterance()), 'legacy')
    assert.equal(getPreviewConflictKind(utterance({ metadataStatus: 'complete', jsdCrossModal: .3 })), 'jsd')
    assert.equal(getPreviewConflictKind(utterance({ conflictAlert: true })), 'flag')
    assert.equal(getPreviewConflictKind(utterance({ conflictAlert: false, jsdCrossModal: .9 })), null)
    assert.equal(getPreviewConflictKind(utterance({ lexical: null, conflictAlert: true })), null)
    assert.equal(getPreviewConflictKind(utterance({ metadataStatus: 'incomplete' })), null)
  })
  it('keeps raw model evidence separate from actual human and hybrid final verdicts', () => {
    assert.deepEqual(getPreviewVerdict(utterance()), { pending: false, humanEmotion: null, finalEmotion: 'angry', modelEmotion: 'angry' })
    assert.deepEqual(getPreviewVerdict(utterance({ decision: 'ABSTAIN', conformalSet: [] })), { pending: true, humanEmotion: null, finalEmotion: null, modelEmotion: 'angry' })
    assert.deepEqual(getPreviewVerdict(utterance({ decision: 'ABSTAIN', review: { decision: 'corrected', emotion: 'sad', note: '' } })), { pending: false, humanEmotion: 'sad', finalEmotion: 'sad', modelEmotion: 'angry' })
    assert.equal(getPreviewVerdict(utterance({ textEdited: true })).pending, true)
    assert.equal(getPreviewVerdict(utterance({ textEdited: true, fused: null })).pending, false)
    assert.equal(getPreviewVerdict(utterance({ review: { decision: 'confirmed', emotion: null, note: '' } })).humanEmotion, 'angry')
  })
  it('uses exact requested identity and forwards cancellation signal', async () => {
    const controller = new AbortController()
    const c = call()
    await withFetch(async (url, init) => {
      assert.equal(url, '/api/calls/CALL-0001'); assert.equal(init?.signal, controller.signal)
      return reply(c)
    }, async () => assert.deepEqual(await loadPreviewCall(c.id, controller.signal), c))
  })
  it('rejects mismatched or malformed success without showing another call', async () => {
    for (const invalid of [{ ...call(), id: 'OTHER' }, { ...call(), utterances: null }, { ...call(), stageLog: null }, { ...call(), status: 'unknown' }, null]) {
      await withFetch(async () => reply(invalid), async () => {
        await assert.rejects(loadPreviewCall('CALL-0001'), (e: unknown) => e instanceof ApiError && e.status === 200 && e.code === (invalid === null ? 'invalid_json' : 'invalid_call_detail'))
      })
    }
  })
  it('retains actual 404 and never substitutes a mock result', async () => {
    let n = 0
    await withFetch(async () => { n++; return reply({ error: 'Not found' }, 404) }, async () => {
      await assert.rejects(loadPreviewCall('CALL-missing'), (e: unknown) => e instanceof ApiError && e.status === 404)
      assert.equal(n, 1)
    })
  })
  it('retry uses exact ID, sends one POST and checks acknowledgement identity', async () => {
    let n = 0
    await withFetch(async (url, init) => {
      n++; assert.equal(url, '/api/calls/CALL-0001/retry'); assert.equal(init?.method, 'POST'); assert.equal(init?.signal, undefined)
      return reply({ id: 'CALL-0001' }, 202)
    }, async () => assert.deepEqual(await requestCallRetry('CALL-0001'), { id: 'CALL-0001' }))
    assert.equal(n, 1)
    await withFetch(async () => reply({ id: 'OTHER' }, 202), async () => {
      await assert.rejects(requestCallRetry('CALL-0001'), (e: unknown) => e instanceof ApiError && e.code === 'invalid_retry_response')
    })
  })
  it('does not automatically retry on network error or rejected status', async () => {
    let n = 0
    await withFetch(async () => { n++; throw new TypeError('offline') }, async () => {
      await assert.rejects(requestCallRetry('CALL-0001'), (e: unknown) => e instanceof ApiError && e.isNetworkError)
      assert.equal(n, 1)
    })
    await withFetch(async () => { n++; return reply({ error: 'Already processing' }, 409) }, async () => {
      await assert.rejects(requestCallRetry('CALL-0001'), (e: unknown) => e instanceof ApiError && e.status === 409)
      assert.equal(n, 2)
    })
  })
})
