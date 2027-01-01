import { nearby } from './changePolicy'

// Listening prompts only. Never feed these into verdicts, business risk, or emotion ratios.
type Evidence = {
  decision?: string | null
  metadataStatus?: string | null
  jsdCrossModal?: number | null
  conflictAlert?: boolean | null
  conformalSet?: readonly string[] | null
  textEdited?: boolean
  review?: { decision?: string | null }
}
export function disputedPair(t: Evidence) {
  const set = t.conformalSet
  return !!(
    !t.textEdited &&
    !t.review?.decision &&
    t.decision === 'ABSTAIN' &&
    t.metadataStatus === 'complete' &&
    t.conflictAlert &&
    t.jsdCrossModal != null &&
    t.jsdCrossModal > 0.25 &&
    t.jsdCrossModal <= 1 &&
    set?.length === 2 &&
    set.includes('angry') &&
    (set.includes('neutral') || set.includes('sad'))
  )
}
export type ReviewTurn = Evidence & {
  start: number
  end: number
  speaker: string
  fused?: { emotion: string } | null
  emotion?: string | null
  // Live returns a boolean computed on the server, never the withheld labels.
  disputed?: boolean
}
function negative(t: ReviewTurn) {
  return (
    !t.review?.decision &&
    !t.textEdited &&
    t.decision === 'AUTO_ACCEPT' &&
    t.speaker === 'customer' &&
    ['sad', 'angry'].includes(t.fused?.emotion ?? t.emotion ?? '')
  )
}
export function listenReason(t: ReviewTurn, prev?: ReviewTurn) {
  if (t.speaker !== 'customer') return null
  if (t.decision === 'ABSTAIN' && (t.disputed === true || disputedPair(t)))
    return 'Giọng và lời bất đồng · kiểm tra lại mức độ hài lòng'
  // Two non-overlapping speech turns. Agent interruptions count for recency only, never duration.
  if (
    prev &&
    negative(t) &&
    negative(prev) &&
    nearby(prev, t) &&
    t.start >= prev.end &&
    t.end - t.start >= 1.5 &&
    prev.end - prev.start >= 1.5 &&
    t.end - t.start + prev.end - prev.start >= 6
  )
    return 'Hai lượt cần nghe lại · kiểm tra phản hồi của khách'
  return null
}
