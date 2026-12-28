import { clipPlan, type Cue } from './workflow'

export const protocol = 'isemotalk.trial.v2'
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
