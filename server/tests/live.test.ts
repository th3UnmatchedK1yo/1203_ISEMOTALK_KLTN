import { afterEach, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { makeApp } from './helpers'
import { result } from './liveFixture'
import { type InferenceClient } from '../src/inference/client'
import { advise, suggest, type LiveTurn } from '../../shared/assist'
import request from 'supertest'
import { createApp } from '../src/app'

let t: ReturnType<typeof makeApp>
afterEach(() => {
  t?.cleanup()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})
const sdp = 'v=0\r\ns=audio session\r\nm=audio 9 RTP 111\r\n'
it('keeps signalling private, accepts a single peer and prevents guests submitting chunks', async () => {
  t = makeApp()
  const api = t.api
  const { body: r } = await api.post('/api/live/start').send({ offer: sdp }).expect(200)
  await api.post('/api/live/start').send({}).expect(409)
  await api.post('/api/live/state').send({}).expect(403)
  const x = await api.post('/api/live/join').send({ id: r.id }).expect(200)
  expect(x.body.offer).toBe(sdp)
  await api.post('/api/live/join').send({ id: r.id }).expect(404)
  await api.post('/api/live/answer').set('X-Live-Key', r.key).send({ answer: sdp }).expect(409)
  await api.post('/api/live/answer').set('X-Live-Key', x.body.key).send({ answer: sdp }).expect(200)
  const state = await api.post('/api/live/state').set('X-Live-Key', r.key).expect(200)
  expect(state.body.answer).toBe(sdp)
  await api.post('/api/live/clip').set('X-Live-Key', x.body.key).send(Buffer.alloc(32000)).expect(403)
  await api.post('/api/live/end').set('X-Live-Key', x.body.key).expect(200)
  await api.post('/api/live/state').set('X-Live-Key', r.key).expect(403)
})
it('requires an authenticated administrator for the inference session', async () => {
  t = makeApp()
  vi.stubEnv('ISEMO_ADMIN_PASSWORD', 'admin-test-secret-123')
  vi.stubEnv('ISEMO_QA_PASSWORD', 'qa-test-secret-123')
  const api = request.agent(createApp({ ...t, config: { ...t.config, authDisabled: false } }))
  const post = (url: string) =>
    api
      .post('/api/' + url)
      .set('Host', 'localhost:5173')
      .set('Origin', 'http://localhost:5173')
  await post('live/start').send({}).expect(401)
  await post('auth/login').send({ username: 'qa_reviewer', password: 'qa-test-secret-123' }).expect(200)
  await post('live/start').send({}).expect(403)
  await post('live/clip').send(Buffer.alloc(32000)).expect(403)
})
it('reserves quota, bounds PCM, hides abstained labels and removes temporary audio', async () => {
  t = makeApp()
  t.config.audioMinutes24h = 1
  const analyze = vi.fn<NonNullable<InferenceClient['analyze']>>(async (input) => {
    expect(fs.readFileSync(input.filePath).toString('ascii', 0, 4)).toBe('RIFF')
    return result('angry', true)
  })
  Object.assign(t.client, { analyze })
  const { body: r } = await t.api.post('/api/live/start').send({}).expect(200)
  const post = (n: number) =>
    t.api
      .post('/api/live/clip')
      .set('X-Live-Key', r.key)
      .type('application/octet-stream')
      .send(Buffer.alloc(n))
  await post(230001).expect(413)
  await post(17001).expect(400)
  const { body } = await post(64000).expect(200)
  expect(body.turns[1]).toMatchObject({ emotion: null, decision: 'ABSTAIN', conflict: true })
  expect(fs.readdirSync(path.join(t.config.uploadsDir, '.tmp'))).toEqual([])
  expect((await t.api.get('/api/usage')).body.remainingSeconds).toBe(58)
  await post(64000).expect(429)
  expect(analyze).toHaveBeenCalledTimes(1)
})
it('expires a lost station and cleans up on a rejected clip', async () => {
  t = makeApp()
  const { body: r } = await t.api.post('/api/live/start').send({})
  const start = Date.now()
  vi.spyOn(Date, 'now').mockReturnValue(start + 46000)
  await t.api.post('/api/live/state').set('X-Live-Key', r.key).expect(403)
  const { body: s } = await t.api.post('/api/live/start').send({}).expect(200)
  Object.assign(t.client, { analyze: async () => ({ ...result(), contractVersion: 'old' }) })
  await t.api
    .post('/api/live/clip')
    .set('X-Live-Key', s.key)
    .type('application/octet-stream')
    .send(Buffer.alloc(64000))
    .expect(502)
  expect(fs.readdirSync(path.join(t.config.uploadsDir, '.tmp'))).toEqual([])
})
it('keeps uncertain signals in review, separates commitments, caps repeats and never infers emotion for unknown roles', () => {
  const t: LiveTurn = {
    id: 'u1',
    start: 1,
    end: 3,
    speaker: 'customer',
    conflict: true,
    decision: 'ABSTAIN',
    confidence: null,
    emotion: null,
    text: 'vâng',
  }
  expect(advise(t)?.action).toBe('review')
  const a = { ...t, decision: 'AUTO_ACCEPT' as const, conflict: false, confidence: 0.9, emotion: 'neutral' }
  const b = { ...a, id: 'u2', start: 5, end: 7, emotion: 'angry' }
  expect(advise(b, a)?.action).toBe('confirm')
  expect(advise({ ...b, speaker: 'unknown' }, a)).toBeNull()
  expect(advise({ ...b, start: 42 }, a)).toBeNull()
  expect(advise(b, t)).toBeNull()
  expect(advise({ ...t, speaker: 'agent', text: 'Em sẽ gọi lại trong 24 giờ' })?.action).toBe('promise')
  expect(suggest([t, { ...t, start: 5 }, { ...t, start: 26 }])).toHaveLength(2)
})

it('keeps denials quiet, preserves a later issue and separates escalation requests from generic cues', () => {
  const cue = (text: string) =>
    advise({
      id: 't1',
      speaker: 'customer',
      text,
      start: 1,
      end: 6,
      emotion: null,
      confidence: null,
      decision: 'ABSTAIN',
      conflict: false,
    })?.action
  expect(cue('Tôi không yêu cầu hoàn tiền.')).toBeUndefined()
  expect(cue('Tôi không cần chuyển máy cho quản lý')).toBeUndefined()
  expect(cue('Tôi không bị trừ tiền hai lần')).toBeUndefined()
  expect(cue('Tôi không muốn hoàn tiền nhưng vẫn chưa nhận được thẻ')).toBe('check')
  expect(cue('Chị đã gọi cho bên em ba lần rồi mà vẫn chưa được xử lý')).toBe('repeat')
  expect(cue('Chị chờ ba lần rồi')).toBe('repeat')
  expect(cue('Tôi muốn gặp quản lý')).toBe('escalate')
  expect(cue('Tôi chưa được hoàn tiền')).toBe('check')
})
