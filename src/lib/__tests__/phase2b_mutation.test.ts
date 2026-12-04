import { MutationObserver, QueryClient, onlineManager } from '@tanstack/react-query'
import { describe, it } from 'vitest'
import assert from 'node:assert/strict'
import { CALL_CREATION_POLICY, submitCallCreation } from '../callsQueue'
import { ApiError } from '../api'

const params = () => ({ kind: 'upload' as const, params: { audio: new File(['wav fixture'], 'test.wav'), agentChannel: 0 as const } })
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

// Uses the real TanStack lifecycle. Fetch is stubbed; no worker or backend is contacted.
describe('Phase 2B-1 creation mutation lifecycle', () => {
  it('does not pass the mutation context as AbortSignal and sends once', async () => {
    const client = new QueryClient({ defaultOptions: { mutations: { gcTime: Infinity } } })
    const previous = globalThis.fetch
    let count = 0
    globalThis.fetch = async (url, init) => {
      count++
      assert.equal(url, '/api/calls/upload'); assert.equal(init?.signal, undefined)
      assert.ok(init?.body instanceof FormData)
      const wire = new Request('http://localhost/api/calls/upload', init)
      assert.match(wire.headers.get('content-type') ?? '', /multipart\/form-data; boundary=/)
      const form = await wire.formData()
      assert.equal(form.get('agentChannel'), '0')
      return new Response(JSON.stringify({ id: 'CALL-0001' }), { status: 202, headers: { 'content-type': 'application/json' } })
    }
    try {
      const observer = new MutationObserver(client, { ...CALL_CREATION_POLICY, mutationFn: submitCallCreation })
      assert.deepEqual(await observer.mutate(params()), { id: 'CALL-0001' })
      assert.equal(count, 1)
    } finally { client.clear(); globalThis.fetch = previous }
  })
  it('fails once when offline and does not replay on reconnect', async () => {
    const client = new QueryClient({ defaultOptions: { mutations: { gcTime: Infinity } } })
    const previous = globalThis.fetch
    const previousOnline = onlineManager.isOnline()
    let count = 0
    client.mount()
    globalThis.fetch = async () => { count++; throw new TypeError('network offline') }
    try {
      onlineManager.setOnline(false)
      const observer = new MutationObserver(client, { ...CALL_CREATION_POLICY, mutationFn: submitCallCreation })
      await assert.rejects(observer.mutate(params()), (e: unknown) => e instanceof ApiError && e.isNetworkError)
      assert.equal(observer.getCurrentResult().isPaused, false)
      assert.equal(count, 1)
      onlineManager.setOnline(true)
      await tick()
      assert.equal(count, 1)
    } finally { client.unmount(); client.clear(); globalThis.fetch = previous; onlineManager.setOnline(previousOnline) }
  })
})
