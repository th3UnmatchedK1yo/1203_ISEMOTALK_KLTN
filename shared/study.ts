import { clipPlan, type Cue } from './workflow'

export const legacyProtocol = 'isemotalk.trial.v2'
export const protocol = 'isemotalk.trial.v3'
export const arms = {
  A: 'Chỉ nghe',
  B: 'Nghe và đọc lời thoại',
  C: 'Lời thoại và từ khóa',
  D: 'Lời thoại, từ khóa và cảm xúc',
} as const
export type Arm = keyof typeof arms
export type StudyMarker = { at: number; elapsed: number; heard: number }
export type Trial = {
  arm: Arm
  protocol: typeof protocol
  snapshot: string
  audio: string
  duration: number
  provenance: string | null
  cues: Cue[]
  turns: { id: string; speaker: 'customer' | 'agent' | 'unknown'; text: string; start: number; end: number }[]
}
export const hundredth = (x: number) => Math.round(x * 100) / 100
export function cuePlans(cues: Cue[], duration: number) {
  // Both lists use the same padding and ordering. A/B have no automatic plan.
  const text = cues.filter((c) => c.source === 'text')
  const combined = cues.filter((c) => c.source !== 'flag')
  return { C: clipPlan(text, duration), D: clipPlan(combined, duration) }
}
type Clip = ReturnType<typeof clipPlan>[number]
// A time budget buys a prefix of the union of the suggested clips, in timestamp order.
export function withinBudget(clips: Clip[], budget: number) {
  const spans: { start: number; end: number }[] = []
  let left = Math.max(0, budget)
  for (const { start, end } of clips) {
    if (left <= 0) break
    const used = Math.min(end - start, left)
    if (used > 0) spans.push({ start, end: start + used })
    left -= used
  }
  return spans
}

// Export only counts for cues actually offered under the assigned condition.
export function trialExposure(trial: Trial) {
  if (trial.arm === 'A' || trial.arm === 'B') return null
  const unknown = new Set(trial.turns.filter((t) => t.speaker === 'unknown').map((t) => t.id))
  const text = trial.cues.filter((c) => c.source === 'text')
  const plans = cuePlans(trial.cues, trial.duration)
  const length = (xs: Clip[]) => xs.reduce((total, x) => total + x.end - x.start, 0)
  return {
    turns: trial.turns.length,
    unknown: unknown.size,
    customers: trial.turns.filter((t) => t.speaker === 'customer').length,
    text: text.length,
    unassigned_text: text.filter((c) => unknown.has(c.id)).length,
    D_accepted: trial.cues.filter(c=>c.source==='emotion'&&c.kind!=='D_risk_review').length,
    D_risk_review: trial.cues.filter(c=>c.kind==='D_risk_review').length,
    emotion: trial.cues.filter((c) => c.source === 'emotion').length,
    extra_seconds: hundredth(Math.max(0, length(plans.D) - length(plans.C))),
  }
}
