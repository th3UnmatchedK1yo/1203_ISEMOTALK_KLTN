import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { seedDemo } from '../src/seed'
import { makeApp } from './helpers'

let t: ReturnType<typeof makeApp>
beforeEach(() => {
  t = makeApp()
})
afterEach(() => t.cleanup())

const wav = Buffer.from('RIFF....WAVEfmt ')

const CONTRACT_V2_JSON = {
  call: {
    title: 'Ca Contract v2',
    agentName: 'NV Minh',
    customerName: 'KH An',
    provenance: 'real', // must always be forced to 'imported' on import
  },
  utterances: [
    {
      speaker: 'agent',
      originalSpeaker: 'agent',
      start: 0,
      end: 5,
      text: 'Chào anh, em hỗ trợ gì ạ?',
      originalText: 'Chào anh, em hỗ trợ gì ạ?',
      acoustic: { emotion: 'neutral', confidence: 0.82, probs: { neutral: 0.82, happy: 0.08, sad: 0.05, angry: 0.05 } },
      lexical: { emotion: 'neutral', confidence: 0.86, probs: { neutral: 0.86, happy: 0.08, sad: 0.03, angry: 0.03 } },
      fused: { emotion: 'neutral', confidence: 0.85, probs: { neutral: 0.85, happy: 0.08, sad: 0.04, angry: 0.03 } },
      gateBeta: 0.14,
      jsdCrossModal: 0.003988811047160522,
      jsdBasis: 'base2_exposed_modalities',
      asrConf: 0.93,
      reliabilityScore: 0.81,
      conformalSet: ['neutral'],
      decision: 'AUTO_ACCEPT',
      abstainReason: null,
      conflictAlert: false,
      metadataStatus: 'complete',
      review: { decision: 'confirmed', emotion: null, note: 'Must not be restored on import' },
    },
    {
      speaker: 'customer',
      start: 5,
      end: 11,
      text: 'Bên mình hỗ trợ nhanh quá ha!',
      acoustic: { emotion: 'angry', confidence: 0.72, probs: { neutral: 0.1, happy: 0.05, sad: 0.13, angry: 0.72 } },
      lexical: { emotion: 'happy', confidence: 0.68, probs: { neutral: 0.15, happy: 0.68, sad: 0.07, angry: 0.1 } },
      fused: { emotion: 'angry', confidence: 0.46, probs: { neutral: 0.12, happy: 0.3, sad: 0.12, angry: 0.46 } },
      gateBeta: 0.25,
      jsdCrossModal: 0.4343970579318967,
      jsdBasis: 'base2_exposed_modalities',
      asrConf: 0.82,
      reliabilityScore: 0.29,
      conformalSet: ['angry', 'happy'],
      decision: 'ABSTAIN',
      abstainReason: 'CONFORMAL_AMBIGUOUS_AND_MODAL_CONFLICT',
      conflictAlert: true,
      metadataStatus: 'complete',
    },
    {
      speaker: 'customer',
      start: 11,
      end: 16,
      text: '',
      acoustic: { emotion: 'sad', confidence: 0.41, probs: { neutral: 0.31, happy: 0.08, sad: 0.41, angry: 0.2 } },
      lexical: null,
      fused: { emotion: 'sad', confidence: 0.41, probs: { neutral: 0.31, happy: 0.08, sad: 0.41, angry: 0.2 } },
      gateBeta: 0,
      jsdCrossModal: null,
      jsdBasis: null,
      asrConf: null,
      reliabilityScore: 0.1,
      conformalSet: [],
      decision: 'ABSTAIN',
      abstainReason: 'CONFORMAL_EMPTY',
      conflictAlert: false,
      metadataStatus: 'complete',
    },
  ],
}

async function importV2() {
  const res = await t.api
    .post('/api/calls/import')
    .attach('results', Buffer.from(JSON.stringify(CONTRACT_V2_JSON)), 'v2.json')
  expect(res.status).toBe(202)
  await t.pipeline.onIdle()
  return res.body.id as string
}

describe('Phase 1B-2B API integration: Contract v2, round-trip, review routing, exports & seed', () => {
  it('forces imported provenance, drops imported human verdicts, and round-trips lossless v2 JSON evidence', async () => {
    const id = await importV2()
    const detail = (await t.api.get(`/api/calls/${id}`)).body
    expect(detail.provenance).toBe('imported')
    expect(detail.reviewStatus).toBe('unreviewed')
    expect(detail.utterances[0].review.decision).toBeNull()
    expect(detail.utterances[0].conflictAlert).toBe(false)
    expect(detail.utterances[1].conflictAlert).toBe(true)
    expect(detail.utterances[1].conformalSet).toEqual(['angry', 'happy'])
    expect(detail.utterances[2].text).toBe('')
    expect(detail.utterances[2].conformalSet).toEqual([])
    expect(detail.utterances[2].conflictAlert).toBe(false)
    expect(detail.utterances[2].jsdCrossModal).toBeNull()

    const exported = (await t.api.get(`/api/calls/${id}/export.json`)).body
    const re = await t.api
      .post('/api/calls/import')
      .attach('results', Buffer.from(JSON.stringify(exported)), 'roundtrip.json')
    expect(re.status).toBe(202)
    await t.pipeline.onIdle()
    const copy = (await t.api.get(`/api/calls/${re.body.id}`)).body
    expect(copy.provenance).toBe('imported')
    expect(copy.utterances[0].fused.probs).toEqual(CONTRACT_V2_JSON.utterances[0].fused.probs)
    expect(copy.utterances[1].jsdBasis).toBe('base2_exposed_modalities')
    expect(copy.utterances[1].conflictAlert).toBe(true)
    expect(copy.utterances[2].conformalSet).toEqual([])
    expect(copy.utterances[2].conflictAlert).toBe(false)
    expect(copy.utterances[2].jsdCrossModal).toBeNull()
  })

  it('rejects invalid v2 import and cleans up uploaded audio file without leaving orphan rows', async () => {
    const bad = {
      utterances: [
        {
          speaker: 'customer',
          start: 0,
          end: 4,
          text: 'Sai tổng xác suất',
          fused: { emotion: 'angry', confidence: 0.9, probs: { neutral: 0.5, happy: 0.5, sad: 0.5, angry: 0.9 } },
        },
      ],
    }
    const res = await t.api
      .post('/api/calls/import')
      .attach('results', Buffer.from(JSON.stringify(bad)), 'bad.json')
      .attach('audio', wav, 'bad.wav')
    expect(res.status).toBe(400)
    expect((await t.api.get('/api/calls')).body.total).toBe(0)
    const dirs = fs.readdirSync(t.config.uploadsDir).filter((n) => !n.startsWith('.'))
    expect(dirs).toHaveLength(0)
  })

  it('blocks incomplete OP/EMO with 409, persists OP/EMO + audit logs, and exports feedback.jsonl', async () => {
    const id = await importV2()
    const call = (await t.api.get(`/api/calls/${id}`)).body
    expect(call.dominantEmotion).toBeNull()

    const blocked = await t.api.put(`/api/calls/${id}/review`).send({ baseVersion: call.version, complete: true })
    expect(blocked.status).toBe(409)
    expect(blocked.body.code).toBe('incomplete_assessment')
    expect(blocked.body.error).toMatch(/OP.*EMO/)

    const resolved = await t.api.put(`/api/calls/${id}/review`).send({
      baseVersion: call.version,
      actor: 'qa_linh',
      opStatus: 'compliant',
      emoStatus: 'customer_frustrated',
      complete: true,
      utterances: {
        [call.utterances[1].id]: { decision: 'corrected', emotion: 'angry', note: 'Giọng mỉa mai rõ' },
        [call.utterances[2].id]: { decision: 'corrected', emotion: 'sad' },
      },
    })
    expect(resolved.status).toBe(200)
    expect(resolved.body.reviewStatus).toBe('reviewed')
    expect(resolved.body.opStatus).toBe('compliant')
    expect(resolved.body.emoStatus).toBe('customer_frustrated')

    const logs = (await t.api.get(`/api/calls/${id}/audit-logs`)).body.items
    expect(logs.length).toBeGreaterThan(0)
    expect(logs.some((l: { actor: string }) => l.actor === 'qa_linh')).toBe(true)

    const fb = await t.api.get('/api/export/feedback.jsonl?provenance=imported').buffer(true).parse((res, done) => {
      let body = ''; res.setEncoding('utf8'); res.on('data', chunk => { body += chunk }); res.on('end', () => done(null, { text: body })); res.on('error', done)
    })
    expect(fb.status).toBe(200)
    expect(fb.headers['content-disposition']).toContain('isemotalk-feedback.jsonl')
    const rows = (fb.body.text as string).trim().split('\n').map((l) => JSON.parse(l))
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      annotation_type: 'reviewer_feedback',
      human_emotion: 'angry',
      op_status: 'compliant',
      emo_status: 'customer_frustrated',
    })

    const fbMock = await t.api.get('/api/export/feedback.jsonl?provenance=mock').buffer(true).parse((res, done) => {
      let body = ''; res.setEncoding('utf8'); res.on('data', chunk => { body += chunk }); res.on('end', () => done(null, { text: body })); res.on('error', done)
    })
    expect((fbMock.body.text as string).trim()).toBe('')
  })

  it('supports nullable negativeRatio, filters, required baseVersion on swap-speakers, retry and warmup', async () => {
    const id = await importV2()
    const call = (await t.api.get(`/api/calls/${id}`)).body

    const analytics = (await t.api.get('/api/analytics')).body
    expect(analytics.attention).toHaveLength(0)
    expect(analytics.labelQueue).toHaveLength(1)
    expect(analytics.labelQueue[0].negativeRatio).toBeNull()
    expect(analytics.selective).toMatchObject({ autoAccept: 1, abstain: 2, emptyConformal: 1 })

    // Repo filter bindings
    expect((await t.api.get('/api/calls?abstain=1')).body.total).toBe(1)
    expect((await t.api.get('/api/calls?conflict=1')).body.total).toBe(1)
    expect((await t.api.get('/api/calls?attention=1')).body.total).toBe(0)
    expect((await t.api.get('/api/calls?labels=1')).body.total).toBe(1)
    expect((await t.api.get('/api/calls?opStatus=unassessed')).body.total).toBe(1)
    expect((await t.api.get('/api/calls?opStatus=compliant')).body.total).toBe(0)

    // swap-speakers requires baseVersion and forwards version_conflict
    expect((await t.api.post(`/api/calls/${id}/swap-speakers`).send({})).status).toBe(400)
    const staleSwap = await t.api.post(`/api/calls/${id}/swap-speakers`).send({ baseVersion: call.version + 99 })
    expect(staleSwap.status).toBe(409)
    expect(staleSwap.body.code).toBe('version_conflict')

    const swapped = await t.api
      .post(`/api/calls/${id}/swap-speakers`)
      .send({ baseVersion: call.version, actor: 'qa_linh' })
    expect(swapped.status).toBe(200)
    expect(swapped.body.utterances[0].speaker).toBe('customer')
    expect(swapped.body.auditLogs.some((l: { action: string }) => l.action === 'SWAP_SPEAKERS')).toBe(true)

    // Warmup & retry flow
    expect((await t.api.get('/api/inference/warmup')).status).toBe(200)
    expect((await t.api.post(`/api/calls/${id}/retry`)).status).toBe(409)

    t.client.failTranscribe = 1
    const up = await t.api.post('/api/calls/upload').attach('audio', wav, 'retry.wav')
    await t.pipeline.onIdle()
    expect((await t.api.get(`/api/calls/${up.body.id}`)).body.status).toBe('failed')
    expect((await t.api.post(`/api/calls/${up.body.id}/retry`)).status).toBe(202)
    await t.pipeline.onIdle()
    expect((await t.api.get(`/api/calls/${up.body.id}`)).body.status).toBe('ready')
  })

  it('seeds consistent v2 + legacy + all-ABSTAIN + audio-only demo fixtures cleanly', async () => {
    const res = seedDemo(t.db, t.config)
    expect(res.created).toBeGreaterThanOrEqual(5)
    const list = (await t.api.get('/api/calls?pageSize=50')).body
    const titles = list.items.map((c: { title: string }) => c.title)
    expect(titles.some((x: string) => x.includes('Showcase Contract v2'))).toBe(true)
    expect(titles.some((x: string) => x.includes('Legacy'))).toBe(true)
    expect(titles.some((x: string) => x.includes('ABSTAIN'))).toBe(true)

    for (const item of list.items) {
      if (item.hasAudio) {
        const audioRes = await t.api.get(`/api/calls/${item.id}/audio`)
        expect([200, 206]).toContain(audioRes.status)
      }
      const d = (await t.api.get(`/api/calls/${item.id}`)).body
      expect(d.provenance).toBe('mock')
      if (d.title.includes('Showcase Contract v2')) {
        const audioPath = path.join(t.config.uploadsDir, d.id, 'audio.wav')
        expect(fs.existsSync(audioPath)).toBe(true)
        expect(fs.readFileSync(audioPath).readUInt16LE(22)).toBe(d.channels)
        expect(d.utterances.some((u: { decision: string }) => u.decision === 'AUTO_ACCEPT')).toBe(true)
        expect(d.utterances.some((u: { abstainReason: string }) => u.abstainReason === 'CONFORMAL_AMBIGUOUS_AND_MODAL_CONFLICT')).toBe(true)
        expect(d.utterances.some((u: { abstainReason: string }) => u.abstainReason === 'LOW_ASR_CONFIDENCE')).toBe(true)
        expect(d.utterances.some((u: { conformalSet: string[] | null }) => Array.isArray(u.conformalSet) && u.conformalSet.length === 0)).toBe(true)
        expect(d.utterances.some((u: { text: string; lexical: unknown }) => u.text === '' && u.lexical === null)).toBe(true)
      }
    }
  })
  it('rolls back rows and disk if SQLite fails after moving an audio file', async () => {
    t.db.exec("CREATE TRIGGER deny_import BEFORE INSERT ON utterances BEGIN SELECT RAISE(ABORT,'injected failure'); END")
    const response = await t.api.post('/api/calls/import').attach('results', Buffer.from(JSON.stringify(CONTRACT_V2_JSON)), 'v2.json').attach('audio', wav, 'test.wav')
    expect(response.status).toBe(500)
    expect((await t.api.get('/api/calls')).body.total).toBe(0)
    expect(fs.readdirSync(t.config.uploadsDir).filter(n => !n.startsWith('.'))).toHaveLength(0)
    expect(fs.readdirSync(path.join(t.config.uploadsDir, '.tmp'))).toHaveLength(0)
  })
  it('rejects wrong multipart field and malformed JSON without orphan temporary files', async () => {
    const response = await t.api.post('/api/calls/upload').attach('audio', wav, 'test.wav').attach('results', Buffer.from('{}'), 'wrong.json')
    expect(response.status).toBe(400)
    expect(fs.readdirSync(path.join(t.config.uploadsDir, '.tmp'))).toHaveLength(0)
    const id = await importV2()
    expect((await t.api.put(`/api/calls/${id}/review`).set('Content-Type','application/json').send('{broken')).status).toBe(400)
  })
  it('does not delete an actively processing call', async () => {
    const id = await importV2()
    t.db.prepare("UPDATE calls SET status='processing' WHERE id=?").run(id)
    expect((await t.api.delete(`/api/calls/${id}`)).status).toBe(409)
    expect((await t.api.get(`/api/calls/${id}`)).status).toBe(200)
  })

})
it('persists call-level QA over HTTP without turning an abstention into training feedback', async () => {
  const id = await importV2()
  const call=(await t.api.get(`/api/calls/${id}`)).body
  const res=await t.api.put(`/api/calls/${id}/review`).send({
    baseVersion:call.version,opStatus:'compliant',emoStatus:'confirmed_calm',complete:true,
  })
  expect(res.status).toBe(200)
  expect(res.body).toMatchObject({reviewStatus:'reviewed',unreviewedAbstainCount:2})
  expect(res.body.utterances[1].review.decision).toBeNull()
  const a=(await t.api.get('/api/analytics')).body
  expect(a).toMatchObject({attentionTotal:0, labelQueueTotal:1, review:{reviewed:1}, modelQuality:{reviewed:0}})
  expect((await t.api.get('/api/calls?attention=1')).body.total).toBe(0)
  expect((await t.api.get('/api/calls?labels=1')).body.total).toBe(1)
})
