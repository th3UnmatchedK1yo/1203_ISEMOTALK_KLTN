import { expect, it } from 'vitest'
import { advise } from '../../shared/assist'
import { collectCues } from '../../shared/workflow'
import { disputedPair } from '../../shared/reviewSignals'
import { originalTurns } from '../src/experiments/metrics'
import { result } from './liveFixture'
import { detectMoments } from '../src/domain'
const b = { ...originalTurns(result('angry', true))[1], speaker: 'customer' as const, jsdCrossModal: 0.31 }
it('abstains, with an optional listening cue only in D and Live, no business event', () => {
  expect(disputedPair(b)).toBe(true)
  expect(collectCues([b], [], true)).toEqual([])
  expect(collectCues([b], [], true, true)[0]).toMatchObject({ source: 'emotion', reviewOnly: true })
  expect(
    advise({
      ...b,
      disputed: disputedPair(b),
      decision: 'ABSTAIN',
      emotion: null,
      confidence: null,
      conflict: true,
    })?.action,
  ).toBe('verify')
  expect(
    detectMoments([b]).filter((t) => ['sustained_negative', 'escalation'].includes(t.type)),
  ).toHaveLength(0)
  expect(b.decision).toBe('ABSTAIN')
  for (const speaker of ['agent', 'unknown'])
    expect(collectCues([{ ...b, speaker }], [], true, true)).toEqual([])
  for (const partial of [
    { jsdCrossModal: 0.25 },
    { metadataStatus: 'incomplete' },
    { textEdited: true },
    { conformalSet: ['happy', 'neutral'] },
    { conformalSet: ['neutral', 'angry', 'sad'] },
    { conflictAlert: false },
  ])
    expect(disputedPair({ ...b, ...partial })).toBe(false)
  expect(disputedPair({ ...b, conformalSet: ['angry', 'sad'] })).toBe(true)
  const t = { ...b, text: 'Tôi muốn gặp quản lý' }
  expect(collectCues([t], [], true, true)).toEqual(collectCues([t], [], true))
})
it('two short negative customer turns can prompt listening, not duration during silence or an agent turn', () => {
  const a = { ...originalTurns(result())[1], speaker: 'customer' as const, start: 1, end: 4 }
  const staff = { ...a, speaker: 'agent' as const, id: 's', start: 4, end: 9 }
  const next = { ...a, id: 'n', start: 9, end: 12 }
  const cues = collectCues([a, staff, next], [], true, true)
  expect(cues).toHaveLength(1)
  expect(cues[0]).toMatchObject({ id: 'n', start: 9, end: 12, reviewOnly: true })
  for (const last of [
    { ...next, start: 60, end: 63 },
    { ...next, end: 10 },
    { ...next, start: 2 },
    { ...next, decision: 'ABSTAIN' },
  ])
    expect(collectCues([a, staff, last], [], true, true)).toEqual([])
})
