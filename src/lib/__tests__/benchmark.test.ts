import { describe, expect, it } from 'vitest'
import { benchmarkSchema, compareCost } from '../benchmark'
import { reports } from '../../pages/StudyReport'
import { legacyProtocol as protocol } from '../../../shared/study'

const common = { first_ms: 1250, median_ms: 350, p95_ms: 500, asr_ms: 250, ser_ms: 50, peak_mib: 2048 }
const real = benchmarkSchema.parse({
  schema: 'isemotalk.benchmark.v1',
  mode: 'real',
  device: 'cuda',
  hardware: 'Test device',
  recordings: 2,
  repeats: 3,
  audio_seconds: 10,
  agent_channel: 1,
  diarization: 'none',
  input_sha256: 'a'.repeat(64),
  bundle_sha256: 'b'.repeat(64),
  same_outputs: true,
  profiles: {
    asr: { ...common, ser_ms: null, rtf: 0.05 },
    shared: { ...common, rtf: 0.075 },
    reencode: { ...common, rtf: 0.1 },
  },
})

describe('worker benchmark', () => {
  it('prices a source hour using the observed RTF difference and an optional machine rate', () => {
    const cost = compareCost(real, 20000)
    expect(cost?.seconds).toBeCloseTo(90)
    expect(cost?.extra).toBeCloseTo(500)
    expect(cost?.reduction).toBeCloseTo(25)
    for (const price of [null, -1, NaN]) expect(compareCost(real, price)?.extra).toBeNull()
    expect(compareCost({ ...real, same_outputs: false }, 0)?.reduction).toBeNull()
  })
  it('does not turn mock data into a real compute estimate or invent GPU memory use', () => {
    const profiles = Object.fromEntries(
      Object.entries(real.profiles).map(([k, v]) => [k, { ...v, peak_mib: null }]),
    )
    const mock = benchmarkSchema.parse({
      ...real,
      profiles,
      mode: 'mock',
      device: 'cpu',
      hardware: 'CPU',
      diarization: 'mock',
      bundle_sha256: null,
    })
    expect(compareCost(mock, 1000)).toBeNull()
    expect(benchmarkSchema.safeParse({ ...mock, mode: 'real' }).success).toBe(false)
    expect(benchmarkSchema.safeParse({ ...real, profiles }).success).toBe(false)
  })
  it('rejects inconsistent stage timing, coverage or hardware metadata', () => {
    for (const change of [{ ser_ms: 4 }, { p95_ms: 1 }, { rtf: 0 }, { peak_mib: 0 }]) {
      expect(
        benchmarkSchema.safeParse({
          ...real,
          profiles: { ...real.profiles, asr: { ...real.profiles.asr, ...change } },
        }).success,
      ).toBe(false)
    }
    expect(benchmarkSchema.safeParse({ ...real, recordings: 0 }).success).toBe(false)
  })
})

const stat = {
  matched_trials: 1,
  median_seconds: 50,
  median_first_correct_seconds: 7,
  any_hit_n: 1,
  evidence_n: 1,
  final_hit_rate: 1,
  marker_precision: 1,
  reference_violations: 0,
  missed_violations: null,
  recall_at_heard_seconds: { 30: 0.5 },
}
const old = {
  protocol,
  matched_calls: 1,
  unmatched_calls: 0,
  evidence_pairs: 1,
  gained_final_hits: 0,
  lost_final_hits: 0,
  median_paired_seconds_D_minus_C: 0,
  recall_delta_D_minus_C: { 30: 0 },
  arms: { A: stat, B: stat, C: stat, D: stat },
}
it('accepts previous v2 reports, but rejects mismatched denominators or delta', () => {
  expect(reports.safeParse({ mock: old }).success).toBe(true)
  for (const x of [
    { matched_calls: 0 },
    { evidence_pairs: 0 },
    { recall_delta_D_minus_C: { 30: 0.1 } },
    { gained_final_hits: 2 },
  ]) {
    expect(reports.safeParse({ real: { ...old, ...x } }).success).toBe(false)
  }
})
it('distinguishes a lost critical event from a net change of zero', () => {
  const arm = { ...stat, missed_critical_at_heard_seconds: { 30: 0 } }
  const data = {
    ...old,
    reference_events: 2,
    critical_events: 1,
    paired_events_at_heard_seconds: { 30: { gained: 1, lost: 1, both: 0, neither: 0 } },
    arms: { A: arm, B: arm, C: arm, D: { ...arm, missed_critical_at_heard_seconds: { 30: 1 } } },
  }
  expect(reports.safeParse({ real: data }).success).toBe(true)
  for (const x of [{ reference_events: 3 }, { critical_events: 0 }, { paired_events_at_heard_seconds: {} }]) {
    expect(reports.safeParse({ real: { ...data, ...x } }).success).toBe(false)
  }
})

it('retains a critical loss when D finds more events, and checks the paired denominators', () => {
  const c = {
    ...stat,
    reference_n: 1,
    agreement_by_field: { op: 1, emo: 0, outcome: 1 },
    recall_at_heard_seconds: { 30: 0.25 },
    missed_critical_at_heard_seconds: { 30: 1 },
  }
  const d = { ...c, recall_at_heard_seconds: { 30: 0.5 } }
  const counts = {
    more: 1,
    equal: 0,
    fewer: 0,
    critical_calls: 1,
    lost_critical_calls: 1,
    gained_critical_calls: 1,
    more_with_critical_loss: 1,
  }
  const data = {
    ...old,
    reference_events: 4,
    critical_events: 2,
    recall_delta_D_minus_C: { 30: 0.25 },
    paired_events_at_heard_seconds: { 30: { both: 0, gained: 2, lost: 1, neither: 1 } },
    paired_calls_at_heard_seconds: { 30: counts },
    arms: { A: c, B: c, C: c, D: d },
  }
  expect(reports.parse({ mock: data }).mock.paired_calls_at_heard_seconds?.['30']).toEqual(counts)
  for (const clash of [
    { more: 0 },
    { equal: 1 },
    { lost_critical_calls: 0 },
    { more_with_critical_loss: 2 },
    { critical_calls: 2 },
  ]) {
    expect(
      reports.safeParse({ real: { ...data, paired_calls_at_heard_seconds: { 30: { ...counts, ...clash } } } })
        .success,
    ).toBe(false)
  }
  expect(
    reports.safeParse({ mock: { ...data, arms: { ...data.arms, C: { ...c, reference_n: 0 } } } }).success,
  ).toBe(false)
  expect(reports.safeParse({ mock: { ...data, paired_calls_at_heard_seconds: {} } }).success).toBe(false)
})

it('gates recording intervals on independent inputs and consistent output checks', () => {
  const data = {
    ...real,
    recordings: 5,
    paired_95: { extra_seconds: [20, 150], saving_pct: [10, 30] },
    order: ['reencode', 'shared', 'asr'],
  }
  expect(benchmarkSchema.safeParse(data).success).toBe(true)
  for (const change of [
    { same_outputs: false },
    { recordings: 2 },
    { order: ['shared', 'shared', 'asr'] },
    { paired_95: { extra_seconds: [10, 0], saving_pct: [1, 3] } },
  ]) {
    expect(benchmarkSchema.safeParse({ ...data, ...change }).success).toBe(false)
  }
})
