import { describe, it } from 'vitest'
import assert from 'node:assert/strict'
import { ApiError } from '@/lib/api'
import { buildCallsListQuery, createSubmissionGuard, DEFAULT_QUEUE_STATE, getCallsPollingInterval, hasActiveQueueFilters, isUncertainCreationError } from '@/lib/callsQueue'
import { formatPercent01, formatRiskScore } from '@/lib/contract'
import { canDeleteQueueCall, canRetryQueueCall, consumeCreatedCall, correctedQueuePage, loadCallsQueue, performQueueAction, queueActionFailure, queueLoadFailure, queuePageCount, QUEUE_ACTION_POLICY, readCreatedCallId } from '@/lib/queuePage'
import type { CallListItem, CallListResponse } from '@/types/api'

const item = (overrides: Partial<CallListItem> = {}): CallListItem => ({
  id: 'CALL-0001', title: 'Cuộc gọi thử', agentName: 'NV A', customerName: 'KH B', callDate: '2026-12-02T10:00:00Z', duration: 9,
  source: 'upload', provenance: 'mock', status: 'ready', stage: null, progress: 100, error: null, priority: 'medium', riskScore: null,
  dominantEmotion: null, negativeRatio: null, momentCount: 0, disagreementCount: 0, abstainCount: 4, conflictCount: 0,
  unreviewedAbstainCount: 2, reviewStatus: 'in_progress', opStatus: 'unassessed', emoStatus: 'unassessed', hasAudio: true,
  utteranceCount: 4, reviewedCount: 2, updatedAt: '2026-12-02T10:00:00Z', ...overrides,
})
const response = (items: CallListItem[] = [item()], overrides: Partial<CallListResponse> = {}): CallListResponse => ({
  items, total: items.length, page: 1, pageSize: 15,
  counts: { total: 12, attention: 4, processing: 0, failed: 1, needsUncertaintyReview: 5 }, ...overrides,
})
const reply = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
async function withFetch(mock: typeof fetch, fn: () => Promise<void>) {
  const previous = globalThis.fetch
  globalThis.fetch = mock
  try { await fn() } finally { globalThis.fetch = previous }
}

describe('Package 2B-2 Part 2 live QA queue', () => {
  it('consumes the actual created ID and resets every queue field without mutating shared defaults', () => {
    const result = consumeCreatedCall({ createdCallId: 'CALL-0099', unrelated: true })
    assert.ok(result)
    assert.equal(result.id, 'CALL-0099')
    assert.deepEqual(result.queue, DEFAULT_QUEUE_STATE)
    assert.notEqual(result.queue, DEFAULT_QUEUE_STATE)
    result.queue.page = 5; result.queue.opStatus = 'violation'
    assert.equal(DEFAULT_QUEUE_STATE.page, 1); assert.equal(DEFAULT_QUEUE_STATE.opStatus, 'all')
    assert.equal(consumeCreatedCall(null), null)
  })
  it('ignores missing and malformed creation history state', () => {
    for (const state of [undefined, null, [], 'CALL-1', {}, { createdCallId: 5 }, { createdCallId: '' }, { createdCallId: ' CALL-1 ' }]) {
      assert.equal(readCreatedCallId(state), null)
      assert.equal(consumeCreatedCall(state), null)
    }
  })
  it('binds all filters and literal search characters to the actual API request', async () => {
    const params = buildCallsListQuery({ ...DEFAULT_QUEUE_STATE, tab: 'attention', search: '  100%_#  ', priority: 'high', status: 'ready', opStatus: 'compliant', emoStatus: 'customer_frustrated', provenance: 'imported', source: 'results_import', review: 'in_progress', sort: 'risk', page: 2, pageSize: 30, dir: 'asc' })
    const controller = new AbortController()
    let count = 0
    await withFetch(async (url, init) => {
      count++
      assert.equal(init?.signal, controller.signal)
      assert.equal(init?.method, undefined)
      const actual = new URL(String(url), 'http://localhost')
      assert.equal(actual.pathname, '/api/calls')
      assert.deepEqual(Object.fromEntries(actual.searchParams), {
        search: '100%_#', priority: 'high', review: 'in_progress', status: 'ready', provenance: 'imported', source: 'results_import', opStatus: 'compliant', emoStatus: 'customer_frustrated', attention: '1', sort: 'risk', dir: 'asc', page: '2', pageSize: '30',
      })
      return reply(response([], { total: 0, page: 2, pageSize: 30 }))
    }, async () => { await loadCallsQueue(params, controller.signal) })
    assert.equal(count, 1)
  })
  it('maps the historical uncertainty tabs and keeps unreviewed distinct from in-progress', () => {
    for (const tab of ['all', 'attention', 'labels', 'abstain', 'conflict', 'unreviewed'] as const) {
      const state = { ...DEFAULT_QUEUE_STATE, tab, review: 'reviewed' as const }
      const query = buildCallsListQuery(state)
      for (const flag of ['attention', 'labels', 'abstain', 'conflict'] as const) assert.equal(query[flag], tab === flag ? true : undefined)
      assert.equal(query.review, tab === 'unreviewed' ? 'unreviewed' : 'reviewed')
      assert.equal(hasActiveQueueFilters(state), true)
    }
    assert.equal(hasActiveQueueFilters(DEFAULT_QUEUE_STATE), false)
    for (const field of ['opStatus', 'emoStatus', 'status', 'source'] as const) {
      const values = { opStatus: 'violation', emoStatus: 'escalated_risk', status: 'failed', source: 'transcript_import' } as const
      const state = { ...DEFAULT_QUEUE_STATE, [field]: values[field] }
      assert.equal(hasActiveQueueFilters(state), true)
      assert.equal(buildCallsListQuery(state)[field], values[field])
    }
  })
  it('supports all eleven actual backend sort keys and both directions', async () => {
    const keys = ['date', 'risk', 'abstain', 'conflict', 'priority', 'negative', 'review', 'status', 'title', 'duration', 'moments'] as const
    let n = 0
    for (const sort of keys) for (const dir of ['asc', 'desc'] as const) {
      await withFetch(async url => {
        n++
        const q = new URL(String(url), 'http://localhost').searchParams
        assert.equal(q.get('sort'), sort); assert.equal(q.get('dir'), dir)
        return reply(response())
      }, async () => { await loadCallsQueue(buildCallsListQuery({ ...DEFAULT_QUEUE_STATE, sort, dir })) })
    }
    assert.equal(n, 22)
  })
  it('preserves nullable metrics and global counts independently of filtered totals', async () => {
    const data = response([item(), item({ id: 'CALL-0002', dominantEmotion: 'neutral', negativeRatio: 0, riskScore: 0 })])
    await withFetch(async () => reply(data), async () => {
      const actual = await loadCallsQueue(buildCallsListQuery(DEFAULT_QUEUE_STATE))
      assert.deepEqual(actual, data)
      assert.equal(actual.total, 2); assert.equal(actual.counts.total, 12)
      assert.equal(formatPercent01(actual.items[0].negativeRatio), 'N/A'); assert.equal(formatRiskScore(actual.items[0].riskScore), 'N/A')
      assert.equal(formatPercent01(actual.items[1].negativeRatio), '0.0%'); assert.equal(formatRiskScore(actual.items[1].riskScore), '0/85')
      assert.equal(actual.items[0].dominantEmotion, null)
    })
  })
  it('rejects malformed responses, duplicate IDs, wrong pages, and HTML fallback instead of showing mock rows', async () => {
    const data = response()
    for (const invalid of [{}, { ...data, items: null }, response([item(), item()]), response([item({ status: 'invalid' as CallListItem['status'] })]), { ...data, counts: {} }, { ...data, page: 2 }, { ...data, total: -1 }, response([item({ negativeRatio: undefined as unknown as number })])]) {
      await withFetch(async () => reply(invalid), async () => {
        await assert.rejects(loadCallsQueue(buildCallsListQuery(DEFAULT_QUEUE_STATE)), (e: unknown) => e instanceof ApiError && e.code === 'invalid_call_list')
      })
    }
    await withFetch(async () => new Response('<html>Vite index</html>', { status: 200 }), async () => {
      await assert.rejects(loadCallsQueue(buildCallsListQuery(DEFAULT_QUEUE_STATE)), (e: unknown) => e instanceof ApiError && e.code === 'invalid_json' && queueLoadFailure(e).includes('proxy /api'))
    })
  })
  it('corrects the last page after deletion or empty results', () => {
    assert.equal(queuePageCount(0, 15), 1)
    assert.equal(queuePageCount(16, 15), 2)
    assert.equal(correctedQueuePage({ total: 15, page: 2, pageSize: 15 }), 1)
    assert.equal(correctedQueuePage({ total: 0, page: 99, pageSize: 15 }), 1)
    assert.equal(correctedQueuePage({ total: 60, page: 3, pageSize: 15 }), 3)
  })
  it('polls only active processing, including calls outside the filtered page, and stops on errors', () => {
    const active = response([], { counts: { total: 12, attention: 4, processing: 1, failed: 1, needsUncertaintyReview: 5 } })
    assert.equal(getCallsPollingInterval(active), 2500)
    assert.equal(getCallsPollingInterval(active, true), false)
    for (const status of ['queued', 'processing', 'ready', 'failed'] as const) {
      const data = response([item({ status })])
      assert.equal(getCallsPollingInterval(data), status === 'queued' || status === 'processing' ? 2500 : false)
      assert.equal(getCallsPollingInterval(data, true), false)
    }
    assert.equal(getCallsPollingInterval(undefined), false)
  })
  it('blocks deletion of queued/processing and retry of non-failed calls before any network request', async () => {
    let requests = 0
    await withFetch(async () => { requests++; return new Response(null, { status: 204 }) }, async () => {
      for (const status of ['queued', 'processing', 'ready', 'failed'] as const) {
        assert.equal(canDeleteQueueCall({ status }), status === 'ready' || status === 'failed')
        assert.equal(canRetryQueueCall({ status }), status === 'failed')
        for (const kind of ['retry', 'delete'] as const) {
          if (kind === 'retry' ? !canRetryQueueCall({ status }) : !canDeleteQueueCall({ status })) {
            await assert.rejects(performQueueAction({ kind, id: 'CALL-1', status }), (e: unknown) => e instanceof ApiError && e.status === 409)
          }
        }
      }
    })
    assert.equal(requests, 0)
  })
  it('sends one explicit DELETE, validates 204 acknowledgement and respects server-side 409 races', async () => {
    const action = { kind: 'delete', id: 'CALL/1', status: 'ready' } as const
    let requests = 0
    await withFetch(async (url, init) => {
      requests++; assert.equal(url, '/api/calls/CALL%2F1'); assert.equal(init?.method, 'DELETE'); assert.equal(init?.signal, undefined)
      return new Response(null, { status: 204 })
    }, async () => { await performQueueAction(action) })
    await withFetch(async () => { requests++; return reply({ error: 'Đang xử lý' }, 409) }, async () => {
      await assert.rejects(performQueueAction(action), (e: unknown) => e instanceof ApiError && e.status === 409 && !isUncertainCreationError(e))
    })
    await withFetch(async () => { requests++; return reply({ ok: true }) }, async () => {
      await assert.rejects(performQueueAction(action), (e: unknown) => e instanceof ApiError && e.code === 'invalid_delete_response' && isUncertainCreationError(e))
    })
    assert.equal(requests, 3)
  })
  it('sends one retry request for failed calls and requires the matching ID', async () => {
    const action = { kind: 'retry', id: 'CALL-1', status: 'failed' } as const
    let requests = 0
    await withFetch(async (url, init) => { requests++; assert.equal(url, '/api/calls/CALL-1/retry'); assert.equal(init?.method, 'POST'); return reply({ id: 'CALL-1' }, 202) }, async () => { await performQueueAction(action) })
    await withFetch(async () => { requests++; return reply({ id: 'OTHER' }, 202) }, async () => {
      await assert.rejects(performQueueAction(action), (e: unknown) => e instanceof ApiError && e.code === 'invalid_retry_response')
    })
    assert.equal(requests, 2)
  })
  it('does not auto-retry uncertain mutations and distinguishes committed-unknown from rejected outcomes', async () => {
    assert.deepEqual(QUEUE_ACTION_POLICY, { retry: false, networkMode: 'always' })
    for (const kind of ['retry', 'delete'] as const) {
      const action = { kind, id: 'CALL-1', status: 'failed' } as const
      for (const status of [0, 408, 502, 409]) {
        let n = 0
        await withFetch(async () => {
          n++; if (status === 0) throw new TypeError('network down'); return reply({ error: 'Rejected' }, status)
        }, async () => {
          await assert.rejects(performQueueAction(action), (e: unknown) => {
            assert.equal(isUncertainCreationError(e), status !== 409)
            assert.ok(queueActionFailure(action, e).includes(status === 409 ? 'Không thể' : 'Chưa xác nhận'))
            return true
          })
        })
        assert.equal(n, 1)
      }
    }
  })
  it('uses a synchronous shared lock across both actions and releases for the next confirmed action', () => {
    const guard = createSubmissionGuard()
    assert.equal(guard.acquire(), true)
    assert.equal(guard.acquire(), false)
    assert.equal(guard.isLocked(), true)
    guard.release(); assert.equal(guard.isLocked(), false); assert.equal(guard.acquire(), true)
    guard.release()
  })
})
