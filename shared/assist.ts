import { policyCues, decisionPolicy } from './decisionPolicy'
import type { Cue } from './workflow'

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
  conformalSet?: string[] | null
  jsdCrossModal?: number | null
  action?: string
  reason?: string
  confidence: number | null
}
export const actions = {
  repeat: ['Vấn đề lặp lại', 'Kiểm tra yêu cầu trước và xác nhận khách còn vướng ở bước nào.'],
  promise: ['Có lời hẹn', 'Xác nhận thời hạn, người phụ trách và cách liên hệ lại.'],
  check: ['Cần làm rõ', 'Nhắc lại nhu cầu và thống nhất bước tiếp theo với khách.'],
  confirm: ['Xác nhận lại', 'Hỏi khách liệu phương án vừa trao đổi có phù hợp.'],
  review: ['Để QA nghe lại', 'Cần xác minh. Chưa kết luận cảm xúc.'],
} as const
export type Action = keyof typeof actions
export type Decision = {
  id: string
  at: number
  action: Action
  why: string
  signal: 'words' | 'change' | 'conflict' | 'risk'
}
export type Rating = 'useful' | 'wrong' | 'late'
export const ratings: Record<Rating, string> = { useful: 'Hữu ích', wrong: 'Không phù hợp', late: 'Quá muộn' }
function card(t: LiveTurn, cue: Cue): Decision {
  const base = { id: t.id, at: t.start, why: cue.reason }
  if (cue.source === 'text')
    return {
      ...base,
      action: t.speaker === 'agent' ? 'promise' : cue.reason.includes('nhiều lần') ? 'repeat' : 'check',
      signal: 'words',
    }
  if (cue.kind === 'D_risk_review')
    return { ...base, action: 'review', signal: decisionPolicy(t).conflict ? 'conflict' : 'risk' }
  return { ...base, action: 'confirm', signal: 'change' }
}
export function advise(t: LiveTurn, lastCustomer?: LiveTurn): Decision | null {
  const cue = policyCues(lastCustomer ? [lastCustomer, t] : [t]).find(
    (c) => c.id === t.id && c.start === t.start,
  )
  return cue ? card(t, cue) : null
}
export function suggest(turns: LiveTurn[]) {
  const byKey = new Map(turns.map((t) => [t.id + '@' + t.start, t]))
  return policyCues(turns).map((c) => card(byKey.get(c.id + '@' + c.start)!, c))
}
export function quantile(ms: number[], q: number) {
  if (!ms.length) return null
  return Math.round(ms.slice().sort((a, b) => a - b)[Math.max(0, Math.ceil(q * ms.length) - 1)])
}
