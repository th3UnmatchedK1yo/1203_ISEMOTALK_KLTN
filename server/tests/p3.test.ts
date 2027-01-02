import { it, expect } from 'vitest'
import { edits, summarizeCall, type Sample } from '../src/experiments/p3'
import type { Utterance } from '../src/domain'

const turn = {
  id: 'u',
  speaker: 'unknown',
  start: 0,
  end: 2,
  text: 'xin chào tổng đài',
  review: { decision: null },
  decision: 'ABSTAIN',
  conformalSet: ['happy', 'neutral'],
} as Utterance
const sample: Sample = {
  cohort: 'tts',
  turns: [turn],
  roles: ['unknown'],
  clustered: 1,
  truth: true,
  script: JSON.stringify([{ role: 'customer', text: turn.text }]),
}

it('isolates reference roles from predictions and counts abstentions separately', () => {
  const result = summarizeCall(sample)
  expect(result).toMatchObject({
    matched: 1,
    scriptWords: 4,
    wordEdits: 0,
    comparable: 0,
    assisted: { customer: { turns: 1, accepted: 0, nh: 1 } },
    candidate: { unknown: 1, callD: 'fn', customer: { turns: 0 } },
  })
  expect(JSON.stringify(result)).not.toContain(turn.text)
  expect(edits(['a', 'b', 'c'], ['a', 'd'])).toBe(2)
})
it('rejects reviewed turns and leaves real outcomes unscored', () => {
  expect(() => summarizeCall({ ...sample, turns: [{ ...turn, textEdited: true }] })).toThrow()
  expect(
    summarizeCall({
      cohort: 'datahive',
      roles: ['unknown'],
      turns: [{ ...turn, speaker: 'customer' }],
      clustered: 1,
    }),
  ).toMatchObject({ baseline: { unknown: 1, callC: null, callD: null } })
})
it('separates cluster orientation ceiling from actual role agreement', () => {
  const wrong = summarizeCall({ ...sample, clusters: [0], roles: ['agent'] })
  expect(wrong).toMatchObject({
    comparable: 1,
    bestPermutationMatches: 1,
    roleAgreements: 0,
    missedCustomerAsAgent: 1,
    falseCustomer: 0,
  })
  expect(summarizeCall({ ...sample, clusters: [-1] })).toMatchObject({
    clusterComparable: 0,
    bestPermutationMatches: 0,
  })
})

it('does not count conflicting neutral/happy as quiet in either stereo hypothesis', () => {
  const mixed: Sample = {
    cohort: 'datahive',
    clustered: 2,
    turns: [turn, { ...turn, id: 'v', start: 4, end: 6, jsdCrossModal: 0.3 }],
    roles: ['agent', 'customer'],
  }
  expect(summarizeCall(mixed)).toMatchObject({
    all: { nh: 2, quiet: 1, riskReview: 1 },
    baseline: { unknown: 2, D: 0 },
    candidate: { D_risk_review: 1, callD: null },
  })
  expect(summarizeCall({ ...mixed, roles: ['customer', 'agent'] })).toMatchObject({
    candidate: { D_risk_review: 0, callD: null },
  })
})
