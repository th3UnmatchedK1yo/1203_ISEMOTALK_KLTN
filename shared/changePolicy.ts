// Only compare adjacent, accepted customer turns. Same time and confidence gates in Studio and Live.
type Turn = { start: number; end: number }
export function nearby(a: Turn, b: Turn) {
  return (
    [a, b].every(
      (t) => Number.isFinite(t.start) && Number.isFinite(t.end) && t.start >= 0 && t.end > t.start,
    ) &&
    b.start >= a.start &&
    b.start - a.end <= 30
  )
}
export function worsening(a: string | null, b: string | null, confidence: number | null) {
  const rank = (s: string | null) =>
    s === 'angry' ? 2 : s === 'sad' ? 1 : s === 'neutral' || s === 'happy' ? 0 : -1
  return rank(a) >= 0 && rank(b) > rank(a) && confidence != null && confidence >= 0.6 && confidence <= 1
}
