import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { parseArgs } from 'node:util'
import { conditions, reportSchema, type Condition } from '../../../shared/evaluation'
import { protocol, type Arm } from '../../../shared/study'
import { collectCues } from '../../../shared/workflow'
import { detectMoments, type Utterance } from '../domain'
import { HttpInferenceClient, InferenceError, type InferenceClient } from '../inference/client'
import { pcmWav } from '../pcm'
import {
  check,
  decode,
  digest,
  perturb,
  readCorpus,
  readExclusions,
  sample,
  verifyHoldout,
  wavInput,
  type Entry,
} from './corpus'
import { observation, originalTurns, summarize, type Outcome } from './metrics'

function write(file: string, data: unknown) {
  const tmp = file + '.' + randomUUID()
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600, flag: 'wx' })
  fs.renameSync(tmp, file)
}
type Assessment = { o: Outcome; hash: string; turns?: Utterance[] }
export interface Experiment {
  root: string
  kind: 'onevoice' | 'gold'
  split: 'synthetic' | 'dev' | 'test'
  n: number
  seed: number
  stress: boolean
  out: string
  build: string
  kit: boolean
  excludeIds?: ReadonlySet<string>
}
export function inventory(opts: Experiment) {
  const { data, csvHash } = readCorpus(opts.root, opts.kind, opts.split)
  const excludeIds = opts.excludeIds ?? new Set<string>()
  const one = opts.kind === 'onevoice'
  check(one || !excludeIds.size, 'Use --exclude-ids only with OneVoice')
  // The original pilot used the pinned snapshot and seed 1203. Increasing n
  // or changing the evaluation seed must never silently reintroduce it.
  if (one && opts.n > 8) {
    check(excludeIds.size > 0, 'OneVoice beyond 8 calls requires --exclude-ids FILE')
    check(
      sample(data, 8, 1203).every((t) => excludeIds.has(t.id)),
      'Missing original pilot IDs in exclusions',
    )
  }
  const selected = sample(data, opts.n, opts.seed, excludeIds)
  const isolation = excludeIds.size ? verifyHoldout(data, selected, excludeIds) : undefined
  const external = selected.filter((item) => item.externalSha256)
  // Fail before touching the worker, including for a bad last sample.
  if (!isolation) for (const item of external) wavInput(item)
  console.log(
    JSON.stringify({
      available: data.length,
      isolation,
      selected: selected.length,
      verifiedExternal: external.length,
      groups: new Set(selected.map((t) => t.group)).size,
      withRoleGuide: selected.filter((t) => t.refs.some((x) => x.speaker === 'customer')).length,
      attention: one && !isolation ? selected.filter((t) => t.truth).length : undefined,
      requests: opts.n * (opts.stress ? conditions.length : 1),
    }),
  )
  return { selected, csvHash, isolation }
}
function createKit(dir: string, entries: Entry[], results: Assessment[]) {
  check(
    results.every((x) => x.turns?.length),
    'No kit with missing recordings. Check failures in report.',
  )
  const folder = path.join(dir, 'pilot')
  check(!fs.existsSync(folder), 'Pilot already exists. Do not overwrite it.')
  const ids = path.join(dir, 'pilot-ids.txt')
  fs.writeFileSync(ids, entries.map((t) => t.id).join('\n') + '\n', { mode: 0o600 })
  const staging = folder + '-' + randomUUID()
  const result = spawnSync('python3', [
    '-I',
    'scripts/study_schedule.py',
    ids,
    'R01',
    'R02',
    'R03',
    'R04',
    '--seed',
    '1203',
    '--kit',
    staging,
  ])
  check(result.status === 0, 'Cannot create schedule')
  fs.mkdirSync(path.join(staging, 'audio'), { mode: 0o700 })
  const packets = entries.map((item, i) => {
    const { turns, hash } = results[i]
    const bytes = pcmWav(decode(wavInput(item)))
    check(digest(bytes) === hash && turns, 'Pilot content changed')
    fs.writeFileSync(path.join(staging, 'audio', item.id + '.wav'), bytes, { flag: 'wx', mode: 0o600 })
    const cues = collectCues(turns, detectMoments(turns), true)
    const words = turns.map(({ id, text, start, end, speaker }) => ({ id, text, start, end, speaker }))
    const snapshot = digest(JSON.stringify([protocol, item.id, hash, cues, words]))
    return { words, cues, hash, snapshot, duration: (bytes.length - 44) / 32000 }
  })
  const assignments = path.join(staging, 'assignments')
  for (const f of fs.readdirSync(assignments)) {
    const target = path.join(assignments, f),
      plan = JSON.parse(fs.readFileSync(target, 'utf8'))
    plan.tasks = plan.tasks.map(({ callId, arm }: { callId: string; arm: Arm }) => {
      const { words, cues, ...rest } = packets[entries.findIndex((e) => e.id === callId)]
      return {
        callId,
        arm,
        local: {
          ...rest,
          turns: arm === 'A' ? [] : words,
          cues: arm === 'D' ? cues : arm === 'C' ? cues.filter((c) => c.source === 'text') : [],
        },
      }
    })
    check(JSON.stringify(plan).length < 3000000, 'Pilot too large, use fewer calls')
    write(target, plan)
  }
  fs.renameSync(staging, folder)
}
export async function run(opts: Experiment, client: InferenceClient) {
  const { out, build, kind, split, seed, n } = opts
  check(!opts.kit || (n <= 32 && kind === 'onevoice'), 'Use 1–32 synthetic calls for a private pilot')
  const { selected, csvHash, isolation } = inventory(opts)
  const health = await client.health()
  check(
    health.mode === 'real' &&
      health.components.asr.ready &&
      health.components.ser.ready &&
      health.components.ser.verified === true &&
      client.analyze,
    'Real verified worker required',
  )
  const worker = health.components.ser.adapter + ' / ' + health.components.asr.adapter
  const device = health.device
  const revision = kind === 'onevoice' ? path.basename(opts.root) : csvHash
  const profiles: Condition[] = opts.stress ? [...conditions] : ['clean']
  const fingerprint = digest(
    JSON.stringify([
      csvHash,
      selected.map((t) => [t.id, t.externalSha256 ?? digest(fs.readFileSync(t.file))]),
      kind,
      split,
      seed,
      revision,
    ]),
  )
  const config = {
    schema: 'isemotalk.evaluation.v1',
    kind,
    split,
    device,
    worker,
    revision,
    fingerprint,
    seed,
    n,
    build,
    groupCount: new Set(selected.map((t) => t.group)).size,
    isolation,
  }
  const runId = digest(
    JSON.stringify([
      config,
      health.components.asr.detail,
      health.components.ser.detail,
      health.components.diarization.detail,
      profiles,
      opts.kit,
    ]),
  )
  const marker = path.join(out, 'run.json')
  if (fs.existsSync(out)) {
    check(
      fs.existsSync(marker) && JSON.parse(fs.readFileSync(marker, 'utf8')).runId === runId,
      'Use a new output directory. Run or files changed.',
    )
  } else {
    fs.mkdirSync(out, { mode: 0o700 })
    write(marker, { ...config, runId, profiles, kit: opts.kit })
  }
  const idsFile = path.join(out, 'selected-ids.txt')
  const ids = selected.map((t) => t.id).join('\n') + '\n'
  if (fs.existsSync(idsFile)) {
    check(fs.readFileSync(idsFile, 'utf8') === ids, 'Selected IDs changed since the previous run')
  } else {
    fs.writeFileSync(idsFile, ids, { flag: 'wx', mode: 0o600 })
  }
  const buckets = new Map(profiles.map((p) => [p, [] as Assessment[]]))
  const pending = path.join(out, 'chunk-' + randomUUID() + '.wav')
  const seen = new Set<string>()
  let errors = 0
  try {
    for (const [i, item] of selected.entries()) {
      const input = wavInput(item)
      const pcm = decode(input),
        pcmHash = digest(pcm)
      check(!seen.has(pcmHash), 'Duplicate decoded recordings in sample')
      seen.add(pcmHash)
      for (let j = 0; j < profiles.length; j++) {
        const cond = profiles[(i + j) % profiles.length]
        const file = path.join(out, item.id + '-' + cond + '.json')
        let record: Assessment
        if (fs.existsSync(file)) {
          record = JSON.parse(fs.readFileSync(file, 'utf8'))
        } else {
          const wav = pcmWav(perturb(input, pcm, cond, parseInt(pcmHash.slice(0, 8), 16) ^ seed))
          fs.writeFileSync(pending, wav, { flag: 'wx', mode: 0o600 })
          let turns: Utterance[] = []
          const t0 = performance.now()
          try {
            const r = await client.analyze({
              jobId: randomUUID().replaceAll('-', ''),
              filePath: pending,
              fileName: 'sample.wav',
              agentChannel: 0,
              mimeType: 'audio/wav',
            })
            check(r.provenance === 'real', 'Mock responses cannot be scored')
            turns = originalTurns(r)
            errors = 0
          } catch (e) {
            // The isolated worker intentionally hides the audio error text. Never score
            // authentication failures, rate limits or contract errors as silence.
            if (!(e instanceof InferenceError && e.audioRejected)) throw e
            if (++errors >= 3)
              throw Error('Three successive rejected inputs. Stopped before the next job.', { cause: e })
          } finally {
            fs.unlinkSync(pending)
          }
          const o = observation(
            turns,
            item.group,
            item.truth,
            item.refs,
            item.label,
            Math.round(performance.now() - t0),
            (wav.length - 44) / 32000,
          )
          record = { o, hash: digest(wav), turns: opts.kit && cond === 'clean' ? turns : undefined }
          write(file, record)
        }
        buckets.get(cond)!.push(record)
      }
      console.log('Completed', i + 1, '/', n)
    }
    const rows = profiles.map((p) =>
      summarize(
        buckets.get(p)!.map((x) => x.o),
        p,
        kind,
      ),
    )
    const report = reportSchema.parse({ ...config, rows })
    write(path.join(out, 'evaluation.json'), report)
    console.log('[PASS] evaluation.json', JSON.stringify(rows[0]))
    if (opts.kit && !fs.existsSync(path.join(out, 'pilot'))) createKit(out, selected, buckets.get('clean')!)
    return report
  } finally {
    if (fs.existsSync(pending)) fs.unlinkSync(pending)
  }
}
export async function main() {
  process.umask(0o077)
  const { values: v } = parseArgs({
    options: {
      inspect: { type: 'boolean' },
      'exclude-ids': { type: 'string', multiple: true },
      root: { type: 'string' },
      split: { type: 'string' },
      n: { type: 'string', default: '8' },
      seed: { type: 'string', default: '1203' },
      stress: { type: 'boolean' },
      kit: { type: 'boolean' },
      out: { type: 'string' },
    },
  })
  const base = path.join(process.env.HOME!, '.cache/huggingface/hub/datasets--nhatminh--OneVoice/snapshots')
  const split = v.split ?? 'synthetic'
  check(split === 'dev' || split === 'test' || split === 'synthetic', 'Use dev, test or synthetic')
  const kind = split === 'synthetic' ? 'onevoice' : 'gold'
  const revision =
    kind === 'onevoice' ? fs.readdirSync(base).filter((x) => /^efda4f27a33e[a-f0-9]*$/.test(x)) : []
  check(
    kind === 'onevoice' ? revision.length === 1 && !v.root : !!v.root,
    'Need pinned OneVoice revision or --split dev/test --root DIR',
  )
  const root = kind === 'onevoice' ? path.join(base, revision[0]) : path.resolve(v.root!)
  check(v.inspect || v.out, 'Choose --inspect or --out DIR')
  check(
    Number.isSafeInteger(Number(v.seed)) && Number(v.seed) >= 0 && Number(v.seed) < 4294967296,
    'Invalid seed',
  )
  const opts: Experiment = {
    root,
    kind,
    split,
    n: Number(v.n),
    seed: Number(v.seed),
    out: path.resolve(v.out ?? '.'),
    stress: !!v.stress,
    kit: !!v.kit,
    excludeIds: readExclusions(v['exclude-ids'] ?? []),
    build: process.env.ISEMO_LAB_BUILD ?? 'local',
  }
  if (v.inspect) {
    inventory(opts)
    return
  }
  check(process.env.ISEMO_BATCH_PORT === '18802', 'Use an isolated batch worker on 18802')
  const key = process.env.ISEMO_BATCH_KEY?.trim()
  check(key, 'Missing worker credential')
  await run(opts, new HttpInferenceClient('http://127.0.0.1:18802', key))
}
