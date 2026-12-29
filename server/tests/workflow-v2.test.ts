import { it, expect, afterEach } from 'vitest'
import { makeApp } from './helpers'
import * as repo from '../src/repo'
import { blankSheet, collectCues, clipPlan, validateSheet } from '../../shared/workflow'
import { applyReview } from '../src/review'
import { buildAnalytics } from '../src/reports'

let t: ReturnType<typeof makeApp>
afterEach(() => t?.cleanup())
function setup() {
  t = makeApp()
  repo.insertCall(t.db, {
    id: 'Q',
    title: 'Q',
    agentChannel: 0,
    agentName: '',
    customerName: '',
    callDate: '2026-12-24',
    source: 'upload',
    stageLog: [],
  })
  const fused = { emotion: 'neutral', confidence: 0.8 } as const
  repo.replaceUtterances(
    t.db,
    'Q',
    ['unknown', 'agent', 'customer', 'customer'].map((speaker, i) => ({
      speaker: speaker as 'customer' | 'agent' | 'unknown',
      start: i * 2,
      end: i * 2 + 1,
      text: 'Cho tôi gặp quản lý',
      decision: 'ABSTAIN',
      fused,
      acoustic: fused,
      lexical: fused,
      conflictAlert: true,
    })),
  )
  repo.updateCall(t.db, 'Q', { status: 'ready', duration: 8 })
  repo.refreshDerived(t.db, 'Q')
  return repo.getCallDetail(t.db, 'Q')!
}
function valid() {
  const sheet = blankSheet()
  sheet.issue = 'Thiếu hàng'
  sheet.response = 'Đã tạo yêu cầu'
  sheet.outcome = 'pending'
  sheet.evidence = 'u0003'
  sheet.items.forEach((a) => (a.result = 'pass'))
  return sheet
}
const done = {
  baseVersion: 1,
  opStatus: 'compliant',
  emoStatus: 'customer_frustrated',
  utterances: {},
  moments: {},
  complete: true,
} as const
it('locates transcript cues by customer role and never promotes ambiguity to a fault', () => {
  const c = setup()
  const cues = collectCues(c.utterances, c.moments)
  expect(cues.map((x) => x.id)).toEqual(['u0003', 'u0004'])
  expect(cues.every((x) => x.source === 'text')).toBe(true)
  expect(c.riskScore).toBeNull()
  expect(clipPlan(cues, 8, 1)).toEqual([{ start: 3, end: 8, ids: ['u0003', 'u0004'] }])
  expect(
    collectCues(
      c.utterances.map((u) => ({ ...u, text: 'Tôi cảm ơn' })),
      c.moments,
    ),
  ).toEqual([])
})
it('finds repeated contact and explicit timed follow-up without guessing the speaker or a violation', () => {
  const turns = [
    ['customer', 'Bên mình hỗ trợ nhanh quá ha, gọi ba lần rồi vẫn bắt chờ!'],
    ['agent', 'Đơn hàng sẽ được giao trong 24 giờ tới, tôi gửi mã theo dõi qua tin nhắn nhé.'],
    ['agent', 'Em sẽ gọi lại cho anh trước 10 giờ sáng mai.'],
    ['customer', 'Tôi gọi 3 lần rồi.'],
    ['unknown', 'Tôi gọi 3 lần rồi.'],
    ['unknown', 'Em sẽ gọi lại trước 10 giờ.'],
    ['agent', 'Em không hứa sẽ gọi lại trước 10 giờ.'],
    ['customer', 'Tôi chưa hề gọi hai lần.'],
    ['agent', 'Tôi gọi ba lần rồi.'],
    ['agent', 'Em sẽ gửi sau.'],
  ].map(([speaker, text], i) => ({ id: String(i), speaker, text, start: i, end: i + 1 }))
  const cues = collectCues(turns, [])
  expect(cues.map(c => c.id)).toEqual(['0', '1', '2', '3'])
  expect(cues.every(c => c.source === 'text')).toBe(true)
  expect(cues[1].reason).toContain('thời hạn')
})
it('keeps an incomplete sheet in draft only and rejects invented evidence even for drafts', async () => {
  setup()
  const put = (x: object) => t.api.put('/api/calls/Q/review').send({ ...done, ...x })
  const draft = blankSheet()
  expect((await put({ sheet: draft })).status).toBe(409)
  expect((await put({ sheet: { ...draft, evidence: 'outside' }, complete: false })).status).toBe(400)
  expect(repo.getCallDetail(t.db, 'Q')?.version).toBe(1)
  expect((await put({ sheet: draft, complete: false })).status).toBe(200)
  expect((await put({ baseVersion: 2 })).status).toBe(409)
})
it('ties a negative finding to its own cited utterance and requires a human explanation', () => {
  const c = setup()
  const sheet = valid()
  const fail = sheet.items[2]
  fail.result = 'miss'
  const check = () =>
    validateSheet(
      sheet,
      'violation',
      'customer_frustrated',
      c.utterances.map((x) => ({ ...x, flagged: x.id === 'u0002' })),
    )
  expect(check()).toBeTruthy()
  fail.evidence = 'u0002'
  expect(check()).toBeTruthy()
  fail.note = 'Thiếu hướng dẫn bổ sung'
  expect(check()).toBeNull()
  expect(validateSheet(sheet, 'compliant', 'confirmed_calm', c.utterances)).toBeTruthy()
  const res = applyReview(t.db, 'Q', {
    ...done,
    sheet,
    opStatus: 'violation',
    utterances: { u0002: { flagged: true } },
  })
  expect(res.sheet).toEqual(sheet)
  expect(res.unreviewedAbstainCount).toBe(4)
  expect(res.reviewStatus).toBe('reviewed')
  expect(buildAnalytics(t.db, {}).workflow).toMatchObject({ complete: 1, byOutcome: { pending: 1 } })
  expect(res.auditLogs.some((a) => (a.after as { sheet?: unknown })?.sheet)).toBe(true)
})
it('does not silently carry over a conclusion when its source evidence is edited', () => {
  setup()
  const original = applyReview(t.db, 'Q', { ...done, sheet: valid() })
  const changed = applyReview(t.db, 'Q', {
    baseVersion: original.version,
    utterances: { u0003: { text: 'Khác' } },
    moments: {},
  })
  expect(changed.reviewStatus).toBe('in_progress')
  expect(changed.sheet?.needsReview).toBe(true)
  expect(buildAnalytics(t.db, {}).workflow.complete).toBe(0)
  expect(() => applyReview(t.db, 'Q', { ...done, baseVersion: changed.version })).toThrow()
})
it('keeps old conclusions separate from completed evidence sheets', () => {
  setup()
  applyReview(t.db, 'Q', done)
  expect(buildAnalytics(t.db, {}).workflow).toMatchObject({ complete: 0, legacy: 1 })
})
it('does not turn unknown speakers into a customer conclusion', () => {
  const c = setup()
  const turns = c.utterances.map((u) => ({ ...u, speaker: 'unknown' as const }))
  const sheet = valid()
  expect(validateSheet(sheet, 'compliant', 'confirmed_calm', turns)).toBeTruthy()
  sheet.limit = 'Không xác định được vai'
  sheet.items.forEach((a) => (a.result = 'unclear'))
  expect(validateSheet(sheet, 'inconclusive', 'inconclusive', turns)).toBeNull()
})
it('does not allow a second-hand flag to substantiate an unrelated finding', () => {
  setup()
  const sheet = valid()
  Object.assign(sheet.items[1], { result: 'miss', evidence: 'u0002', note: 'Không hỏi xác nhận' })
  expect(() =>
    applyReview(t.db, 'Q', { ...done, sheet, opStatus: 'violation', utterances: { u0004: { flagged: true } } }),
  ).toThrow()
})
it('requires a customer anchor to escalate, not an agent flag', () => {
  setup()
  expect(() =>
    applyReview(t.db, 'Q', {
      ...done,
      sheet: valid(),
      emoStatus: 'escalated_risk',
      utterances: { u0002: { flagged: true } },
    }),
  ).toThrow()
})
it('preserves completed QA through isolated AI label changes and requires a review after a role swap', async () => {
  setup()
  applyReview(t.db, 'Q', { ...done, sheet: valid() })
  const label = applyReview(t.db, 'Q', {
    baseVersion: 2,
    utterances: { u0002: { decision: 'corrected', emotion: 'happy' } },
    moments: {},
  })
  expect(label.reviewStatus).toEqual('reviewed')
  const r = await t.api.post('/api/calls/Q/swap-speakers').send({ baseVersion: 3 })
  expect(r.body.sheet.needsReview).toBe(true)
  expect(r.body.opStatus).toBe('unassessed')
})
it('keeps assisted hints, editorial changes and QA decisions out of the control arms', async () => {
  setup()
  t.db.prepare("UPDATE calls SET audio_file='Q/a.wav' WHERE id='Q'").run()
  const edits = { u0001: { text: 'Secret edit', speaker: 'customer', flagged: true } } as const
  expect(() => applyReview(t.db, 'Q', { ...done, sheet: valid(), utterances: edits })).toThrow(/Lưu bản nháp/)
  const first = applyReview(t.db, 'Q', { baseVersion: 1, complete: false, utterances: edits, moments: {} })
  expect(first.version).toBe(2)
  applyReview(t.db, 'Q', { ...done, baseVersion: first.version, sheet: valid() })
  expect((await t.api.get('/api/study/Q?arm=C')).status).toBe(409)
  const get = (arm: string) => t.api.get('/api/study/Q?v=2&arm=' + arm)
  expect((await get('E')).status).toBe(400)
  const a = await get('A'),
    b = await get('B'),
    c = await get('C')
  expect(a.status).toBe(200)
  expect(a.body.turns).toHaveLength(0)
  expect(b.body.turns).toHaveLength(4)
  expect(b.body.turns[0].speaker).toBe('unknown')
  expect(b.body.cues).toHaveLength(0)
  expect(c.body.turns).toEqual(b.body.turns)
  expect(c.body.cues.map((q: { id: string }) => q.id)).toEqual(['u0003', 'u0004'])
  const d = await get('D')
  expect(d.body.cues).toEqual(c.body.cues)
  expect(new Set([a,b,c,d].map(r=>r.body.snapshot)).size).toBe(1)
  for (const r of [a, b, c, d])
    expect(JSON.stringify(r.body)).not.toMatch(
      /Secret edit|Thiếu hàng|ABSTAIN|opStatus|acoustic|lexical|flagged|auditLogs/,
    )
})

it('only exports the pinned completed sheet, excluding names, transcript, free text and full review log', async () => {
  setup()
  const url = '/api/calls/Q/export.qa.json?version='
  expect((await t.api.get(url + 1)).status).toBe(409)
  const result = applyReview(t.db, 'Q', { ...done, sheet: valid(), overallNote: 'Private note' })
  expect((await t.api.get(url + 1)).status).toBe(409)
  const r = await t.api.get(url + result.version)
  expect(r.status).toBe(200)
  expect(r.body.evidence).toEqual({ id: 'u0003', start: 4, end: 5 })
  expect(r.body.items.length).toBe(4)
  expect(r.text).not.toMatch(/Private note|Thiếu hàng|Cho tôi|audit|username|actor|speaker/)
})

it('isolates the extra SER cue for D on the same original call without running the worker', async () => {
  setup()
  t.db.prepare("UPDATE calls SET audio_file='Q/a.wav' WHERE id='Q'").run()
  repo.replaceUtterances(t.db,'Q', ['neutral','angry'].map((emotion,i)=>({
    speaker:'customer' as const, start:i*4,end:i*4+2, text:i?'Ừ, vậy cũng được.':'Xin hoàn tiền.',
    fused:{emotion:emotion as 'neutral'|'angry',confidence:0.9},decision:'AUTO_ACCEPT' as const
  })))
  const read=async (arm:string)=>(await t.api.get('/api/study/Q?v=2&arm='+arm)).body
  const c=await read('C'),d=await read('D')
  expect(d.turns).toEqual(c.turns)
  expect(c.cues.map((q:{source:string})=>q.source)).toEqual(['text'])
  expect(d.cues.map((q:{source:string})=>q.source)).toEqual(['text','emotion'])
  expect(d.snapshot).toMatch(/^[a-f0-9]{64}$/)
  expect(c.snapshot).toBe(d.snapshot)
})

it('v3 gives C and D the same neutral fallback and keeps v2 frozen', async () => {
  setup()
  t.db.prepare("UPDATE calls SET audio_file='Q/a.wav' WHERE id='Q'").run()
  const read = async (arm: string, v = 3) => (await t.api.get('/api/study/Q?v=' + v + '&arm=' + arm)).body
  const c = await read('C')
  expect(c.protocol).toEqual('isemotalk.trial.v3')
  expect(c.cues).toHaveLength(3)
  expect(c.cues[0]).toMatchObject({ id: 'u0001', source: 'text', reason: expect.stringContaining('chưa xác định') })
  expect((await read('D')).cues).toEqual(c.cues)
  for(const k of ['A','B']) {
    const packet = await read(k)
    expect(packet.cues).toEqual([])
    expect(packet.snapshot).toBe(c.snapshot)
  }
  const old = await read('D',2)
  expect(old.cues).toHaveLength(2)
  expect(old.snapshot).not.toBe(c.snapshot)
})
