import { it, expect, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { stringify } from 'csv-stringify/sync'
import { pcmWav } from '../src/pcm'
import { FakeInference } from './helpers'
import { digest, perturb, readCorpus, sample, wavInput } from '../src/experiments/corpus'
import { atBudget, observation, originalTurns, references, summarize } from '../src/experiments/metrics'
import { run, type Experiment } from '../src/experiments/run'
import { reportSchema } from '../../shared/evaluation'
import { HttpInferenceClient, type InferenceClient } from '../src/inference/client'
import type { Emotion } from '../src/domain'
import { result, human } from './liveFixture'
function tone(n = 32000, k = 0.13) {
  const b = Buffer.alloc(n * 2)
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.floor(Math.sin(i * k) * 5000), i * 2)
  return b
}
it('aligns only non-ambiguous roles, never copies script words and never overrides abstention', () => {
  const ref = references(
    JSON.stringify([
      { speaker: 'customer', text: 'xin chào đây là ai' },
      { speaker: 'customer', text: human + ' rồi' },
    ]),
  )
  const ts = originalTurns(result())
  ts[0].text = 'Xin chào đây là ai'
  const obs = () => observation(ts, 'voice', true, ref, null, 500, 2)
  expect(obs().raw.D).toBe(false)
  expect(obs().assisted).toEqual({ C: false, D: true })
  expect(ts[1].speaker).toBe('unknown')
  expect(ts[1].text).toBe(human)
  ts[1].decision = 'ABSTAIN'
  expect(obs().assisted.D).toBe(true) // negative set now contributes a review cue
  expect(ts[1].decision).toBe('ABSTAIN')
  ts[1].conformalSet=['neutral','happy']
  expect(obs().assisted.D).toBe(false)
  ref.push({ ...ref[1], speaker: 'agent' })
  expect(obs().matched).toBe(1)
})
it('separates coverage and undefined risk, flags conflicting abstentions, counts silent files', () => {
  const ts = originalTurns(result('angry', true))
  const r = observation(ts, 'g', false, [], 'sad', 250, 2)
  const summary = summarize([r], 'clean', 'gold')
  expect(summary.ser?.risk).toBeNull()
  expect(summary.ser?.fused.uar).toBeNull()
  expect(summary.review).toBe(2)
  expect(summary.coverage).toBe(0)
  const empty = observation([], 'g', true, [], null, 10, 2)
  expect(summarize([empty], 'clean', 'onevoice').attention?.raw.D.fn).toBe(1)
  expect(summarize([empty], 'clean', 'onevoice').coverage).toBeNull()
})
it('computes UAR on labelled clips and resamples paired voice groups', () => {
  const labels: Emotion[] = ['sad', 'happy', 'neutral', 'angry', 'angry']
  const obs = labels.map((e, i) => observation([originalTurns(result(e))[1]], String(i), true, [], e, 100, 1))
  expect(summarize(obs, 'clean', 'gold').ser).toMatchObject({
    accepted: 5,
    risk: 0,
    fused: { uar: 1, macroF1: 1 },
  })
  obs.forEach((o) => {
    o.raw.D = true
  })
  expect(summarize(obs, 'clean', 'onevoice').attention?.raw).toMatchObject({
    won: 5,
    lost: 0,
    delta: 1,
    interval: [1, 1],
  })
})
it('generates seeded stress at the requested SNR, preserving clean reference', () => {
  const b = tone()
  const dirty = perturb('', b, 'noise10', 42)
  let signal = 0,
    error = 0
  for (let i = 0; i < b.length; i += 2) {
    signal += b.readInt16LE(i) ** 2
    error += (dirty.readInt16LE(i) - b.readInt16LE(i)) ** 2
  }
  expect(10 * Math.log10(signal / error)).toBeCloseTo(10, 1)
  expect(dirty.equals(perturb('', b, 'noise10', 42))).toBe(true)
  expect(b.equals(tone())).toBe(true)
})
it('blocks overlap between splits and validates paths', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clips-'))
  try {
    const csv = path.join(root, 'gold-clips.csv')
    fs.writeFileSync(path.join(root, 'a.wav'), pcmWav(tone()))
    fs.writeFileSync(path.join(root, 'b.wav'), pcmWav(tone(12000)))
    fs.writeFileSync(csv, 'path,group,label,split\na.wav,g,sad,dev\nb.wav,g,happy,test\n')
    expect(() => readCorpus(root, 'gold', 'dev')).toThrow(/overlaps/)
    fs.writeFileSync(csv, 'path,group,label,split\n../a.wav,g,sad,dev\n')
    expect(() => readCorpus(root, 'gold', 'dev')).toThrow(/Invalid/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
function sharedBlob(dir: string, wav: string, bytes: Buffer) {
  const shared = path.join(dir, 'store', 'ab', digest('store:' + wav))
  const blob = path.join(dir, 'cache', 'blobs', digest(bytes))
  fs.mkdirSync(path.dirname(shared), { recursive: true })
  fs.mkdirSync(path.dirname(blob), { recursive: true })
  fs.writeFileSync(shared, bytes)
  fs.symlinkSync(path.relative(path.dirname(blob), shared), blob)
  fs.symlinkSync(path.relative(path.dirname(wav), blob), wav)
  return { shared, blob }
}
it('checks the first OneVoice blob digest before contacting a worker and again before use', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'double-link-'))
  try {
    const root = path.join(dir, 'cache', 'snapshots', 'efda4f27a33e')
    const wav = path.join(root, 'audio', 'g', 'a.wav')
    fs.mkdirSync(path.dirname(wav), { recursive: true })
    const bytes = pcmWav(tone())
    const { shared, blob } = sharedBlob(dir, wav, bytes)
    fs.writeFileSync(
      path.join(root, 'metadata.csv'),
      'file_name,customer_voice_id,needs_attention\naudio/g/a.wav,g,1\n',
    )
    const load = () => readCorpus(root, 'onevoice', 'synthetic').data[0]
    const entry = load()
    expect(entry.externalSha256).toBe(digest(bytes))
    expect(wavInput(entry)).toEqual(bytes)
    fs.writeFileSync(shared, pcmWav(tone(30000)))
    expect(() => wavInput(entry)).toThrow(/SHA-256 mismatch/)
    const client = new FakeInference()
    const health = vi.spyOn(client, 'health')
    await expect(
      run(
        {
          root,
          kind: 'onevoice',
          split: 'synthetic',
          n: 1,
          seed: 1203,
          stress: false,
          kit: false,
          out: path.join(dir, 'out'),
          build: 'test',
        },
        client,
      ),
    ).rejects.toThrow(/SHA-256 mismatch/)
    expect(health).not.toHaveBeenCalled()
    expect(fs.existsSync(path.join(dir, 'out'))).toBe(false)
    fs.writeFileSync(shared, bytes)
    for (const target of [
      shared,
      path.join(dir, 'cache', 'blobs', 'bad'),
      path.join(dir, 'cache', 'other', path.basename(blob)),
    ]) {
      fs.unlinkSync(wav)
      if (target !== shared) {
        fs.mkdirSync(path.dirname(target), { recursive: true })
        fs.symlinkSync(shared, target)
      }
      fs.symlinkSync(target, wav)
      expect(load).toThrow(/outside the allowed dataset/)
    }
    fs.unlinkSync(wav)
    fs.symlinkSync(blob, wav)
    fs.writeFileSync(path.join(root, 'gold-clips.csv'), 'path,group,label,split\naudio/g/a.wav,g,sad,dev\n')
    expect(() => readCorpus(root, 'gold', 'dev')).toThrow(/outside the allowed dataset/)
    fs.unlinkSync(blob)
    fs.renameSync(shared, blob)
    expect(wavInput(load())).toBe(blob)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
it('runs every transform through the worker contract, resumes without extra calls and isolates the study inputs', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-'))
  try {
    const root = path.join(dir, 'cache', 'snapshots', 'efda4f27a33e')
    const audio = path.join(root, 'audio', 'agent_01')
    fs.mkdirSync(audio, { recursive: true })
    const metadata = [0, 1].map((i) => {
      const wav = i + '.wav'
      const bytes = pcmWav(tone(32000, 0.1 + i * 0.02))
      if (i === 0) fs.writeFileSync(path.join(audio, wav), bytes)
      else sharedBlob(dir, path.join(audio, wav), bytes)
      return {
        file_name: 'audio/agent_01/' + wav,
        customer_voice_id: 'g' + i,
        needs_attention: String(i),
        turns_json: '[]',
      }
    })
    fs.writeFileSync(path.join(root, 'metadata.csv'), stringify(metadata, { header: true }))
    const opts: Experiment = {
      root,
      kind: 'onevoice',
      split: 'synthetic',
      n: 2,
      seed: 1203,
      kit: true,
      stress: true,
      out: path.join(dir, 'output'),
      build: 'fixture',
    }
    const ds = readCorpus(root, 'onevoice', 'synthetic').data
    expect(sample(ds, 2, 2)).toEqual(sample(ds.reverse(), 2, 2))
    const client: InferenceClient = new FakeInference()
    const mock = await client.health()
    await expect(run(opts, client)).rejects.toThrow(/verified worker/)
    client.health = async () => ({
      ...mock,
      mode: 'real',
      components: { ...mock.components, ser: { ...mock.components.ser, verified: true } },
    })
    const transport = new HttpInferenceClient('http://localhost')
    client.analyze = transport.analyze.bind(transport)
    const small = { ...opts, kit: false, stress: false, out: path.join(dir, 'reject') }
    try {
      function deny(status: number, code: string) {
        vi.stubGlobal('fetch', async () => Response.json({ detail: { code, message: 'denied' } }, { status }))
      }
      deny(401, 'unauthorized')
      await expect(run(small, client)).rejects.toThrow('denied')
      deny(429, 'worker_busy')
      await expect(run(small, client)).rejects.toThrow('denied')
      deny(400, 'bad_audio')
      expect((await run(small, client)).rows[0].failed).toBe(2)
    } finally {
      vi.unstubAllGlobals()
    }
    const analyze = vi.fn(async () => result())
    client.analyze = analyze
    const report = await run(opts, client)
    expect(report.rows.length).toBe(7)
    expect(JSON.stringify(report)).not.toContain(human)
    expect(reportSchema.safeParse({ ...report, rows: [{ ...report.rows[0], accepted: 99 }] }).success).toBe(
      false,
    )
    await run(opts, client)
    expect(analyze).toHaveBeenCalledTimes(14)
    const assignments = path.join(opts.out, 'pilot', 'assignments')
    for (const f of fs.readdirSync(assignments)) {
      const plan = JSON.parse(fs.readFileSync(path.join(assignments, f), 'utf8'))
      for (const t of plan.tasks) if (t.arm === 'A') expect(t.local.turns).toEqual([])
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}, 30000)

it('compares the same QA capacity with exact tie averaging and excludes rejected moods from D', () => {
  const rows = Array.from({ length: 10 }, (_, i) =>
    observation([], String(i), i === 0 || i === 9, [], null, 50, 1),
  )
  rows[0].review = 1
  const b = atBudget(rows, 'raw')
  expect(b.slots).toBe(2)
  expect(b.uniform).toEqual({ expected: 0.4, recall: 0.2 })
  expect(b.C).toEqual(b.uniform)
  expect(b.D).toEqual(b.uniform)
  expect(b.withReview.expected).toBeCloseTo(1 + 1 / 9)
  expect(atBudget(rows.reverse(), 'raw')).toEqual(b)
  expect(
    atBudget(
      rows.filter((t) => !t.truth),
      'raw',
    ).C.recall,
  ).toBeNull()
})
