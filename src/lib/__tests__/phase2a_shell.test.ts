import { QueryClient, QueryObserver, focusManager, onlineManager } from '@tanstack/react-query'
import { describe, it } from 'vitest'
import assert from 'node:assert/strict'
import { manualSystemStatusQueryOptions } from '../api'

// Real TanStack Query lifecycle tests, without DOM or network. No GPU is contacted.
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
const reply = () => new Response(JSON.stringify({ api: 'ok', inference: { reachable: false, error: 'test worker offline' } }), { status: 200, headers: { 'content-type': 'application/json' } })

function setup() {
  const originalFetch = globalThis.fetch
  const wasOnline = onlineManager.isOnline()
  const wasFocused = focusManager.isFocused()
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } })
  client.mount()
  const observer = new QueryObserver(client, manualSystemStatusQueryOptions)
  const unsubscribe = observer.subscribe(() => {})
  return {
    client,
    observer,
    cleanup() {
      unsubscribe()
      client.unmount()
      client.clear()
      globalThis.fetch = originalFetch
      onlineManager.setOnline(wasOnline)
      focusManager.setFocused(wasFocused)
    },
  }
}

async function lifecycleEvents() {
  focusManager.setFocused(false)
  focusManager.setFocused(true)
  onlineManager.setOnline(false)
  onlineManager.setOnline(true)
  await tick()
}

describe('Phase 2A manual system-status observer', () => {
  it('does not fetch on subscription, focus, reconnect, invalidation or remount; manual click fetches once', async () => {
    let calls = 0
    const originalFetch = globalThis.fetch
    globalThis.fetch = async () => { calls++; return reply() }
    const t = setup()
    try {
      await lifecycleEvents()
      await t.client.invalidateQueries({ queryKey: manualSystemStatusQueryOptions.queryKey })
      assert.equal(calls, 0)
      assert.equal(t.observer.getCurrentResult().fetchStatus, 'idle')
      const checked = await t.observer.refetch({ cancelRefetch: false })
      assert.equal(checked.isSuccess, true)
      assert.equal(calls, 1)
      assert.ok(checked.dataUpdatedAt > 0)
      const second = new QueryObserver(t.client, manualSystemStatusQueryOptions)
      const unsubSecond = second.subscribe(() => {})
      try {
        await lifecycleEvents()
        await t.client.invalidateQueries({ queryKey: manualSystemStatusQueryOptions.queryKey })
        assert.equal(calls, 1)
        assert.equal(second.getCurrentResult().dataUpdatedAt, checked.dataUpdatedAt)
      } finally { unsubSecond() }
    } finally { t.cleanup(); globalThis.fetch = originalFetch }
  })

  it('coalesces repeated manual clicks and an offline failed check is not replayed on reconnect', async () => {
    let calls = 0
    let finish!: (value: Response) => void
    const originalFetch = globalThis.fetch
    globalThis.fetch = () => { calls++; return new Promise<Response>((resolve) => { finish = resolve }) }
    const t = setup()
    try {
      onlineManager.setOnline(true)
      const one = t.observer.refetch({ cancelRefetch: false })
      const two = t.observer.refetch({ cancelRefetch: false })
      await tick()
      assert.equal(calls, 1)
      finish(reply())
      const results = await Promise.all([one, two])
      assert.ok(results.every((r) => r.isSuccess))
      onlineManager.setOnline(false)
      globalThis.fetch = async () => { calls++; throw new TypeError('offline') }
      const failed = await t.observer.refetch({ cancelRefetch: false })
      assert.equal(failed.isError, true)
      assert.equal(failed.fetchStatus, 'idle')
      assert.equal(calls, 2)
      onlineManager.setOnline(true)
      await tick()
      assert.equal(calls, 2)
    } finally { t.cleanup(); globalThis.fetch = originalFetch }
  })
})
