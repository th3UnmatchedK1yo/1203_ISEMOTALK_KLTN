import { type Condition, type EvaluationRow } from '../../../shared/evaluation'
import { collectCues } from '../../../shared/workflow'
import { EMOTIONS, detectMoments, type Emotion, type Speaker, type Utterance } from '../domain'
import { validateAnalyzeResult, type AnalyzeResult } from '../inference/client'

export function originalTurns(r: AnalyzeResult): Utterance[] {
  const preds = validateAnalyzeResult(r)
  return r.utterances.map((u, idx) => ({
    ...u,
    ...preds.get(u.id)!,
    idx,
    agreement: null,
    review: { decision: null, emotion: null, note: '' },
    textEdited: false,
    speakerEdited: false,
    flagged: false,
  }))
}
export type Reference = { speaker: Speaker; words: string[] }
const words = (s: string) =>
  s
    .toLocaleLowerCase('vi')
    .normalize('NFC')
    .match(/[\p{L}\p{N}]+/gu) ?? []
export function references(text: string | undefined): Reference[] {
  if (!text) return []
  try {
    const list = JSON.parse(text)
    if (!Array.isArray(list) || list.length > 500) return []
    return list.map((t) => {
      const key = words(String(t.speaker ?? t.role ?? '')).join(' ')
      const speaker: Speaker = ['khách hàng', 'customer', 'client', 'caller', 'kh', 'khách'].includes(key)
        ? 'customer'
        : [
              'nhân viên',
              'agent',
              'employee',
              'staff',
              'nv',
              'tư vấn viên',
              'tổng đài viên',
              'nhân viên cskh',
              'cskh',
            ].includes(key)
          ? 'agent'
          : 'unknown'
      return { speaker, words: words(String(t.tts_text || t.text || '')).slice(0, 512) }
    })
  } catch {
    return []
  }
}
// Offline sensitivity check only. Use reference text to propose a role, never to replace the ASR words.
// Greedy, monotone, unique word overlap with a margin over all opposite-role turns.
export function assistedTurns(turns: Utterance[], refs: Reference[]) {
  let cursor = 0,
    matched = 0
  const mapped = turns.map((t) => {
    const tokens = words(t.text)
    if (tokens.length < 4) return t
    const scores = refs.map((ref, i) => {
      const seen = new Map<string, number>()
      for (const w of ref.words) seen.set(w, (seen.get(w) ?? 0) + 1)
      let hit = 0
      for (const w of tokens)
        if (seen.get(w)) {
          seen.set(w, seen.get(w)! - 1)
          hit++
        }
      return { i, role: ref.speaker, score: (2 * hit) / (ref.words.length + tokens.length) }
    })
    const best = scores.slice(cursor).sort((a, b) => b.score - a.score)[0]
    if (
      !best ||
      best.role === 'unknown' ||
      best.score < 0.72 ||
      scores.some((x) => x.role !== best.role && x.score > best.score - 0.15)
    )
      return t
    cursor = best.i + 1
    matched++
    return { ...t, speaker: best.role }
  })
  return { mapped, matched }
}
export function cues(turns: Utterance[]) {
  const hints = collectCues(turns, detectMoments(turns), true, true)
  return { C: hints.some((h) => h.source === 'text'), D: hints.length > 0 }
}
export type Clip = {
  gold: Emotion
  audio: Emotion | null
  text: Emotion | null
  fused: Emotion
  accepted: boolean
  confidence: number
}
export function classifyClip(ts: Utterance[], gold: Emotion): Clip {
  // Aggregate a single reference utterance over fragments from VAD. Keep missing branches missing.
  function vote(field: 'acoustic' | 'lexical' | 'fused') {
    if (!ts.length || ts.some((t) => !t[field]?.probs)) return null
    const scores = EMOTIONS.map((e) =>
      ts.reduce((sum, t) => sum + (t.end - t.start) * t[field]!.probs![e], 0),
    )
    const top = Math.max(...scores)
    return { label: EMOTIONS[scores.indexOf(top)], confidence: top / scores.reduce((a, b) => a + b, 0) }
  }
  const best = vote('fused')
  if (!best) throw Error('Missing fused prediction')
  return {
    gold,
    audio: vote('acoustic')?.label ?? null,
    text: vote('lexical')?.label ?? null,
    fused: best.label,
    confidence: best.confidence,
    accepted: ts.every((t) => t.decision === 'AUTO_ACCEPT' && t.fused?.emotion === best.label),
  }
}
export type Outcome = {
  group: string
  truth: boolean
  failed: boolean
  ms: number
  seconds: number
  turns: number
  accepted: number
  conflicts: number
  unknown: number
  customers: number
  customerUsable: number
  reasons: Record<string, number>
  matched: number
  raw: { C: boolean; D: boolean }
  assisted: { C: boolean; D: boolean }
  clip: Clip | null
  review: number
}
export function observation(
  ts: Utterance[],
  group: string,
  truth: boolean,
  refs: Reference[],
  label: Emotion | null,
  ms: number,
  seconds: number,
): Outcome {
  const kh = ts.filter((t) => t.speaker === 'customer')
  const ab = ts.filter((t) => t.decision === 'ABSTAIN')
  const reasons: Record<string, number> = {}
  for (const t of ab) {
    const k = /^[A-Z][A-Z_]{0,79}$/.test(t.abstainReason ?? '') ? t.abstainReason! : 'OTHER'
    reasons[k] = (reasons[k] ?? 0) + 1
  }
  const { mapped, matched } = assistedTurns(ts, refs)
  const conflicts = ts.filter((t) => t.conflictAlert).length
  return {
    group,
    truth,
    failed: !ts.length,
    ms,
    seconds,
    turns: ts.length,
    accepted: ts.filter((t) => t.decision === 'AUTO_ACCEPT').length,
    conflicts,
    unknown: ts.filter((t) => t.speaker === 'unknown').length,
    customers: kh.length,
    customerUsable: kh.filter((t) => t.decision === 'AUTO_ACCEPT').length,
    reasons,
    matched,
    raw: cues(ts),
    assisted: cues(mapped),
    clip: label && ts.length ? classifyClip(ts, label) : null,
    review: ab.filter((t) => t.conflictAlert).length,
  }
}
const frac = (a: number, b: number) => (b ? a / b : null)
function score(xs: Clip[], k: 'audio' | 'text' | 'fused') {
  const ys = xs.filter((t) => t[k] !== null)
  let uar = 0,
    f1 = 0,
    correct = 0,
    all = true
  for (const e of EMOTIONS) {
    const pos = ys.filter((t) => t.gold === e).length,
      pred = ys.filter((t) => t[k] === e).length
    const tp = ys.filter((t) => t.gold === e && t[k] === e).length
    if (!pos) all = false
    else {
      uar += tp / pos
      f1 += (2 * tp) / (pos + pred)
    }
    correct += tp
  }
  return {
    evaluated: ys.length,
    uar: all ? uar / 4 : null,
    macroF1: all ? f1 / 4 : null,
    accuracy: frac(correct, ys.length),
  }
}
function matrix(rows: Outcome[], key: 'raw' | 'assisted', arm: 'C' | 'D') {
  let tp = 0,
    fp = 0,
    tn = 0,
    fn = 0
  for (const t of rows)
    if (t[key][arm]) {
      if (t.truth) tp++
      else fp++
    } else if (t.truth) fn++
    else tn++
  return {
    tp,
    fp,
    tn,
    fn,
    precision: frac(tp, tp + fp),
    recall: frac(tp, tp + fn),
    f1: frac(2 * tp, 2 * tp + fp + fn),
  }
}
export function random(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
}
// At a fixed call budget, randomize inside equal-priority groups analytically.
// Gold labels never set the order. A tie across all calls equals uniform sampling.
export function atBudget(rows: Outcome[], key: 'raw' | 'assisted') {
  const slots = Math.ceil(rows.length / 5)
  const positives = rows.filter((t) => t.truth).length
  const rank = (priority: (t: Outcome) => number) => {
    const bins = new Map<number, { total: number; hits: number }>()
    for (const row of rows) {
      const k = priority(row)
      const bin = bins.get(k) ?? { total: 0, hits: 0 }
      bin.total++
      if (row.truth) bin.hits++
      bins.set(k, bin)
    }
    let remaining = slots,
      expected = 0
    for (const [, bin] of [...bins].sort(([a], [b]) => b - a)) {
      const take = Math.min(remaining, bin.total)
      expected += (take * bin.hits) / bin.total
      remaining -= take
    }
    return { expected, recall: frac(expected, positives) }
  }
  return {
    slots,
    positives,
    uniform: rank(() => 0),
    C: rank((t) => Number(t[key].C)),
    D: rank((t) => Number(t[key].D)),
    withReview: rank((t) => Number(t[key].D) * 2 + Number(t.review > 0)),
  }
}
function comparison(rows: Outcome[], key: 'raw' | 'assisted') {
  const C = matrix(rows, key, 'C'),
    D = matrix(rows, key, 'D')
  const won = D.tp - C.tp,
    lost = D.fp - C.fp
  // Resample whole customer voices. This interval is descriptive with only five voices.
  const groups = new Map<string, number[]>()
  for (const t of rows) {
    const pair = groups.get(t.group) ?? [0, 0]
    pair[0] += Number(t[key].D && !t[key].C) * (t.truth ? 1 : -1)
    pair[1]++
    groups.set(t.group, pair)
  }
  let interval: [number, number] | null = null
  if (groups.size >= 5) {
    const draw = random(1203),
      stats = [...groups.values()]
    const values = Array.from({ length: 2000 }, () => {
      let n = 0,
        h = 0
      for (let i = 0; i < stats.length; i++) {
        const [v, w] = stats[Math.floor(draw() * stats.length)]
        h += v
        n += w
      }
      return h / n
    }).sort((a, b) => a - b)
    interval = [values[49], values[1949]]
  }
  return {
    C,
    D,
    budget: atBudget(rows, key),
    won,
    lost,
    added: won + lost,
    delta: frac(won - lost, rows.length),
    interval,
  }
}
export function summarize(rows: Outcome[], condition: Condition, kind: 'gold' | 'onevoice'): EvaluationRow {
  const total = (
    k:
      | 'turns'
      | 'accepted'
      | 'customers'
      | 'customerUsable'
      | 'matched'
      | 'ms'
      | 'seconds'
      | 'unknown'
      | 'conflicts'
      | 'review',
  ) => rows.reduce((a, t) => a + t[k], 0)
  const turns = total('turns'),
    accepted = total('accepted'),
    reasons: Record<string, number> = {}
  for (const t of rows) for (const [k, n] of Object.entries(t.reasons)) reasons[k] = (reasons[k] ?? 0) + n
  const times = rows
    .filter((t) => !t.failed)
    .map((t) => t.ms)
    .sort((a, b) => a - b)
  const clips = rows.flatMap((t) => (t.clip ? [t.clip] : []))
  const auto = clips.filter((t) => t.accepted)
  const risk = (c: Clip[]) => frac(c.filter((t) => t.fused !== t.gold).length, c.length)
  const ok = rows.filter((t) => !t.failed)
  return {
    condition,
    n: rows.length,
    failed: rows.length - ok.length,
    turns,
    accepted,
    coverage: frac(accepted, turns),
    reasons,
    unknown: total('unknown'),
    customers: total('customers'),
    customerUsable: total('customerUsable'),
    missingCustomer: ok.filter((r) => !r.customers).length,
    conflicts: total('conflicts'),
    review: total('review'),
    p50: times[Math.ceil(times.length * 0.5) - 1] ?? null,
    p95: times[Math.ceil(times.length * 0.95) - 1] ?? null,
    rtf: frac(
      times.reduce((a, b) => a + b, 0),
      1000 * ok.reduce((a, b) => a + b.seconds, 0),
    ),
    attention:
      kind === 'onevoice'
        ? { raw: comparison(rows, 'raw'), assisted: comparison(rows, 'assisted'), matched: total('matched') }
        : null,
    ser:
      kind === 'gold'
        ? {
            audio: score(clips, 'audio'),
            text: score(clips, 'text'),
            fused: score(clips, 'fused'),
            accepted: auto.length,
            risk: risk(auto),
            curve: [0, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95].map((threshold) => {
              const c = clips.filter((t) => t.confidence >= threshold)
              return { threshold, coverage: frac(c.length, rows.length), risk: risk(c) }
            }),
          }
        : null,
  }
}
