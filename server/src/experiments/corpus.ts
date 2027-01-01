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
  externalSha256?: string
  truth: boolean
  label: Emotion | null
  group: string
  refs: Reference[]
  split: string
}

// The pinned HF snapshot may point to blobs/<LFS SHA-256>, which in turn
// points to a shared store. The store's own filenames are not LFS digests.
function resolveAudio(file: string, scope: string, one: boolean, row: number) {
  const actual = fs.realpathSync(file)
  check(fs.statSync(actual).isFile(), 'Expected a regular WAV at row ' + row)
  if (actual.startsWith(scope + path.sep)) return { file: actual }
  const error = 'Audio outside the allowed dataset at row ' + row
  check(one && fs.lstatSync(file).isSymbolicLink(), error)
  const link = path.resolve(path.dirname(file), fs.readlinkSync(file))
  const sha = path.basename(link)
  check(
    path.dirname(link) === path.join(scope, 'blobs') &&
      /^[0-9a-f]{64}$/.test(sha) &&
      fs.lstatSync(link).isSymbolicLink() &&
      fs.realpathSync(link) === actual,
    error,
  )
  return { file: actual, externalSha256: sha }
}

// Recheck at every use. Only the bytes that passed this check go to FFmpeg.
export function wavInput(item: Entry) {
  if (!item.externalSha256) return item.file
  const fd = fs.openSync(item.file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
  try {
    const stat = fs.fstatSync(fd)
    check(stat.isFile() && stat.size > 0 && stat.size <= 64 * 1024 * 1024, 'Invalid OneVoice blob size')
    const bytes = fs.readFileSync(fd)
    check(digest(bytes) === item.externalSha256, 'OneVoice blob SHA-256 mismatch for ' + item.id)
    return bytes
  } finally {
    fs.closeSync(fd)
  }
}

export function readCorpus(root: string, kind: 'onevoice' | 'gold', split: string) {
  const one = kind === 'onevoice'
  const scope = fs.realpathSync(one ? path.resolve(root, '../..') : root)
  root = fs.realpathSync(root)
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
    const name = (t.file_name || t.audio || t.path || '').replace(/^\.\//, '')
    check(
      (one ? /^audio\/[^/]+\/[^/]+\.wav$/i : /^[^/].*\.wav$/i).test(name) &&
        !name.split('/').includes('..') &&
        !name.includes('\\'),
      'Invalid WAV relative path at row ' + (i + 2),
    )
    const audio = resolveAudio(path.join(root, name), scope, one, i + 2)
    check(!keys.has(audio.file), 'Duplicate audio file in inventory')
    keys.add(audio.file)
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
      ...audio,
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

// Accept private pilot-ids.txt from existing kits and selected-ids.txt from
// subsequent dev runs. No media paths or labels belong in this manifest.
export function readExclusions(paths: string[]) {
  const ids = new Set<string>()
  for (const file of paths) {
    const stat = fs.statSync(file)
    check(stat.isFile() && stat.size <= 512_000, 'Invalid exclusion file')
    const rows = fs
      .readFileSync(file, 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((s) => s.trim())
    check(
      rows.every((id) => /^OV-[0-9a-f]{16}$/.test(id)),
      'Expected one OneVoice ID per line',
    )
    rows.forEach((id) => ids.add(id))
  }
  return ids
}

export function assertDisjoint(selected: Entry[], excluded: ReadonlySet<string>) {
  check(!selected.some((t) => excluded.has(t.id)), 'Selected IDs overlap excluded pilot/dev IDs')
}

export function sample(data: Entry[], n: number, seed: number, excludeIds: ReadonlySet<string> = new Set()) {
  const known = new Set(data.map((t) => t.id))
  check(known.size === data.length, 'Duplicate corpus ID')
  for (const id of excludeIds) check(known.has(id), 'Unknown excluded ID in this snapshot')
  const eligible = data.filter((t) => !excludeIds.has(t.id))
  check(Number.isInteger(n) && n >= 1 && n <= eligible.length, 'Requested size unavailable after exclusions')
  const selected = eligible.sort((a, b) => digest(seed + a.id).localeCompare(digest(seed + b.id))).slice(0, n)
  assertDisjoint(selected, excludeIds)
  return selected
}

// An ID is derived from a filename. Also reject renamed or rewrapped copies
// by hashing the same decoded mono PCM that will reach the worker.
export function verifyHoldout(data: Entry[], selected: Entry[], excludeIds: ReadonlySet<string>) {
  assertDisjoint(selected, excludeIds)
  const excluded = data.filter((t) => excludeIds.has(t.id))
  check(excluded.length === excludeIds.size, 'Excluded IDs do not match the inventory')
  const pcm = (item: Entry) => digest(decode(wavInput(item)))
  const excludedPcm = new Set(excluded.map(pcm))
  const selectedPcm = new Set<string>()
  for (const item of selected) {
    const hash = pcm(item)
    check(!excludedPcm.has(hash), 'Selected audio overlaps pilot/dev PCM')
    check(!selectedPcm.has(hash), 'Duplicate decoded recordings in sample')
    selectedPcm.add(hash)
  }
  return {
    excluded: excluded.length,
    idOverlap: 0 as const,
    pcmOverlap: 0 as const,
    excludedHash: digest(JSON.stringify([...excludeIds].sort())),
    selectionHash: digest(JSON.stringify(selected.map((t) => t.id))),
  }
}

function ffmpeg(input: string | Buffer, args: string[], format: 'wav' | 'mp3' = 'wav') {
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
      format,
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
export function decode(wav: string | Buffer) {
  const pcm = ffmpeg(wav, ['-ac', '1', '-ar', '16000', '-f', 's16le'])
  check(pcm.length <= 600 * 32000, 'Recording exceeds 10 min')
  return pcm
}
export function perturb(file: string | Buffer, pcm: Buffer, condition: Condition, seed: number) {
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
      'mp3',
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
