import { expect, it } from 'vitest'
import { collectCues } from '../../shared/workflow'
import { advise, type Role } from '../../shared/assist'

const turn = (text: string, speaker: Role = 'customer') => ({
  id: 'a',
  start: 1,
  end: 3,
  speaker,
  text,
  emotion: null,
  confidence: null,
  decision: 'ABSTAIN' as const,
  conflict: false,
})

it.each([
  'Tôi không yêu cầu hoàn tiền.',
  'TÔI KHÔNG HỀ YÊU CẦU HOÀN TIỀN!',
  'Tôi không có ý định khiếu nại.',
  'Khỏi cần hoàn tiền nữa.',
  'Tôi chưa yêu cầu hoàn tiền.',
  'Tôi vẫn chưa yêu cầu hoàn tiền.',
  'Tôi không muốn gặp quản lý.',
  'Đừng chuyển máy cho quản lý.',
  'Tôi không bị trừ tiền hai lần.',
  'Tôi không khiếu nại.',
  'Không cần hủy đâu, đã được giải quyết rồi.',
  'Tôi đã được hoàn tiền rồi.',
  'Tôi chưa từng gọi nhiều lần.',
  'Đã hoàn tiền xong.',
  'Tôi không còn muốn khiếu nại.',
  'Tôi không đề nghị chuyển máy gặp cấp trên.',
])('ignores a denied or resolved customer mention: %s', (text) => {
  expect(collectCues([turn(text)], [])).toEqual([])
  expect(collectCues([turn(text, 'unknown')], [], true)).toEqual([])
  expect(advise(turn(text))).toBeNull()
})

it.each([
  'Tôi không yêu cầu hoàn tiền, nhưng đã bị trừ hai lần.',
  'Không muốn khiếu nại TUY NHIÊN bị trừ tiền 2 lần',
  'Tôi không khiếu nại, tôi muốn gặp quản lý.',
  'Tôi không yêu cầu hoàn tiền vẫn chưa giải quyết.',
  'Tôi không gọi nhiều lần, nhưng chị tôi đã gọi ba lần.',
  'Tôi đã được hoàn tiền rồi. Tôi muốn khiếu nại.',
  'Tôi không muốn gặp quản lý mà chỉ muốn hoàn tiền.',
  'Tôi không yêu cầu hoàn tiền nhưng vẫn chưa được hoàn tiền.',
  'Chưa được hoàn tiền.',
  'Không thấy tiền về!',
  'Mãi vẫn chưa giải quyết.',
  'Chưa thấy khoản tiền vào.',
  'Khách không nhận được tiền.',
  'Không được hoàn tiền.',
  'Bị trừ tiền hai lần.',
  'Tôi gọi ba lần.',
  'Chưa được xử lý',
  'Xin hoàn tiền.',
  'Tôi muốn được hoàn tiền.',
  'Tôi chưa được hoàn tiền từ lần trước.',
  'Tôi muốn khiếu nại.'.normalize('NFD'),
])('keeps distinct complaints and negative outcomes: %s', (text) => {
  expect(collectCues([turn(text)], [])).toMatchObject([{ id: 'a', source: 'text' }])
  expect(advise(turn(text))?.signal).toBe('words')
})

it('keeps other sources and speaker boundaries intact', () => {
  const t = turn('Tôi không muốn khiếu nại')
  expect(collectCues([t], [{ type: 'escalation', utteranceIds: [t.id] }])[0].source).toBe('emotion')
  expect(collectCues([{ ...t, flagged: true }], [])[0].source).toBe('flag')
  expect(advise(turn('Không thấy tiền về', 'agent'))).toBeNull()
  expect(advise(turn('Em sẽ hoàn tiền, trong 24 giờ.', 'agent'))?.action).toBe('promise')
  expect(advise(turn('Em không hứa sẽ hoàn tiền trong 24 giờ', 'agent'))).toBeNull()
  expect(advise(turn('không thấy tiền về', 'unknown'))?.why).toContain('chưa xác định')
})

it('distinguishes a refused deadline from a separate promise', () => {
  expect(advise(turn('Em không thể hứa sẽ hoàn tiền trong 2 ngày', 'agent'))).toBeNull()
  expect(advise(turn('Em không hứa sẽ hoàn tiền, nhưng em sẽ gọi lại trong 2 giờ', 'agent'))?.action).toBe(
    'promise',
  )
  expect(advise(turn('Em không hứa sẽ hoàn tiền trong 2 giờ. Em sẽ gọi lại.', 'agent'))).toBeNull()
})
