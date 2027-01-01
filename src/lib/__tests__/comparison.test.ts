import { expect, it } from 'vitest'
import { cuePlans, withinBudget } from '../../../shared/study'
import { demo } from '../studyExample'

it('spends the same budget on distinct audio and leaves flags out of both methods', () => {
  const { C, D } = cuePlans(
    [...demo.cues, { id: 'r', source: 'flag', reason: 'reviewer', start: 1, end: 2 }],
    45,
  )
  expect(C.map((c) => c.ids)).toEqual([['1'], ['4']])
  expect(D.map((c) => c.ids)).toEqual([['1'], ['3'], ['4']])
  expect(withinBudget(D, 0)).toEqual([])
  expect(withinBudget(C, 8)).toEqual([
    { start: 3, end: 9 },
    { start: 31, end: 33 },
  ])
  expect(withinBudget(D, 8)).toEqual([
    { start: 3, end: 9 },
    { start: 23, end: 25 },
  ])
  expect(withinBudget(D, 20)).toHaveLength(3)
})

it('merges overlapping windows and clips the final one to the audio duration', () => {
  const { D } = cuePlans(
    [
      { id: 'x', source: 'text', start: 0, end: 4, reason: 'x' },
      { id: 'y', source: 'emotion', start: 3, end: 6, reason: 'y' },
    ],
    6,
  )
  expect(D).toEqual([{ start: 0, end: 6, ids: ['x', 'y'] }])
})

import { trialExposure, protocol, type Trial } from '../../../shared/study'
import { collectCues } from '../../../shared/workflow'

it('counts an extra cue separately from extra time and never invents a role', () => {
  const turns: Trial['turns'] = [
    { id: '1', speaker: 'unknown', text: 'Em sẽ gọi lại trước 10 giờ.', start: 1, end: 8 },
    { id: '2', speaker: 'customer', text: 'Ừ', start: 3, end: 6 },
  ]
  const cues = collectCues(turns, [{ type: 'escalation', utteranceIds: ['2'] }], true)
  const trial: Trial = {
    protocol,
    snapshot: 'x',
    arm: 'D',
    audio: 'test',
    duration: 10,
    provenance: 'mock',
    turns,
    cues,
  }
  expect(trialExposure(trial)).toEqual({
    turns: 2,
    unknown: 1,
    customers: 1,
    unassigned_text: 1,
    text: 1,
    emotion: 1,
    D_accepted: 1,
    D_risk_review: 0,
    extra_seconds: 0,
  })
  expect(trialExposure({ ...trial, arm: 'B' })).toBeNull()
  expect(
    collectCues([{ ...turns[1], speaker: 'unknown' }], [{ type: 'escalation', utteranceIds: ['2'] }], true),
  ).toEqual([])
})
