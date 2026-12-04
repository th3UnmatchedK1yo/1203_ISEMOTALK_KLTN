import { describe, it } from 'vitest'
import assert from 'node:assert/strict'
import { ApiError, listCalls } from '@/lib/api'
import {
  buildCallsListQuery, DEFAULT_QUEUE_STATE, getCallsPollingInterval, hasActiveQueueFilters,
  validateAudioFile, validateDataFile, validateCallMetadata, MAX_CLIENT_UPLOAD_BYTES, MAX_CLIENT_DATA_BYTES,
  getStageLabelVi, isCallProcessing, createSubmissionGuard, CALL_CREATION_POLICY,
  isUncertainCreationError, submitCallCreation,
} from '@/lib/callsQueue'
import type { CallListItem, CallListResponse } from '@/types/api'

function makeListItem(overrides: Partial<CallListItem> = {}): CallListItem {
  return {
    id: 'CALL-0001', title: 'Test', agentName: 'NV A', customerName: 'KH B',
    callDate: '2026-12-02T10:00:00.000Z', duration: 45, source: 'upload', provenance: 'mock',
    status: 'ready', stage: null, progress: 100, error: null, priority: 'medium', riskScore: 40,
    dominantEmotion: 'neutral', negativeRatio: 0, momentCount: 0, disagreementCount: 0,
    abstainCount: 0, conflictCount: 0, unreviewedAbstainCount: 0, reviewStatus: 'unreviewed',
    opStatus: 'unassessed', emoStatus: 'unassessed', hasAudio: true, utteranceCount: 5, reviewedCount: 0,
    updatedAt: '2026-12-02T10:00:00.000Z', ...overrides,
  }
}
function response(items: CallListItem[], processing = 0): CallListResponse {
  return { items, total: items.length, page: 1, pageSize: 15,
    counts: { total: items.length, attention: 0, processing, failed: 0, needsUncertaintyReview: 0 } }
}
const wav = () => new File([new Uint8Array([1, 2, 3])], 'call.wav', { type: 'audio/wav' })
const json = () => new File(['{"utterances":[]}'], 'result.json', { type: 'application/json' })
const reply = (value: unknown, status = 202) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })

async function withFetch(mock: typeof fetch, fn: () => Promise<void>) {
  const previous = globalThis.fetch
  globalThis.fetch = mock
  try { await fn() } finally { globalThis.fetch = previous }
}

describe('Package 2B-1 queue helpers', () => {
  it('maps defaults, presets and all server filters', () => {
    assert.deepEqual(buildCallsListQuery(DEFAULT_QUEUE_STATE), {
      search: undefined, priority: undefined, opStatus: undefined, emoStatus: undefined,
      status: undefined, source: undefined, provenance: undefined, review: undefined,
      sort: 'date', dir: 'desc', page: 1, pageSize: 15,
    })
    const q = buildCallsListQuery({ ...DEFAULT_QUEUE_STATE, tab: 'attention', search: '  #45892  ',
      opStatus: 'compliant', emoStatus: 'customer_frustrated', provenance: 'real', source: 'upload',
      status: 'ready', priority: 'high', sort: 'risk' })
    assert.equal(q.attention, true); assert.equal(q.search, '#45892'); assert.equal(q.opStatus, 'compliant')
    assert.equal(q.emoStatus, 'customer_frustrated'); assert.equal(q.status, 'ready'); assert.equal(q.source, 'upload')
    assert.equal(q.priority, 'high'); assert.equal(q.provenance, 'real'); assert.equal(q.sort, 'risk')
    assert.equal(q.abstain, undefined); assert.equal(q.conflict, undefined)
    assert.equal(buildCallsListQuery({ ...DEFAULT_QUEUE_STATE, tab: 'abstain' }).abstain, true)
    assert.equal(buildCallsListQuery({ ...DEFAULT_QUEUE_STATE, tab: 'conflict' }).conflict, true)
    assert.equal(buildCallsListQuery({ ...DEFAULT_QUEUE_STATE, tab: 'unreviewed', review: 'reviewed' }).review, 'unreviewed')
  })
  it('normalizes unsafe, fractional and nonfinite paging input', () => {
    const q = (page: number, pageSize: number) => buildCallsListQuery({ ...DEFAULT_QUEUE_STATE, page, pageSize })
    assert.deepEqual([q(0, 1000).page, q(0, 1000).pageSize], [1, 100])
    assert.deepEqual([q(NaN, Infinity).page, q(NaN, Infinity).pageSize], [1, 15])
    assert.deepEqual([q(2.9, 10.8).page, q(2.9, 10.8).pageSize], [2, 10])
    assert.equal(q(Number.MAX_SAFE_INTEGER, 10).page, 1_000_000)
  })
  it('detects every meaningful filter without treating sort or pagination as filters', () => {
    assert.equal(hasActiveQueueFilters(DEFAULT_QUEUE_STATE), false)
    assert.equal(hasActiveQueueFilters({ ...DEFAULT_QUEUE_STATE, sort: 'risk', page: 3, search: '   ' }), false)
    for (const patch of [{ tab: 'abstain' }, { search: 'a' }, { priority: 'high' }, { opStatus: 'compliant' },
      { emoStatus: 'customer_frustrated' }, { status: 'failed' }, { source: 'upload' }, { provenance: 'mock' }, { review: 'reviewed' }] as const) {
      assert.equal(hasActiveQueueFilters({ ...DEFAULT_QUEUE_STATE, ...patch }), true)
    }
  })
  it('polls global active calls even outside filtered page, but stops on idle/error', () => {
    assert.equal(getCallsPollingInterval(undefined), false)
    assert.equal(getCallsPollingInterval(response([makeListItem()], 0)), false)
    assert.equal(getCallsPollingInterval(response([makeListItem({ status: 'failed' })], 0)), false)
    assert.equal(getCallsPollingInterval(response([], 1)), 2500)
    for (const status of ['queued', 'processing'] as const) {
      assert.equal(getCallsPollingInterval(response([makeListItem({ status })])), 2500)
      assert.equal(isCallProcessing(status), true)
    }
    assert.equal(getCallsPollingInterval(response([], 1), true), false)
    assert.equal(isCallProcessing('ready'), false)
    assert.equal(isCallProcessing('failed'), false)
  })
  it('does not mislabel an unknown or missing processing stage as queued', () => {
    assert.equal(getStageLabelVi('transcribe'), 'Nhận dạng ASR')
    assert.equal(getStageLabelVi('finalize'), 'Tổng hợp kết quả')
    assert.match(getStageLabelVi(null), /Chưa có/)
    assert.match(getStageLabelVi('future-stage'), /chưa xác định/)
  })
  it('serializes queue filters through the actual audited API client', async () => {
    await withFetch(async (url, init) => {
      const u = new URL(String(url), 'http://localhost')
      assert.equal(u.pathname, '/api/calls'); assert.equal(init?.method, undefined)
      assert.equal(u.searchParams.get('search'), '100%')
      assert.equal(u.searchParams.get('conflict'), '1'); assert.equal(u.searchParams.get('attention'), null)
      assert.equal(u.searchParams.get('emoStatus'), 'confirmed_calm'); assert.equal(u.searchParams.get('status'), 'ready')
      assert.equal(u.searchParams.get('sort'), 'risk'); assert.equal(u.searchParams.get('page'), '1')
      return reply(response([]), 200)
    }, async () => {
      await listCalls(buildCallsListQuery({ ...DEFAULT_QUEUE_STATE, tab: 'conflict', search: '100%', emoStatus: 'confirmed_calm', status: 'ready', sort: 'risk' }))
    })
  })
})

describe('Package 2B-1 file and creation helpers', () => {
  it('validates case-insensitive audio extensions and exact 300 MiB default boundary', () => {
    assert.match(validateAudioFile(null) ?? '', /chọn tệp âm thanh/)
    assert.match(validateAudioFile({ name: 'notes.txt', size: 100 }) ?? '', /WAV, MP3 hoặc M4A/)
    assert.match(validateAudioFile({ name: 'empty.wav', size: 0 }) ?? '', /rỗng/)
    for (const name of ['call.WAV', 'call.MP3', 'call.M4A']) assert.equal(validateAudioFile({ name, size: MAX_CLIENT_UPLOAD_BYTES }), null)
    assert.match(validateAudioFile({ name: 'call.wav', size: MAX_CLIENT_UPLOAD_BYTES + 1 }) ?? '', /300 MiB/)
    assert.notEqual(validateAudioFile({ name: 'call.wav', size: NaN }), null)
  })
  it('enforces actual server 16 MiB transcript/results cap and optionality', () => {
    assert.equal(validateDataFile(null, false), null)
    assert.match(validateDataFile(null, true) ?? '', /chọn tệp kết quả/)
    assert.notEqual(validateDataFile({ name: 'results.xlsx', size: 100 }, true), null)
    assert.notEqual(validateDataFile({ name: 'results.csv', size: 0 }, true), null)
    assert.equal(validateDataFile({ name: 'results.JSON', size: MAX_CLIENT_DATA_BYTES }, true), null)
    assert.match(validateDataFile({ name: 'results.csv', size: MAX_CLIENT_DATA_BYTES + 1 }, false) ?? '', /16 MiB/)
  })
  it('enforces backend metadata lengths on trimmed strings', () => {
    assert.equal(validateCallMetadata({ title: 'x'.repeat(200), agentName: 'a'.repeat(120), customerName: '' }), null)
    assert.notEqual(validateCallMetadata({ title: 'x'.repeat(201), agentName: '', customerName: '' }), null)
    assert.notEqual(validateCallMetadata({ title: '', agentName: '', customerName: 'x'.repeat(121) }), null)
  })
  it('locks synchronously against repeated submission and permits release', () => {
    const g = createSubmissionGuard()
    assert.equal(g.isLocked(), false); assert.equal(g.acquire(), true); assert.equal(g.isLocked(), true)
    assert.equal(g.acquire(), false); g.release(); assert.equal(g.acquire(), true); g.release()
    assert.deepEqual(CALL_CREATION_POLICY, { retry: false, networkMode: 'always' })
  })
  it('sends only the upload fields, native FormData boundary, and numeric channel 0', async () => {
    let requests = 0
    await withFetch(async (url, init) => {
      requests++
      assert.equal(url, '/api/calls/upload'); assert.equal(init?.method, 'POST'); assert.equal(init?.headers, undefined)
      assert.equal(init?.signal, undefined)
      assert.ok(init?.body instanceof FormData)
      const form = init.body
      assert.ok(form.get('audio') instanceof File); assert.ok(form.get('transcript') instanceof File)
      assert.equal(form.get('title'), 'Test'); assert.equal(form.get('agentChannel'), '0'); assert.equal(form.has('results'), false)
      return reply({ id: 'CALL-0001' })
    }, async () => {
      const res = await submitCallCreation({ kind: 'upload', params: { audio: wav(), transcript: json(), title: ' Test ', agentChannel: 0 } })
      assert.equal(res.id, 'CALL-0001')
    })
    assert.equal(requests, 1)
  })
  it('sends import fields only, optional audio and channel 1 without upload/transcript cross-contamination', async () => {
    let count = 0
    await withFetch(async (url, init) => {
      assert.equal(url, '/api/calls/import'); assert.equal(init?.signal, undefined); assert.ok(init?.body instanceof FormData)
      const form = init.body
      assert.ok(form.get('results') instanceof File); assert.equal(form.has('transcript'), false)
      if (++count === 1) { assert.ok(form.get('audio') instanceof File); assert.equal(form.get('agentChannel'), '1') }
      else { assert.equal(form.has('audio'), false); assert.equal(form.has('agentChannel'), false) }
      return reply({ id: `CALL-${count}` })
    }, async () => {
      await submitCallCreation({ kind: 'import', params: { results: json(), audio: wav(), agentChannel: 1 } })
      await submitCallCreation({ kind: 'import', params: { results: json() } })
    })
    assert.equal(count, 2)
  })
  it('forwards row-level 400 errors and never resubmits', async () => {
    let requests = 0
    await withFetch(async () => { requests++; return reply({ error: 'Dữ liệu sai', details: ['Dòng 1: sai timestamp'] }, 400) }, async () => {
      await assert.rejects(submitCallCreation({ kind: 'import', params: { results: json() } }), (e: unknown) => {
        assert.ok(e instanceof ApiError); assert.deepEqual(e.details, ['Dòng 1: sai timestamp']); assert.equal(isUncertainCreationError(e), false); return true
      })
    })
    assert.equal(requests, 1)
  })
  it('marks network, invalid-success and server failures as uncertain, not safe to repeat blindly', async () => {
    for (const mock of [async () => { throw new TypeError('offline') }, async () => reply({ error: 'server error' }, 500), async () => reply({}), async () => reply({ id: '' })]) {
      let requests = 0
      await withFetch(async () => { requests++; return mock() }, async () => {
        await assert.rejects(submitCallCreation({ kind: 'upload', params: { audio: wav() } }), (e: unknown) => isUncertainCreationError(e))
      })
      assert.equal(requests, 1)
    }
    assert.equal(isUncertainCreationError(new ApiError('large', { status: 413 })), false)
    assert.equal(isUncertainCreationError(new ApiError('timeout', { status: 408 })), true)
  })
})
