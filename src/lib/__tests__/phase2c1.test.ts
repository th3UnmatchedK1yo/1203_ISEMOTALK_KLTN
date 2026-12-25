import { describe, it } from 'vitest'
import assert from 'node:assert/strict'
import {
  clampTime,
  computeTimelineDuration,
  createStudioSeekController,
  getTimelineRange,
  layoutMomentPins,
  timeToPercent,
  filterStudioUtterances,
  findActiveUtterances,
  formatChannelLayoutLabel,
  isSyntheticDemoCall,
  layoutSpeakerTracks,
  normalizePeaks,
} from '@/lib/studioTimeline'
import type { MomentDto, UtteranceDto } from '@/types/api'

function makeUtt(overrides: Partial<UtteranceDto> = {}): UtteranceDto {
  return {
    id: 'u0001',
    idx: 0,
    speaker: 'customer',
    originalSpeaker: 'customer',
    text: 'Nội dung mẫu',
    originalText: 'Nội dung mẫu',
    start: 0,
    end: 5,
    acoustic: { emotion: 'angry', confidence: 0.8, probs: { neutral: 0.1, happy: 0.05, sad: 0.05, angry: 0.8 } },
    lexical: { emotion: 'angry', confidence: 0.78, probs: { neutral: 0.1, happy: 0.06, sad: 0.06, angry: 0.78 } },
    fused: { emotion: 'angry', confidence: 0.82, probs: { neutral: 0.08, happy: 0.05, sad: 0.05, angry: 0.82 } },
    agreement: 'high',
    gateBeta: 0.14,
    jsdCrossModal: 0.01,
    jsdBasis: 'base2_exposed_modalities',
    asrConf: 0.9,
    reliabilityScore: 0.78,
    conformalSet: ['angry'],
    decision: 'AUTO_ACCEPT',
    abstainReason: null,
    conflictAlert: false,
    metadataStatus: 'complete',
    review: { decision: null, emotion: null, note: '' },
    flagged: false,
    textEdited: false,
    speakerEdited: false,
    ...overrides,
  }
}

describe('Package 2C-1 studio timeline & real peaks helpers', () => {
  it('never fabricates waveform peaks when API peaks are null or empty, and downsamples via max-pooling', () => {
    assert.equal(normalizePeaks(null), null)
    assert.equal(normalizePeaks(undefined), null)
    assert.equal(normalizePeaks([]), null)

    const short = normalizePeaks([0.2, 1.5, -0.4, Number.NaN], 50)
    assert.equal(short, null) // malformed API evidence is unavailable, not silence

    const raw = Array.from({ length: 400 }, (_, i) => (i === 100 ? 0.95 : 0.1))
    const pooled = normalizePeaks(raw, 40)!
    assert.equal(pooled.length, 40)
    assert.ok(pooled.includes(0.95), 'max-pooling must preserve transient peak')
  })

  it('computes safe timeline duration and clamps seek positions', () => {
    assert.equal(computeTimelineDuration(60, [makeUtt({ end: 40 })]), 60)
    assert.equal(computeTimelineDuration(0, [makeUtt({ end: 18.5 })]), 18.5)
    assert.equal(clampTime(-3, 60), 0)
    assert.equal(clampTime(99, 60), 60)
    assert.equal(clampTime(12.5, 60), 12.5)
  })

  it('lays out dual customer/agent tracks, adds unknown track only when present, and separates overlapping turns into sub-lanes', () => {
    const u1 = makeUtt({ id: 'u1', idx: 0, speaker: 'customer', start: 0, end: 10 })
    const u2 = makeUtt({ id: 'u2', idx: 1, speaker: 'customer', start: 6, end: 14 })
    const u3 = makeUtt({ id: 'u3', idx: 2, speaker: 'agent', start: 2, end: 8 })
    const tracksNoUnknown = layoutSpeakerTracks([u1, u2, u3], 20)
    assert.deepEqual(tracksNoUnknown.map((t) => t.speaker), ['customer', 'agent'])
    assert.equal(tracksNoUnknown[0].laneCount, 2)
    assert.equal(tracksNoUnknown[0].segments[0].lane, 0)
    assert.equal(tracksNoUnknown[0].segments[1].lane, 1)

    const uUnknown = makeUtt({ id: 'u4', idx: 3, speaker: 'unknown', start: 14, end: 18 })
    const tracksWithUnknown = layoutSpeakerTracks([u1, u3, uUnknown], 20)
    assert.deepEqual(tracksWithUnknown.map((t) => t.speaker), ['customer', 'agent', 'unknown'])
  })

  it('never renders unresolved ABSTAIN or unreviewed edited transcripts as concluded emotions on the timeline', () => {
    const abstain = makeUtt({ id: 'u1', decision: 'ABSTAIN', conformalSet: ['angry', 'happy'], conflictAlert: true, jsdCrossModal: 0.42 })
    const resolvedAbstain = makeUtt({
      id: 'u2',
      decision: 'ABSTAIN',
      conformalSet: [],
      review: { decision: 'corrected', emotion: 'sad', note: 'QA resolved' },
    })
    const edited = makeUtt({ id: 'u3', textEdited: true, review: { decision: null, emotion: null, note: '' } })

    const [cust] = layoutSpeakerTracks([abstain, resolvedAbstain, edited], 30)
    const byId = Object.fromEntries(cust.segments.map((s) => [s.utterance.id, s]))

    assert.equal(byId.u1.pending, true)
    assert.equal(byId.u1.displayEmotion, null)
    assert.equal(byId.u1.conflictKind, 'jsd')

    assert.equal(byId.u2.pending, false)
    assert.equal(byId.u2.displayEmotion, 'sad')
    assert.equal(byId.u2.hasHumanVerdict, true)

    assert.equal(byId.u3.pending, true)
    assert.equal(byId.u3.displayEmotion, null)
  })

  it('finds all overlapping active utterances and respects preferred selection while active', () => {
    const u1 = makeUtt({ id: 'u1', idx: 0, start: 0, end: 10 })
    const u2 = makeUtt({ id: 'u2', idx: 1, start: 5, end: 12 })
    assert.deepEqual(findActiveUtterances([u1, u2], 7), { activeIds: ['u1', 'u2'], primaryId: 'u2' })
    assert.deepEqual(findActiveUtterances([u1, u2], 7, 'u1'), { activeIds: ['u1', 'u2'], primaryId: 'u1' })
    assert.deepEqual(findActiveUtterances([u1, u2], 15), { activeIds: [], primaryId: null })
  })

  it('filters studio utterances cleanly and formats channel metadata without fabrication', () => {
    const ok = makeUtt({ id: 'u1', speaker: 'agent' })
    const pend = makeUtt({ id: 'u2', speaker: 'customer', decision: 'ABSTAIN', conformalSet: ['sad', 'neutral'] })
    const conf = makeUtt({ id: 'u3', speaker: 'customer', conflictAlert: true, jsdCrossModal: 0.35, flagged: true })

    assert.deepEqual(filterStudioUtterances([ok, pend, conf], 'customer').map((u) => u.id), ['u2', 'u3'])
    assert.deepEqual(filterStudioUtterances([ok, pend, conf], 'pending').map((u) => u.id), ['u2'])
    assert.deepEqual(filterStudioUtterances([ok, pend, conf], 'conflict').map((u) => u.id), ['u3'])
    assert.deepEqual(filterStudioUtterances([ok, pend, conf], 'flagged').map((u) => u.id), ['u3'])

    assert.equal(formatChannelLayoutLabel(2, 'channel'), 'Stereo (2 kênh) · tách kênh stereo')
    assert.equal(formatChannelLayoutLabel(1, 'unassigned'), 'Mono (1 kênh) · chưa tách vai')
    assert.equal(formatChannelLayoutLabel(null, null), 'Chưa rõ số kênh')

    assert.equal(isSyntheticDemoCall({ id: 'DEMO-0001', provenance: 'mock' }), true)
    assert.equal(isSyntheticDemoCall({ id: 'CALL-0001', provenance: 'mock' }), false)
    assert.equal(isSyntheticDemoCall({ id: 'DEMO-0001', provenance: 'real' }), false)
  })
})
const moment = (overrides: Partial<MomentDto> = {}): MomentDto => ({ id: 'm1', type: 'escalation', start: 0, end: 2,
  emotion: 'angry', fromEmotion: 'neutral', description: 'Điểm nóng', utteranceIds: ['u1'], relevance: null, note: '', ...overrides })

describe('2C-1 audited edge cases and seek lifecycle', () => {
  it('distinguishes valid zero peaks from malformed, sparse or out-of-range vectors', () => {
    const silence = [0, 0, 0]
    assert.deepEqual(normalizePeaks(silence), silence)
    assert.notEqual(normalizePeaks(silence), silence)
    for (const invalid of [[NaN], [Infinity], [-0.01], [1.001], [0.2, NaN], new Array<number>(3)]) {
      assert.equal(normalizePeaks(invalid), null)
    }
  })
  it('bounds peak pooling, handles invalid bar counts, and preserves the last peak', () => {
    const data = Array.from({ length: 1001 }, (_, i) => i === 1000 ? 1 : 0.1)
    assert.equal(normalizePeaks(data, NaN)?.length, 180)
    assert.equal(normalizePeaks(data, Infinity)?.length, 180)
    assert.equal(normalizePeaks(data, 10000)?.length, 512)
    assert.deepEqual(normalizePeaks(data, -10), [1])
    const pooled = normalizePeaks(data, 37)!
    assert.equal(pooled.length, 37)
    assert.equal(pooled[36], 1)
    assert.ok(pooled.every(v => Number.isFinite(v) && v >= 0 && v <= 1))
  })
  it('uses authoritative positive media duration and only falls back when unavailable', () => {
    assert.equal(computeTimelineDuration(10, [makeUtt({ end: 12 })]), 10)
    assert.equal(computeTimelineDuration(NaN, [makeUtt({ end: 12 }), makeUtt({ end: Infinity })]), 12)
    assert.equal(computeTimelineDuration(undefined, []), 0)
    assert.equal(clampTime(12, 0), 0)
    assert.equal(clampTime(12, NaN), 0)
    assert.equal(clampTime(Infinity, 60), 0)
    assert.equal(timeToPercent(NaN, 60), 0)
    assert.equal(timeToPercent(15, 60), 25)
    assert.equal(timeToPercent(80, 60), 100)
  })
  it('never stretches short utterances on long recordings; clips and reports invalid/outside segments', () => {
    const tiny = getTimelineRange(1, 1.1, 10800)!
    assert.ok(Math.abs(tiny.widthPct - 0.1 / 10800 * 100) < 1e-10)
    const clipped = getTimelineRange(8, 12, 10)!
    assert.deepEqual(clipped, { start: 8, end: 10, leftPct: 80, widthPct: 20, clipped: true })
    for (const [start, end] of [[-1, 3], [1, 1], [5, 4], [NaN, 5], [10, 11], [0, Infinity]]) assert.equal(getTimelineRange(start, end, 10), null)
    const [track] = layoutSpeakerTracks([makeUtt({ id: 'clip', start: 8, end: 12 }), makeUtt({ id: 'outside', start: 10, end: 11 }), makeUtt({ id: 'invalid', start: -1, end: 3 })], 10)
    assert.equal(track.omittedCount, 2)
    assert.equal(track.segments.length, 1)
    assert.equal(track.segments[0].clipped, true)
  })
  it('separates even sub-50ms overlaps, then reuses lanes at exact half-open boundaries', () => {
    const u1 = makeUtt({ id: 'u1', start: 0, end: 1 })
    const u2 = makeUtt({ id: 'u2', start: 0.98, end: 1.1 })
    const u3 = makeUtt({ id: 'u3', start: 1, end: 2 })
    const input = [u3, u2, u1]
    const [track] = layoutSpeakerTracks(input, 10)
    assert.equal(track.laneCount, 2)
    assert.deepEqual(track.segments.map(s => [s.utterance.id, s.lane]), [['u1', 0], ['u2', 1], ['u3', 0]])
    assert.deepEqual(input.map(u => u.id), ['u3', 'u2', 'u1'])
    assert.deepEqual(findActiveUtterances(input, 1).activeIds, ['u2', 'u3'])
  })
  it('preserves real overlap geometry for a deterministic stress fixture', () => {
    const utterances = Array.from({ length: 500 }, (_, i) => makeUtt({ id: `u${i}`, idx: i, start: i * .05, end: i * .05 + .71 }))
    const [track] = layoutSpeakerTracks(utterances, 60)
    assert.equal(track.segments.length, 500)
    const lanes = new Map<number, number>()
    for (const s of track.segments) {
      assert.ok((lanes.get(s.lane) ?? 0) <= s.utterance.start)
      lanes.set(s.lane, s.utterance.end)
      assert.ok(Math.abs(s.leftPct - s.utterance.start / 60 * 100) < 1e-9)
      assert.ok(Math.abs(s.widthPct - (s.utterance.end - s.utterance.start) / 60 * 100) < 1e-9)
    }
    assert.equal(track.laneCount, 15)
  })
  it('keeps coincident moment pins at their exact seconds and omits invalid or outside pins', () => {
    const result = layoutMomentPins([moment(), moment({ id: 'm2', start: 0 }), moment({ id: 'm3', start: 9.99, end: 11 }), moment({ id: 'outside', start: 10, end: 11 }), moment({ id: 'bad', start: 2, end: 1 })], 10)
    assert.equal(result.omittedCount, 2)
    assert.equal(result.laneCount, 2)
    assert.deepEqual(result.pins.slice(0, 2).map(p => [p.leftPct, p.lane]), [[0, 0], [0, 1]])
    assert.ok(Math.abs(result.pins[2].leftPct - 99.9) < 1e-10)
    assert.equal(result.pins[2].clipped, true)
  })
  it('uses actual review semantics and keeps explicit no-conflict and unavailable prediction distinct', () => {
    const [track] = layoutSpeakerTracks([
      makeUtt({ id: 'model', conflictAlert: false, jsdCrossModal: .9 }),
      makeUtt({ id: 'none', fused: null, lexical: null, acoustic: null, decision: null, metadataStatus: null, conflictAlert: null }),
      makeUtt({ id: 'confirmed', review: { decision: 'confirmed', emotion: null, note: '' } }),
    ], 20)
    const byId = Object.fromEntries(track.segments.map(s => [s.utterance.id, s]))
    assert.equal(byId.model.displayEmotion, 'angry')
    assert.equal(byId.model.hasHumanVerdict, false)
    assert.equal(byId.model.conflictKind, null)
    assert.equal(byId.none.displayEmotion, null)
    assert.equal(byId.none.pending, false)
    assert.equal(byId.confirmed.hasHumanVerdict, true)
    assert.equal(byId.confirmed.displayEmotion, 'angry')
  })
  it('defers the newest seek until media metadata exists and consumes it only once', () => {
    const c = createStudioSeekController('CALL-1')
    assert.equal(c.accept({ callId: 'CALL-1', seq: 0, time: 12, autoPlay: true }), true)
    assert.equal(c.take(60, false), null)
    assert.equal(c.take(NaN, true), null)
    assert.equal(c.accept({ callId: 'CALL-1', seq: 1, time: 90 }), true)
    assert.deepEqual(c.take(60, true), { time: 60, autoPlay: false })
    assert.equal(c.take(120, true), null)
    assert.equal(c.accept({ callId: 'CALL-1', seq: 1, time: 12, autoPlay: true }), false)
    assert.equal(c.take(120, true), null)
  })
  it('rejects cross-call, invalid and out-of-order seek intents; manual seek supersedes autoplay', () => {
    const c = createStudioSeekController('CALL-1')
    assert.equal(c.accept({ callId: 'OTHER', seq: 99, time: 5 }), false)
    for (const seq of [-1, NaN, Infinity, 1.2, Number.MAX_SAFE_INTEGER + 1]) assert.equal(c.accept({ callId: 'CALL-1', seq, time: 5 }), false)
    assert.equal(c.accept({ callId: 'CALL-1', seq: 8, time: Infinity }), false)
    assert.equal(c.accept({ callId: 'CALL-1', seq: 2, time: 8, autoPlay: true }), true)
    assert.equal(c.accept({ callId: 'CALL-1', seq: 1, time: 3 }), false)
    c.queue(-5)
    assert.deepEqual(c.take(10, true), { time: 0, autoPlay: false })
    c.queue(8, true)
    c.cancelAutoplay()
    assert.deepEqual(c.take(10, true), { time: 8, autoPlay: false })
    c.queue(8, true)
    c.clear()
    assert.equal(c.take(10, true), null)
  })
  it('does not replay a previously accepted seek after a media remount of the same call', () => {
    const cursor = { lastSeq: -1 }
    const before = createStudioSeekController('CALL-1', cursor)
    const req = { callId: 'CALL-1', seq: 7, time: 5, autoPlay: true }
    assert.equal(before.accept(req), true)
    const after = createStudioSeekController('CALL-1', cursor)
    assert.equal(after.accept(req), false)
    assert.equal(after.take(60, true), null)
    assert.equal(after.accept({ ...req, seq: 8 }), true)
    assert.deepEqual(after.take(60, true), { time: 5, autoPlay: true })
    assert.equal(createStudioSeekController('CALL-2').accept(req), false)
  })
  it('supports transcript-only navigation and never labels a missing channel as stereo separation', () => {
    const c = createStudioSeekController('CALL-no-audio')
    c.queue(20)
    assert.deepEqual(c.take(computeTimelineDuration(0, [makeUtt({ end: 12 })]), true), { time: 12, autoPlay: false })
    assert.equal(formatChannelLayoutLabel(0, null), 'Chưa rõ số kênh')
    assert.match(formatChannelLayoutLabel(null, 'channel'), /kiểm tra nguồn vai/)
    assert.doesNotMatch(formatChannelLayoutLabel(1, 'channel'), /tách kênh stereo/)
    assert.equal(isSyntheticDemoCall({ id: 'DEMO-00012', provenance: 'mock' }), false)
    assert.equal(isSyntheticDemoCall({ id: 'DEMO-0001', provenance: 'imported' }), false)
    const roles = [makeUtt({ id: 'a', speaker: 'agent' }), makeUtt({ id: 'b', speaker: 'unknown' })]
    assert.deepEqual(filterStudioUtterances(roles, 'agent').map(u => u.id), ['a'])
    assert.deepEqual(filterStudioUtterances(roles, 'unknown').map(u => u.id), ['b'])
  })
})

it('bounds a single turn to media duration and drops its stop on a continuous seek', () => {
  const c = createStudioSeekController('clip')
  assert.ok(c.accept({callId:'clip',time:3,seq:1,autoPlay:true,stopAt:11}))
  assert.equal(c.take(10,false),null)
  assert.deepEqual(c.take(10,true),{time:3,autoPlay:true,stopAt:10})
  assert.ok(c.accept({callId:'clip',time:3,seq:2,autoPlay:true}))
  assert.deepEqual(c.take(10,true),{time:3,autoPlay:true})
  assert.equal(c.accept({callId:'clip',time:3,seq:3,autoPlay:true,stopAt:2}),false)
})
