import { afterEach, expect, it, vi } from 'vitest'
import { LiveSession } from '../live'

afterEach(() => vi.unstubAllGlobals())

it('uploads signed mono PCM without truncation, honors mic mute, and closes a session once', async () => {
  const track = { enabled: true, stop: vi.fn() }
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] }
  const port = { onmessage: vi.fn(), close: vi.fn() }
  vi.stubGlobal('window', globalThis)
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => stream } })
  vi.stubGlobal(
    'AudioContext',
    class {
      sampleRate = 48000
      currentTime = 0
      audioWorklet = { addModule: vi.fn() }
      createMediaStreamSource = () => ({ connect: vi.fn() })
      resume = vi.fn()
      close = async () => {}
    },
  )
  vi.stubGlobal(
    'AudioWorkletNode',
    class {
      port = port
      connect = vi.fn()
      disconnect = vi.fn()
    },
  )
  const sent: Blob[] = []
  const end = vi.fn()
  vi.stubGlobal('fetch', async (url: string, opts: RequestInit) => {
    if (url.endsWith('/end')) end()
    if (url.endsWith('/clip')) sent.push(opts.body as Blob)
    return Response.json({ key: 'station', turns: [], mode: 'mock' })
  })
  const session = new LiveSession(() => {})
  try {
    await session.start('mic', '', null, 'unknown')
    session.mute(true)
    expect(track.enabled).toBe(false)
    session.mute(false)
    expect(track.enabled).toBe(true)
    const data = new Int16Array(8002)
    data.set([130, -32768, 32767, 1000], 1)
    port.onmessage({ data: { pcm: data.subarray(1, 8001), start: 0, audibleEnd: 0 } })
    expect(sent).toHaveLength(1)
    const audio = await sent[0].arrayBuffer()
    expect(audio.byteLength).toBe(16000)
    expect(Array.from(new Int16Array(audio, 0, 4))).toEqual([130, -32768, 32767, 1000])
  } finally {
    session.stop()
    session.stop()
  }
  expect(end).toHaveBeenCalledOnce()
  expect(track.stop).toHaveBeenCalledOnce()
  expect(port.close).toHaveBeenCalledOnce()
})
