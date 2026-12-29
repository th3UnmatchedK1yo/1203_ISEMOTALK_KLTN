import { collectCues } from './workflow'

export type Role = 'customer' | 'agent' | 'unknown'
export type LiveTurn = {
  id: string
  start: number
  end: number
  text: string
  speaker: Role
  emotion: string | null
  decision: 'AUTO_ACCEPT' | 'ABSTAIN'
  conflict: boolean
  confidence: number | null
}
export const actions = {
  repeat: ['Vấn đề lặp lại', 'Kiểm tra yêu cầu trước và xác nhận khách còn vướng ở bước nào.'],
  promise: ['Có lời hẹn', 'Xác nhận thời hạn, người phụ trách và cách liên hệ lại.'],
  check: ['Cần làm rõ', 'Nhắc lại nhu cầu và thống nhất bước tiếp theo với khách.'],
  confirm: ['Xác nhận lại', 'Hỏi khách liệu phương án vừa trao đổi có phù hợp.'],
  review: ['Để QA nghe lại', 'Giọng và lời bất đồng. Chưa kết luận cảm xúc.'],
} as const
export type Action = keyof typeof actions
export type Decision = {
  id: string
  at: number
  action: Action
  why: string
  signal: 'words' | 'change' | 'conflict'
}
export type Rating = 'useful' | 'wrong' | 'late'
export const ratings: Record<Rating, string> = { useful: 'Hữu ích', wrong: 'Không phù hợp', late: 'Quá muộn' }
const severity = (e: string | null) => (e === 'angry' ? 2 : e === 'sad' ? 1 : 0)

// A causal policy. Abstentions can place a private review marker, never a claim about a customer.
export function advise(t: LiveTurn, lastCustomer?: LiveTurn): Decision | null {
  const cue = collectCues([t], [], true)[0]
  const base = { id: t.id, at: t.start }
  if (cue)
    return {
      ...base,
      action: t.speaker === 'agent' ? 'promise' : cue.reason.includes('nhiều lần') ? 'repeat' : 'check',
      why: cue.reason,
      signal: 'words',
    }
  if (t.decision === 'ABSTAIN' && t.conflict)
    return { ...base, action: 'review', why: 'Bất đồng giữa giọng và lời', signal: 'conflict' }
  if (
    t.speaker === 'customer' &&
    t.decision === 'AUTO_ACCEPT' &&
    lastCustomer?.decision === 'AUTO_ACCEPT' &&
    t.start >= lastCustomer.start &&
    t.start - lastCustomer.end <= 30 &&
    severity(t.emotion) > severity(lastCustomer.emotion) &&
    (t.confidence ?? 0) >= 0.6
  )
    return {
      ...base,
      action: 'confirm',
      why: 'Hai lượt liên tiếp cho thấy cảm xúc chuyển xấu',
      signal: 'change',
    }
  return null
}
export function suggest(turns: LiveTurn[]) {
  const last = new Map<Action, number>(),
    items: Decision[] = []
  let prev: LiveTurn | undefined
  for (const t of turns) {
    const d = advise(t, prev)
    if (t.speaker === 'customer') prev = t
    if (!d || d.at - (last.get(d.action) ?? -Infinity) < 20) continue
    last.set(d.action, d.at)
    items.push(d)
  }
  return items
}
export function quantile(ms: number[], q: number) {
  if (!ms.length) return null
  return Math.round(ms.slice().sort((a, b) => a - b)[Math.max(0, Math.ceil(q * ms.length) - 1)])
}
