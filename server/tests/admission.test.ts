import { expect, it, afterEach } from 'vitest'
import { makeApp, RESULTS_JSON } from './helpers'
import { insertCall } from '../src/repo'
import { loadConfig } from '../src/config'
import { reserve, usage } from '../src/admission'
let t: ReturnType<typeof makeApp>
afterEach(() => t?.cleanup())
function wav(seconds: number) {
  const n = 16000 * seconds,
    b = Buffer.alloc(n + 44)
  b.write('RIFF')
  b.writeUInt32LE(n + 36, 4)
  b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(8000, 24)
  b.writeUInt32LE(16000, 28)
  b.writeUInt16LE(2, 32)
  b.writeUInt16LE(16, 34)
  b.write('data', 36)
  b.writeUInt32LE(n, 40)
  return b
}
it('reserves against an account for 24h and rolls back on failed insertion', () => {
  t = makeApp()
  t.config.audioMinutes24h = 1
  const run = (user: number, sec: number, at = 10000) =>
    t.db.transaction(() => reserve(t.db, t.config, user, sec, at)).immediate()
  run(64, 50)
  run(25, 60)
  expect(() => run(64, 11)).toThrow()
  expect(() =>
    t.db.transaction(() => {
      reserve(t.db, t.config, 64, 10, 10001)
      throw Error('rollback')
    })(),
  ).toThrow('rollback')
  expect(usage(t.db, t.config, 64, 10002).remainingSeconds).toBe(10)
  run(64, 60, 10000 + 86400000)
  expect(() => loadConfig({ audioMinutes24h: -4 })).toThrow()
})
it('enforces a global queue bound across uploads, imports and retries', async () => {
  t = makeApp()
  t.config.maxActiveJobs = 1
  const rec = {
    title: 'Q',
    agentChannel: 0,
    agentName: '',
    customerName: '',
    callDate: '2026-12-24',
    source: 'upload',
    stageLog: [],
  } as const
  for (const id of ['a', 'b']) insertCall(t.db, { ...rec, id, stageLog: [] })
  t.db.prepare("UPDATE calls SET status='failed' WHERE id='b'").run()
  expect((await t.api.post('/api/calls/upload').attach('audio', wav(3), 'c.wav')).status).toBe(429)
  expect(
    (await t.api.post('/api/calls/import').attach('results', Buffer.from(JSON.stringify(RESULTS_JSON)), 'r.json'))
      .status,
  ).toBe(429)
  expect((await t.api.post('/api/calls/b/retry')).status).toBe(429)
  expect(t.client.calls).toEqual([])
})
it('measures upload duration on the server, charges retries, and cannot reclaim minutes by deleting a call', async () => {
  t = makeApp()
  t.config.audioMinutes24h = 1
  t.client.failTranscribe = 1
  const upload = () => t.api.post('/api/calls/upload').field('duration', '1').attach('audio', wav(22), 'c.wav')
  const r = await upload()
  expect(r.status).toBe(202)
  await t.pipeline.onIdle()
  expect((await t.api.post('/api/calls/' + r.body.id + '/retry')).status).toBe(202)
  await t.pipeline.onIdle()
  expect((await t.api.delete('/api/calls/' + r.body.id)).status).toBe(204)
  expect((await upload()).status).toBe(429)
  expect((await t.api.get('/api/usage')).body.remainingSeconds).toBe(16)
})
