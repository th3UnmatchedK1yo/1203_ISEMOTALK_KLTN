import { it, expect } from 'vitest'
import { decisionPolicy, policyCues } from '../../shared/decisionPolicy'
import { suggest, type LiveTurn } from '../../shared/assist'
import { measure } from '../src/experiments/p3'
import { originalTurns } from '../src/experiments/metrics'
import { result } from './liveFixture'
import { openDb } from '../src/db'
import { detectMoments, finalEmotion, type Utterance } from '../src/domain'

const customer = (start: number): Utterance => ({
  ...originalTurns(result('angry', true))[1],
  id: String(start),
  start,
  end: start + 2,
  speaker: 'customer',
  conflictAlert: false,
  text: 'Dạ',
  conformalSet: ['happy', 'neutral'],
})
function live(t: Utterance): LiveTurn {
  return {
    ...t,
    decision: t.decision!,
    emotion: t.decision === 'AUTO_ACCEPT' ? t.fused!.emotion : null,
    confidence: t.decision === 'AUTO_ACCEPT' ? t.fused!.confidence : null,
    conflict: !!t.conflictAlert,
  }
}
it('keeps quiet abstention out of both the pending queue and final labels', () => {
  const t = customer(0)
  expect(decisionPolicy(t)).toMatchObject({
    decision: 'ABSTAIN',
    action: 'quiet',
    modelLabel: null,
    humanLabel: null,
  })
  expect(finalEmotion(t)).toBeNull()
  expect(policyCues([t])).toEqual([])
  const db = openDb(':memory:')
  try {
    const q = db.prepare('select p2_quiet(?,?,?)').pluck()
    expect(q.get(JSON.stringify(t.conformalSet), 0, 0.25)).toBe(1)
    expect(q.get(JSON.stringify(t.conformalSet), 0, 0.251)).toBe(0)
    expect(q.get('[]', 0, 0)).toBe(0)
  } finally {
    db.close()
  }
  t.review = { decision: 'corrected', emotion: 'sad', note: '' }
  expect(decisionPolicy(t)).toMatchObject({ modelLabel: null, humanLabel: 'sad' })
  expect(finalEmotion(t)).toBe('sad')
})
it('keeps risk separate from verified labels and from C; counts new call false positives', () => {
  const t = customer(0)
  t.conformalSet = ['neutral', 'sad']
  expect(measure([t], false)).toMatchObject({
    C: 0,
    D: 1,
    D_accepted: 0,
    D_risk_review: 1,
    callC: 'tn',
    callD: 'fp',
    incrementalRisk: 'fp',
  })
  expect(measure([t], true)).toMatchObject({ callC: 'fn', callD: 'tp' })
  expect(measure([t])).toMatchObject({ callD: null })
  expect(finalEmotion(t)).toBeNull()
  for (const speaker of ['agent', 'unknown'] as const) expect(policyCues([{ ...t, speaker }])).toEqual([])
  t.text = 'Không thấy tiền về'
  expect(measure([t], true)).toMatchObject({ C: 1, D: 1, D_risk_review: 0, incrementalRisk: null })
})
it('shares conflict threshold and 20s review window, including exact endpoints', () => {
  const turns = [0, 19, 20].map((start) => ({ ...customer(start), jsdCrossModal: 0.251 }))
  expect(decisionPolicy(turns[0]).reason).toBe('modal_conflict_risk')
  expect(policyCues(turns).map((c) => c.id)).toEqual(['0', '20'])
  expect(suggest(turns.map(live)).map((c) => c.id)).toEqual(['0', '20'])
  expect(policyCues([{ ...turns[0], jsdCrossModal: 0.25 }])).toEqual([])
})
it('shares causal sustained and escalation events between post-call and live', () => {
  const accepted = (start: number, end: number, emotion: 'neutral' | 'angry'): Utterance => ({
    ...customer(start),
    end,
    decision: 'AUTO_ACCEPT',
    conformalSet: [emotion],
    fused: { ...customer(0).fused!, emotion, confidence: 0.7 },
  })
  const a = accepted(0, 10, 'angry'),
    b = accepted(13, 23, 'angry')
  for (const [turns, n] of [
    [[a, b], 1],
    [[a, accepted(13.01, 23.01, 'angry')], 0],
    [[a, accepted(9, 19, 'angry')], 0],
    [[accepted(0, 1, 'neutral'), accepted(31, 32, 'angry')], 1],
    [[accepted(0, 1, 'neutral'), accepted(31.01, 32, 'angry')], 0],
  ] as const) {
    expect(measure([...turns]).D_accepted).toBe(n)
    expect(suggest(turns.map(live))).toHaveLength(n)
    expect(
      detectMoments([...turns]).filter((m) => ['sustained_negative', 'escalation'].includes(m.type)),
    ).toHaveLength(n)
  }
  expect(policyCues([a, b])[0].id).toBe('13')
})
