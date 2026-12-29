import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { parse } from 'csv-parse/sync'
import type { Condition } from '../../../shared/evaluation'
import { EMOTIONS, type Emotion } from '../domain'
import { references, random, type Reference } from './metrics'

export const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
export function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message)
}
export type Entry = {
  id: string
  file: string
  truth: boolean
  label: Emotion | null
  group: string
  refs: Reference[]
  split: string
}
export function readCorpus(root: string, kind: 'onevoice' | 'gold', split: string) {
  const csv = path.join(root, kind === 'onevoice' ? 'metadata.csv' : 'gold-clips.csv')
  check(fs.statSync(csv).size <= 256 * 1024 * 1024, 'CSV exceeds 256 MB')
  const bytes = fs.readFileSync(csv)
  const items: Record<string, string>[] = parse(bytes, {
    bom: true,
    columns: true,
    skip_empty_lines: true,
    trim: true,
  })
  check(items.length && items.length <= 10000, 'Empty or oversized inventory')
  const groups = new Map<string, string>(),
    keys = new Set<string>()
  const available = items.map((t, i): Entry => {
    const one = kind === 'onevoice'
    const name = (t.file_name || t.audio || t.path || '').replace(/^\.\//, '')
    check(
      (one ? /^audio\/[^/]+\/[^/]+\.wav$/i : /^[^/].*\.wav$/i).test(name) &&
        !name.split('/').includes('..') &&
        !name.includes('\\'),
      'Invalid WAV relative path at row ' + (i + 2),
    )
    const file = path.join(root, name)
    const actual = fs.realpathSync(file)
    const scope = one ? path.resolve(root, '../..') : path.resolve(root)
    check(
      actual.startsWith(scope + path.sep) && fs.statSync(file).isFile(),
      'Unresolved audio at row ' + (i + 2),
    )
    check(!keys.has(actual), 'Duplicate audio file in inventory')
    keys.add(actual)
    const group = (one ? t.customer_voice_id || t.customer_speaker_id : t.group)?.trim()
    check(group, 'Missing customer_voice_id or group at row ' + (i + 2))
    const partition = one ? 'synthetic' : t.split
    check(one || ['train', 'dev', 'test'].includes(partition), 'Invalid split column')
    check(!groups.has(group) || groups.get(group) === partition, 'Group overlaps partitions')
    groups.set(group, partition)
    const y = t.needs_attention?.toLowerCase()
    if (one)
      check(
        ['true', 'false', '0', '1', 'yes', 'no', '1.0', '0.0'].includes(y),
        'Invalid needs_attention at row ' + (i + 2),
      )
    else
      check(
        EMOTIONS.some((e) => e === t.label),
        'Invalid emotion in gold-clips.csv',
      )
    return {
      id: (one ? 'OV-' : 'SER-') + digest(name).slice(0, 16),
      file,
      group,
      truth: one && ['true', '1', 'yes', '1.0'].includes(y),
      label: one ? null : (t.label as Emotion),
      refs: one ? references(t.turns_json) : [],
      split: partition,
    }
  })
  const data = available.filter((t) => t.split === split)
  check(data.length, 'No rows in this split')
  return { data, csvHash: digest(bytes) }
}
export function sample(data: Entry[], n: number, seed: number) {
  check(Number.isInteger(n) && n >= 1 && n <= data.length, 'Requested size unavailable')
  // Order is independent of labels and predictions. Larger runs include the pilot.
  return data
    .slice()
    .sort((a, b) => digest(seed + a.id).localeCompare(digest(seed + b.id)))
    .slice(0, n)
}
function ffmpeg(input: string | Buffer, args: string[]) {
  const ret = spawnSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-nostdin',
      '-loglevel',
      'error',
      '-threads',
      '1',
      '-protocol_whitelist',
      'file,pipe',
      '-f',
      typeof input === 'string' ? 'wav' : 'mp3',
      '-i',
      typeof input === 'string' ? input : 'pipe:0',
      '-vn',
      '-t',
      '601',
      ...args,
      'pipe:1',
    ],
    { input: typeof input === 'string' ? undefined : input, maxBuffer: 24 * 1024 * 1024, timeout: 45000 },
  )
  check(ret.status === 0 && ret.stdout.length, 'Cannot decode audio or codec unavailable')
  return ret.stdout
}
export function decode(file: string) {
  const pcm = ffmpeg(file, ['-ac', '1', '-ar', '16000', '-f', 's16le'])
  check(pcm.length <= 600 * 32000, 'Recording exceeds 10 min')
  return pcm
}
export function perturb(file: string, pcm: Buffer, condition: Condition, seed: number) {
  if (condition === 'clean') return pcm
  if (condition === 'phone')
    return ffmpeg(file, [
      '-ac',
      '1',
      '-af',
      'highpass=f=300,lowpass=f=3400,aresample=8000,aresample=16000',
      '-ar',
      '16000',
      '-f',
      's16le',
    ])
  if (condition === 'mp3')
    return ffmpeg(
      ffmpeg(file, ['-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '32k', '-f', 'mp3']),
      ['-ac', '1', '-ar', '16000', '-f', 's16le'],
    )
  const rng = random(seed)
  let power = 0
  for (let j = 0; j < pcm.length; j += 2) power += pcm.readInt16LE(j) ** 2
  // Identical noise realization at all SNRs. Normalize both components together to prevent clipping.
  const n = pcm.length / 2,
    out = Buffer.alloc(pcm.length)
  if (condition === 'quiet') {
    for (let i = 0; i < n; i++) out.writeInt16LE(Math.round(pcm.readInt16LE(i * 2) * 10 ** (-12 / 20)), 2 * i)
    return out
  }
  check(power > 0, 'Silent reference for SNR')
  const noise = new Float32Array(n)
  let np = 0
  for (let i = 0; i < n; i++) {
    noise[i] = Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng())
    np += noise[i] ** 2
  }
  const factor = Math.sqrt(power / np) * 10 ** (-Number(condition.slice(5)) / 20)
  let peak = 32767
  for (let i = 0; i < n; i++) {
    noise[i] = pcm.readInt16LE(i * 2) + noise[i] * factor
    peak = Math.max(peak, Math.abs(noise[i]))
  }
  for (let i = 0; i < n; i++) out.writeInt16LE(Math.round((noise[i] * 32767) / peak), 2 * i)
  return out
}
