import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  assertDisjoint,
  digest,
  readCorpus,
  readExclusions,
  sample,
  type Entry,
} from '../src/experiments/corpus'
import { inventory, run, type Experiment } from '../src/experiments/run'
import { pcmWav } from '../src/pcm'
import { FakeInference } from './helpers'
import { result } from './liveFixture'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

function setup(count: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'holdout-'))
  dirs.push(dir)
  const root = path.join(dir, 'snapshots', 'revision')
  fs.mkdirSync(path.join(root, 'audio', 'g'), { recursive: true })
  const rows = ['file_name,customer_voice_id,needs_attention']
  for (let i = 0; i < count; i++) {
    const name = 'audio/g/' + i + '.wav'
    fs.writeFileSync(path.join(root, name), pcmWav(Buffer.alloc(32000, i + 1)))
    rows.push(name + ',voice,1')
  }
  fs.writeFileSync(path.join(root, 'metadata.csv'), rows.join('\n'))
  const data = readCorpus(root, 'onevoice', 'synthetic').data
  const opts: Experiment = {
    root,
    out: path.join(dir, 'results'),
    build: 'test',
    seed: 1203,
    n: 1,
    kit: false,
    stress: false,
    kind: 'onevoice',
    split: 'synthetic',
  }
  return { data, dir, opts }
}

it('excludes every pilot and dev ID before deterministic selection at any evaluation seed', () => {
  const rows = Array.from(
    { length: 1200 },
    (_, i) => ({ id: 'OV-' + digest(String(i)).slice(0, 16) }) as Entry,
  )
  const pilot = sample(rows, 8, 1203)
  const ids = new Set(pilot.map((t) => t.id))
  const dev = sample(rows, 6, 123, ids)
  dev.forEach((t) => ids.add(t.id))
  for (const seed of [1203, 2027]) {
    const held = sample(rows, 200, seed, ids)
    expect(held).toHaveLength(200)
    expect(held.filter((t) => ids.has(t.id))).toEqual([])
    expect(held).toEqual(sample([...rows].reverse(), 200, seed, ids))
  }
  expect(() => assertDisjoint(pilot, ids)).toThrow(/overlap/)
  expect(() => sample(rows, 1187, 1203, ids)).toThrow(/unavailable/)
  expect(() => sample(rows, 2, 1203, new Set(['OV-ffffffffffffffff']))).toThrow(/Unknown/)
})

it('requires the known pilot for expansion, rejects malformed lists and combines private manifests', () => {
  const { data, dir, opts } = setup(18)
  const p = path.join(dir, 'pilot-ids.txt'),
    d = path.join(dir, 'selected-ids.txt')
  const pilot = sample(data, 8, 1203).map((t) => t.id)
  const more = sample(data, 1, 1203, new Set(pilot))[0].id
  for (const txt of ['', 'x.wav', 'OV-aaaa', pilot[0] + '\n<bad>']) {
    fs.writeFileSync(p, txt)
    expect(() => readExclusions([p])).toThrow()
  }
  fs.writeFileSync(p, '\uFEFF' + pilot.join('\r\n') + '\r\n')
  fs.writeFileSync(d, [more, pilot[0]].join('\n'))
  const opts9 = { ...opts, n: 9, seed: 55 }
  expect(() => inventory(opts9)).toThrow(/exclude-ids/)
  expect(() => inventory({ ...opts9, excludeIds: readExclusions([d]) })).toThrow(/original pilot/)
  const excludeIds = readExclusions([d, p])
  const checked = inventory({ ...opts9, excludeIds })
  expect(checked.isolation).toMatchObject({ idOverlap: 0, pcmOverlap: 0, excluded: 9 })
  expect(checked.selected.every((t) => !excludeIds.has(t.id))).toBe(true)
  expect(checked.selected).toHaveLength(9)
}, 30000)

it('blocks renamed pilot audio before worker access', async () => {
  const { data, opts } = setup(2)
  fs.copyFileSync(data[0].file, data[1].file)
  const client = new FakeInference()
  const health = vi.spyOn(client, 'health')
  await expect(run({ ...opts, excludeIds: new Set([data[0].id]) }, client)).rejects.toThrow(/overlaps pilot/)
  expect(health).not.toHaveBeenCalled()
  expect(fs.existsSync(opts.out)).toBe(false)
})

it('binds resume and the public digest to exclusions without including ID lists in the report', async () => {
  const { data, opts } = setup(3)
  const [held, a, b] = sample(data, 3, 1203)
  const client = new FakeInference()
  const health = await client.health()
  client.health = async () => ({
    ...health,
    mode: 'real',
    components: { ...health.components, ser: { ...health.components.ser, verified: true } },
  })
  const analyze = vi.fn(async () => result())
  const worker = Object.assign(client, { analyze })
  const runA = { ...opts, excludeIds: new Set([a.id]) }
  const report = await run(runA, worker)
  expect(report.isolation).toMatchObject({ excluded: 1, idOverlap: 0, pcmOverlap: 0 })
  expect(JSON.stringify(report)).not.toContain('OV-')
  expect(fs.readFileSync(path.join(opts.out, 'selected-ids.txt'), 'utf8').trim()).toBe(held.id)
  await run(runA, worker)
  await expect(run({ ...opts, excludeIds: new Set([b.id]) }, worker)).rejects.toThrow(/new output directory/)
  expect(analyze).toHaveBeenCalledOnce()
})
