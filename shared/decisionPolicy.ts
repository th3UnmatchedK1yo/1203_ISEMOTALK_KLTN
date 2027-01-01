import { collectCues, type Cue } from './workflow'

export const POLICY = 'p2-v1'
export const windows = {
  change: 30,
  gap: 3,
  sustained: 20,
  cooldown: 20,
  confidence: 0.6,
  jsd: 0.25,
} as const
export type Evidence = {
  decision?: string | null
  conformalSet?: readonly string[] | null
  conflictAlert?: boolean | null
  conflict?: boolean
  jsdCrossModal?: number | null
  fused?: { emotion: string; confidence: number } | null
  emotion?: string | null
  confidence?: number | null
  review?: { decision?: string | null; emotion?: string | null }
  textEdited?: boolean
}
export function decisionPolicy(t: Evidence) {
  const set = new Set(t.conformalSet ?? [])
  const conflict = t.conflictAlert === true || t.conflict === true || (t.jsdCrossModal ?? 0) > windows.jsd
  const negative = set.has('sad') || set.has('angry')
  const low =
    t.decision === 'ABSTAIN' && !conflict && set.size === 2 && set.has('happy') && set.has('neutral')
  const accepted = t.decision === 'AUTO_ACCEPT'
  const modelLabel = accepted ? (t.fused?.emotion ?? t.emotion ?? null) : null
  const humanLabel = t.review?.decision
    ? (t.review.emotion ?? (t.review.decision === 'confirmed' ? modelLabel : null))
    : null
  const reason = accepted
    ? 'accepted'
    : t.decision !== 'ABSTAIN'
      ? 'unavailable'
      : conflict
        ? 'modal_conflict_risk'
        : negative
          ? 'negative_set_risk'
          : low
            ? 'low_priority'
            : 'insufficient_evidence'
  const action = accepted
    ? 'use_model'
    : low
      ? 'quiet'
      : (conflict && t.decision === 'ABSTAIN') || (negative && t.decision === 'ABSTAIN')
        ? 'risk_review'
        : 'unresolved'
  return { decision: t.decision ?? null, modelLabel, humanLabel, conflict, action, reason }
}
export type PolicyTurn = Evidence & { id: string; start: number; end: number; text: string; speaker: string }
export const validInterval = (u: { start: number; end: number }) =>
  Number.isFinite(u.start) && Number.isFinite(u.end) && u.start >= 0 && u.end > u.start
const severity = (e?: string | null) => (e === 'angry' ? 2 : e === 'sad' ? 1 : 0)
function prediction(t: PolicyTurn) {
  if (t.textEdited || t.decision === 'ABSTAIN' || !validInterval(t)) return null
  return t.fused ?? (t.emotion ? { emotion: t.emotion, confidence: t.confidence ?? 0 } : null)
}
export function escalation(a: PolicyTurn, b: PolicyTurn) {
  const x = prediction(a),
    y = prediction(b)
  return (
    a.speaker === 'customer' &&
    b.speaker === 'customer' &&
    !!x &&
    !!y &&
    b.start >= a.start &&
    b.start - a.end <= windows.change &&
    severity(y.emotion) > severity(x.emotion) &&
    y.confidence >= windows.confidence
  )
}
export function sustained<T extends PolicyTurn>(turns: T[]) {
  const runs: { turns: T[]; seconds: number; end: number; trigger: T; splitByGap: boolean }[] = []
  let run: T[] = [],
    end = 0,
    seconds = 0,
    trigger: T | undefined
  function flush(splitByGap = false) {
    if (trigger) runs.push({ turns: run, seconds, end, trigger, splitByGap })
    run = []
    end = seconds = 0
    trigger = undefined
  }
  for (const t of turns) {
    if (t.speaker !== 'customer') continue
    if (!severity(prediction(t)?.emotion)) {
      flush()
      continue
    }
    if (run.length && t.start - end > windows.gap) flush(true)
    run.push(t)
    seconds += Math.max(0, t.end - Math.max(t.start, end))
    end = Math.max(t.end, end)
    if (seconds >= windows.sustained) trigger ??= t
  }
  flush()
  return runs
}
// C is fixed before consulting SER. One cue per turn, one cooldown per SER category.
// A sustained cue is emitted on the crossing turn, never retroactively at the first turn.
export function policyCues(input: PolicyTurn[]): Cue[] {
  const turns = input.slice().sort((a, b) => a.start - b.start)
  const keywords = collectCues(turns, [], true)
  const byId = new Map(keywords.map((k) => [k.id, k]))
  const triggers = new Set(sustained(turns).map((r) => r.trigger))
  const last = new Map<string, number>()
  let prev: PolicyTurn | undefined
  const result: Cue[] = []
  for (const t of turns) {
    const change = prev && escalation(prev, t)
    if (t.speaker === 'customer') prev = t
    const text = byId.get(t.id)
    if (text) {
      result.push(text)
      continue
    }
    if (t.speaker !== 'customer' || !validInterval(t) || t.textEdited) continue
    const policy = decisionPolicy(t)
    const risk = policy.action === 'risk_review'
    if (!risk && !change && !triggers.has(t)) continue
    const kind = risk ? 'D_risk_review' : 'D_accepted'
    if (t.start - (last.get(kind) ?? -Infinity) < windows.cooldown) continue
    last.set(kind, t.start)
    const reason = risk
      ? policy.conflict
        ? 'Cần xác minh bất đồng giữa giọng và lời'
        : 'Cần nghe lại để xác minh rủi ro cảm xúc'
      : change
        ? 'Cảm xúc chuyển xấu'
        : 'Chuỗi cảm xúc tiêu cực'
    result.push({ id: t.id, start: t.start, end: t.end, source: 'emotion', kind, reason })
  }
  return result
}
