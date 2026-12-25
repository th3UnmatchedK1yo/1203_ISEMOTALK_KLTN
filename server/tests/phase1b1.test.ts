import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { it } from 'vitest'
import { isLocalInferenceUrl, loadConfig, useMultipartTransport } from '../src/config'
import { openDb } from '../src/db'
import { computeAgreement, derive, detectMoments, finalEmotion, type Utterance } from '../src/domain'
import { HttpInferenceClient, validateAnalyzeResult, validatePredictions, type EmotionPredictionItem, type AnalyzeResult } from '../src/inference/client'

const fused = { emotion: 'angry' as const, confidence: 0.7, probs: { neutral: 0.1, happy: 0.1, sad: 0.1, angry: 0.7 } }
const prediction = (): EmotionPredictionItem => ({
  id: 'x', acoustic: fused, lexical: fused, fused, gateBeta: 0.3, jsdCrossModal: 0,
  asrConf: 0.8, reliabilityScore: 0.6, conformalSet: ['angry'], decision: 'AUTO_ACCEPT', abstainReason: null,
  conflictAlert: false, metadataStatus: 'mock', jsdBasis: 'base2_exposed_modalities',
})
const analyze = (): AnalyzeResult => ({
  contractVersion: 'ra_alser_v2', provenance: 'mock', speakerSource: 'provided',
  probe: { duration: 5, channels: 1, sampleRate: 16000, peaks: [0, 1] },
  utterances: [{ id: 'x', start: 0, end: 5, text: 't', speaker: 'customer', asrConf: 0.8 }], predictions: [prediction()],
})
const utt = (id: string, start: number, decision?: Utterance['decision']): Utterance => ({
  id, idx: start, speaker: 'customer', start, end: start + 5, text: 't', fused, acoustic: fused, lexical: fused,
  agreement: 'high', decision, review: { decision: null, emotion: null, note: '' }, flagged: false, textEdited: false, speakerEdited: false,
})

it('chooses legacy for loopback including IPv6 and multipart for remote', () => {
  assert.equal(isLocalInferenceUrl('http://[::1]:8001'), true)
  assert.equal(useMultipartTransport({ inferenceTransport: 'auto', inferenceUrl: 'http://localhost:8001' }), false)
  assert.equal(useMultipartTransport({ inferenceTransport: 'auto', inferenceUrl: 'https://worker.example.com' }), true)
  assert.equal(useMultipartTransport({ inferenceTransport: 'multipart', inferenceUrl: 'http://localhost:8001' }), true)
  assert.throws(() => loadConfig({ inferenceUrl: 'file:///tmp/test' }))
})
it('migrates old SQLite rows before creating risk index and preserves NULL legacy metadata', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'phase1b1-'))
  const file = path.join(dir, 'legacy.sqlite')
  try {
    const old = new Database(file)
    old.exec(`CREATE TABLE calls(id TEXT PRIMARY KEY, call_date TEXT, priority TEXT);
      CREATE TABLE utterances(call_id TEXT, id TEXT, idx INTEGER, text TEXT, agreement TEXT, PRIMARY KEY(call_id,id));
      INSERT INTO calls VALUES ('c1','2026-12-02','high');
      INSERT INTO utterances VALUES ('c1','u1',0,'keep me','conflict');`)
    old.close()
    const db = openDb(file)
    try {
      assert.deepEqual(db.prepare('SELECT id, priority, risk_score FROM calls').get(), { id: 'c1', priority: 'high', risk_score: null })
      assert.deepEqual(db.prepare('SELECT text, agreement, conflict_alert, conformal_set, metadata_status FROM utterances').get(), { text: 'keep me', agreement: 'conflict', conflict_alert: null, conformal_set: null, metadata_status: null })
      assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_calls_risk'").get())
    } finally { db.close() }
    openDb(file).close()
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
it('creates v2 schema in a fresh database', () => {
  const db = openDb(':memory:')
  try {
    assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='audit_logs'").get())
    assert.ok((db.prepare('PRAGMA table_info(utterances)').all() as {name:string}[]).some((r) => r.name === 'jsd_basis'))
  } finally { db.close() }
})
it('uses JSD flag instead of top-1 label disagreement', () => {
  const different = { ...fused, emotion: 'sad' as const }
  assert.equal(computeAgreement(fused, different, 0.1, 0.25, false), 'partial')
  assert.equal(computeAgreement(fused, fused, 0.3, 0.25, true), 'conflict')
  assert.equal(computeAgreement(fused, different), 'conflict')
})
it('does not interpret abstention as established emotion', () => {
  const u = utt('u1', 0, 'ABSTAIN')
  const d = derive([u])
  assert.equal(d.abstainCount, 1)
  assert.equal(d.dominantEmotion, null)
  assert.equal(d.negativeRatio, null)
  assert.equal(d.riskScore, null)
  assert.equal(finalEmotion(u), null)
  assert.equal(finalEmotion({ ...u, review: { decision: 'corrected', emotion: 'sad', note: '' } }), 'sad')
})
it('breaks sustained runs across abstentions while retaining conflict evidence', () => {
  const a = utt('a', 0, 'AUTO_ACCEPT')
  const b = { ...utt('b', 5, 'ABSTAIN'), conflictAlert: true, jsdCrossModal: 0.3 }
  const c = utt('c', 10, 'AUTO_ACCEPT')
  assert.deepEqual(detectMoments([a, b, c]).map((m) => m.type), ['modality_disagreement'])
  assert.equal(derive([a,b,c]).conflictCount, 1)
})
it('accepts v2 payload and preserves empty set with abstention', () => {
  const p = prediction()
  assert.equal(validateAnalyzeResult(analyze()).get('x')?.id, 'x')
  const out = validatePredictions([{ ...p, conformalSet: [], decision: 'ABSTAIN', abstainReason: 'CONFORMAL_EMPTY' }], ['x'], true)
  assert.deepEqual(out.get('x')?.conformalSet, [])
  assert.throws(() => validatePredictions([{ ...p, conformalSet: [] }], ['x'], true))
})
it('rejects missing, duplicate and unexpected IDs before persistence', () => {
  const p = prediction()
  assert.throws(() => validatePredictions([], ['x'], true))
  assert.throws(() => validatePredictions([p,p], ['x','y'], true))
  assert.throws(() => validatePredictions([p], ['z'], true))
  assert.throws(() => validateAnalyzeResult(analyze(), ['z']))
})
it('rejects invalid probabilities and incomplete acceptance', () => {
  const p = prediction()
  assert.throws(() => validatePredictions([{ ...p, gateBeta: 2 }], ['x'], true))
  assert.throws(() => validatePredictions([{ ...p, fused: { ...fused, probs: { ...fused.probs, angry: 0.9 } } }], ['x'], true))
  assert.throws(() => validatePredictions([{ ...p, metadataStatus: 'incomplete' }], ['x'], true))
})
it('rejects wrong remote contract and timestamps outside audio', () => {
  const r = analyze()
  assert.throws(() => validateAnalyzeResult({ ...r, contractVersion: 'other' }))
  assert.throws(() => validateAnalyzeResult({ ...r, utterances: [{ ...r.utterances[0], end: 8 }] }))
})
it('legacy top-1 response is still supported', () => {
  const p = { emotion: 'neutral' as const, confidence: 0.7 }
  assert.equal(validatePredictions([{ id: 'x', acoustic: null, lexical: null, fused: p }], ['x']).size, 1)
})
it('passes auth and stereo channel through multipart and legacy; warmup uses readiness', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'phase1b1-http-'))
  const file = path.join(dir, 'audio.wav')
  writeFileSync(file, 'test audio bytes')
  const original = globalThis.fetch
  const routes: string[] = []
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    routes.push(url)
    assert.equal(new Headers(init?.headers).get('X-API-Key'), 'key-test')
    assert.equal(init?.redirect, 'error')
    if (url.endsWith('/analyze')) {
      const form = init?.body as FormData
      assert.equal(form.get('agent_channel'), '1')
      assert.equal(await (form.get('file') as Blob).text(), 'test audio bytes')
      assert.equal(JSON.parse(String(form.get('utterances_json')))[0].id, 'x')
    } else if (url.endsWith('/emotion')) {
      assert.equal(JSON.parse(String(init?.body)).agent_channel, 1)
    }
    return new Response(JSON.stringify(analyze()), { status: 200 })
  }) as typeof fetch
  try {
    const client = new HttpInferenceClient('http://localhost:8001/', 'key-test')
    await client.analyze({ filePath: file, agentChannel: 1, utterances: analyze().utterances })
    await client.emotion({ path: file, agentChannel: 1, utterances: analyze().utterances })
    await client.warmup()
    assert.ok(routes[2].endsWith('/v1/health'))
  } finally { globalThis.fetch = original; rmSync(dir, { recursive: true, force: true }) }
})
it('retries generic 503 but not explicit model_not_ready', async () => {
  const original = globalThis.fetch
  let calls = 0
  globalThis.fetch = (async () => ++calls === 1 ? new Response('{}', { status: 503 }) : new Response('{}', { status: 200 })) as typeof fetch
  try {
    const client = new HttpInferenceClient('http://localhost:8001')
    await client.warmup()
    assert.equal(calls, 2)
    calls = 0
    globalThis.fetch = (async () => { calls++; return new Response(JSON.stringify({ detail: { code: 'model_not_ready', message: 'not ready' } }), { status: 503 }) }) as typeof fetch
    await assert.rejects(() => client.warmup(), /not ready/)
    assert.equal(calls, 1)
  } finally { globalThis.fetch = original }
})

it('does not replay an ambiguous worker failure and forwards the persisted job ID', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'isemo-one-post-'))
  const file = path.join(dir, 'fixture.wav')
  const original = globalThis.fetch
  const jobId = 'a'.repeat(32)
  let calls = 0
  try {
    writeFileSync(file, 'fixture')
    globalThis.fetch = (async (_url, init) => {
      calls++
      assert.equal(new Headers(init?.headers).get('X-Job-ID'), jobId)
      return new Response('{}', { status: 504 })
    }) as typeof fetch
    const client = new HttpInferenceClient('http://localhost:8001')
    await assert.rejects(client.analyze({filePath: file, agentChannel: 0, jobId}), /504/)
    assert.equal(calls, 1)
  } finally {
    globalThis.fetch = original
    rmSync(dir, {recursive:true,force:true})
  }
})
