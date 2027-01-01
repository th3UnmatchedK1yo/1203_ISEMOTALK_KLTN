import { expect, it } from 'vitest'
import { isHeld, proposals, proposeRole, roleEvaluation } from '../src/experiments/roles'

it('limits suggestions to strong linguistic evidence without mutating speaker gold or worker replies', () => {
  const a = 'Em xin phép kiểm tra thông tin cho anh chị'
  const c = 'Tôi đã gọi ba lần rồi mà vẫn chưa được xử lý'
  expect(proposeRole(a)).toBe('agent')
  expect(proposeRole(c.normalize('NFD'))).toBe('customer')
  expect(proposeRole('Dạ')).toBe('unknown')
  const unknown = (text: string) => ({ speaker: 'unknown' as const, text })
  const ts = [unknown(a), unknown(a), unknown(c), unknown(c), unknown('ừ')]
  expect(proposals(ts, [0, 0, 1, 1, 1])[4].speaker).toBe('customer')
  expect(proposals(ts, [1, 0, 0, 1, 1])[4].speaker).toBe('unknown')
  expect(proposals([{ speaker: 'customer', text: a }])[0].speaker).toBe('customer')
  expect(ts.every((t) => t.speaker === 'unknown')).toBe(true)
  expect(isHeld('UPPAY.TRANSFER.07')).toBe(false)
  expect(
    roleEvaluation.trainCalls +
      roleEvaluation.devCalls +
      roleEvaluation.heldCalls +
      roleEvaluation.excludedCalls,
  ).toBe(1200)
})

import { readFileSync, existsSync } from 'node:fs'
import { digest } from '../src/experiments/corpus'
import { samples, preview } from '../../shared/tone'
it('exposes only decisions bound to the two fixed examples', () => {
  // Production build regenerates the pinned voices. CI can run offline before the optional preview build.
  for (const k of ['a', 'b'] as const) {
    const file = 'public/tone-' + k + '.wav'
    if (existsSync(file)) expect(digest(readFileSync(file))).toBe(samples[k])
  }
  const a = { hash: samples.a, label: 'abstain', text: 'private' }
  const b = { hash: samples.b, label: 'neutral' }
  expect(a.hash).toBe(samples.a)
  expect(preview({ a, b })).toEqual({ a: 'abstain', b: 'neutral' })
  expect(preview({ a: b, b: a })).toBeNull()
  expect(preview({ a, b: { ...b, label: 'untrusted' } })).toBeNull()
})
