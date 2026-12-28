import { collectCues } from '../../shared/workflow'
const demoTurns = [
  { id: '1', start: 4, end: 8, speaker: 'customer', text: 'Tôi bị trừ tiền hai lần cho cùng một đơn hàng.' },
  { id: '2', start: 17, end: 21, speaker: 'agent', text: 'Bên em xin phép hẹn anh sang tuần ạ.' },
  { id: '3', start: 24, end: 27, speaker: 'customer', text: 'Ừ, vậy cũng được.' },
  { id: '4', start: 32, end: 36, speaker: 'agent', text: 'Em sẽ gọi lại cho anh trước 10 giờ sáng mai.' },
]
export const demo = {
  duration: 45,
  turns: demoTurns,
  cues: collectCues(demoTurns, [{ type: 'escalation', utteranceIds: ['1', '3'] }]),
}
