import { getPreviewConflictKind, getPreviewVerdict } from '@/lib/callPreview'
import { hasModalConflict, isPendingResolution } from '@/lib/contract'
import type { CallDetail, Emotion, MomentDto, Speaker, UtteranceDto } from '@/types/api'

export type TranscriptFilterKey = 'all' | 'customer' | 'agent' | 'unknown' | 'pending' | 'conflict' | 'flagged'

export interface TimelineSegment {
  utterance: UtteranceDto
  leftPct: number
  widthPct: number
  lane: number
  clipped: boolean
  pending: boolean
  displayEmotion: Emotion | null
  hasHumanVerdict: boolean
  conflictKind: 'jsd' | 'flag' | 'legacy' | null
}

export interface SpeakerTrackLayout {
  speaker: Speaker
  laneCount: number
  omittedCount: number
  segments: TimelineSegment[]
}

/**
 * Returns a positive timeline duration in seconds.
 * Prefers authoritative call.duration when > 0, otherwise falls back to max utterance end.
 */
export function computeTimelineDuration(
  callDuration: number | null | undefined,
  utterances: Array<Pick<UtteranceDto, 'end'>>,
): number {
  const maxEnd = utterances.reduce((m, u) => (Number.isFinite(u.end) && u.end > m ? u.end : m), 0)
  const dur = typeof callDuration === 'number' && Number.isFinite(callDuration) && callDuration > 0 ? callDuration : 0
  return dur || maxEnd
}

/**
 * Normalizes real API FFmpeg peaks into [0, 1] bars for SVG rendering.
 * Returns null if peaks are missing or empty — NEVER fabricates synthetic waveforms.
 */
export function normalizePeaks(peaks: number[] | null | undefined, maxBars = 180): number[] | null {
  if (!Array.isArray(peaks) || peaks.length === 0) return null
  // Contract v2 peaks are already nonnegative normalized amplitudes. Invalid data
  // is unavailable, not silence, and must not be disguised by abs()/clamping.
  for (const v of peaks) if (!Number.isFinite(v) || v < 0 || v > 1) return null
  const target = Number.isFinite(maxBars) ? Math.min(512, Math.max(1, Math.trunc(maxBars))) : 180
  if (peaks.length <= target) return [...peaks]
  const out: number[] = []
  for (let i = 0; i < target; i++) {
    const start = Math.floor(i * peaks.length / target)
    const end = Math.floor((i + 1) * peaks.length / target)
    let peak = 0
    for (let j = start; j < end; j++) peak = Math.max(peak, peaks[j])
    out.push(peak)
  }
  return out
}

export function clampTime(timeSec: number, durationSec: number): number {
  if (!Number.isFinite(timeSec) || !Number.isFinite(durationSec) || durationSec <= 0) return 0
  return Math.max(0, Math.min(durationSec, timeSec))
}

export function timeToPercent(timeSec: number, durationSec: number): number {
  return Number.isFinite(durationSec) && durationSec > 0 ? clampTime(timeSec, durationSec) / durationSec * 100 : 0
}

function validInterval(start: number, end: number): boolean {
  return Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start
}

/** Do not extend the media axis or fabricate minimum-length segments. */
export function getTimelineRange(start: number, end: number, duration: number) {
  if (!validInterval(start, end) || !Number.isFinite(duration) || duration <= 0 || start >= duration) return null
  const boundedEnd = Math.min(end, duration)
  const leftPct = timeToPercent(start, duration)
  return { start, end: boundedEnd, leftPct, widthPct: timeToPercent(boundedEnd, duration) - leftPct, clipped: end > duration }
}

export interface StudioSeekRequest {
  callId: string
  time: number
  seq: number
  autoPlay?: boolean
  stopAt?: number
}
export interface StudioSeekCommand { time: number; autoPlay: boolean; stopAt?: number }
/** Shared across media remounts of the same call; reset on call identity change. */
export interface StudioSeekCursor { lastSeq: number }

/** One coordinator per call/media session. Latest valid intent wins; replaying a
 * prop or changing callbacks/duration never re-seeks after a command is consumed. */
export function createStudioSeekController(callId: string, cursor: StudioSeekCursor = { lastSeq: -1 }) {
  let pending: StudioSeekCommand | null = null
  return {
    accept(request: StudioSeekRequest): boolean {
      if (request.callId !== callId || !Number.isSafeInteger(request.seq) || request.seq < 0 ||
          request.seq <= cursor.lastSeq || !Number.isFinite(request.time)) return false
      if (request.stopAt !== undefined && (!Number.isFinite(request.stopAt) || request.stopAt <= request.time)) return false
      cursor.lastSeq = request.seq
      pending = { time: request.time, autoPlay: request.autoPlay === true }
      if (request.stopAt !== undefined) pending.stopAt = request.stopAt
      return true
    },
    queue(time: number, autoPlay = false): void {
      if (Number.isFinite(time)) pending = { time, autoPlay }
    },
    take(duration: number, ready: boolean): StudioSeekCommand | null {
      if (!pending || !ready || !Number.isFinite(duration) || duration <= 0) return null
      const result = { ...pending, time: clampTime(pending.time, duration) }
      if (result.stopAt !== undefined) {
        result.stopAt = clampTime(result.stopAt, duration)
        if (result.stopAt <= result.time) result.autoPlay = false
      }
      pending = null
      return result
    },
    cancelAutoplay(): void { if (pending) pending = { ...pending, autoPlay: false } },
    clear(): void { pending = null },
  }
}

/**
 * Assigns non-overlapping sub-lanes greedily for utterances within a single speaker track,
 * so overlapping stereo/crosstalk turns remain individually visible and clickable.
 */
function layoutSingleTrack(
  speaker: Speaker,
  utterances: UtteranceDto[],
  totalDuration: number,
): SpeakerTrackLayout {
  const sorted = utterances.filter(u => getTimelineRange(u.start, u.end, totalDuration) !== null).sort((a, b) => a.start - b.start || a.end - b.end || a.idx - b.idx || a.id.localeCompare(b.id))
  const laneEndTimes: number[] = []
  const segments: TimelineSegment[] = []

  for (const u of sorted) {
    const range = getTimelineRange(u.start, u.end, totalDuration)
    if (!range) continue
    let lane = laneEndTimes.findIndex((lastEnd) => lastEnd <= range.start)
    if (lane === -1) lane = laneEndTimes.length
    laneEndTimes[lane] = range.end
    const verdict = getPreviewVerdict(u)
    segments.push({
      utterance: u,
      leftPct: range.leftPct,
      widthPct: range.widthPct,
      lane,
      clipped: range.clipped,
      pending: verdict.pending,
      displayEmotion: verdict.pending ? null : verdict.finalEmotion,
      hasHumanVerdict: verdict.humanEmotion !== null,
      conflictKind: getPreviewConflictKind(u),
    })
  }

  return {
    speaker,
    laneCount: Math.max(1, laneEndTimes.length),
    omittedCount: utterances.length - segments.length,
    segments,
  }
}

/**
 * Builds dual-track speaker timeline (`customer`, `agent`, plus `unknown` when present).
 */
export function layoutSpeakerTracks(
  utterances: UtteranceDto[],
  totalDuration: number,
): SpeakerTrackLayout[] {
  const bySpeaker: Record<Speaker, UtteranceDto[]> = {
    customer: [],
    agent: [],
    unknown: [],
  }
  for (const u of utterances) {
    const speaker = u.speaker === 'agent' || u.speaker === 'customer' ? u.speaker : 'unknown'
    bySpeaker[speaker].push(u)
  }

  const tracks: SpeakerTrackLayout[] = [
    layoutSingleTrack('customer', bySpeaker.customer, totalDuration),
    layoutSingleTrack('agent', bySpeaker.agent, totalDuration),
  ]
  if (bySpeaker.unknown.length > 0) {
    tracks.push(layoutSingleTrack('unknown', bySpeaker.unknown, totalDuration))
  }
  return tracks
}

/**
 * Finds all utterances active at `currentTime` (supports overlapping speech).
 * `primaryId` prefers `preferredId` if still active, otherwise the latest-started active turn.
 */
export function findActiveUtterances(
  utterances: Array<Pick<UtteranceDto, 'id' | 'start' | 'end' | 'idx'>>,
  currentTime: number,
  preferredId?: string | null,
): { activeIds: string[]; primaryId: string | null } {
  if (!Number.isFinite(currentTime) || currentTime < 0) {
    return { activeIds: [], primaryId: null }
  }
  const active = utterances
    .filter((u) => validInterval(u.start, u.end) && currentTime >= u.start && currentTime < u.end)
    .sort((a, b) => a.start - b.start || a.idx - b.idx || a.id.localeCompare(b.id))

  const activeIds = active.map((u) => u.id)
  if (activeIds.length === 0) return { activeIds: [], primaryId: null }
  if (preferredId && activeIds.includes(preferredId)) {
    return { activeIds, primaryId: preferredId }
  }
  return { activeIds, primaryId: activeIds[activeIds.length - 1] }
}

export function filterStudioUtterances(
  utterances: UtteranceDto[],
  filter: TranscriptFilterKey,
): UtteranceDto[] {
  switch (filter) {
    case 'customer':
    case 'agent':
    case 'unknown':
      return utterances.filter((u) => u.speaker === filter)
    case 'pending':
      return utterances.filter(isPendingResolution)
    case 'conflict':
      return utterances.filter(hasModalConflict)
    case 'flagged':
      return utterances.filter((u) => u.flagged)
    default:
      return utterances
  }
}

export function formatChannelLayoutLabel(
  channels: CallDetail['channels'],
  speakerSource: CallDetail['speakerSource'],
): string {
  const chText =
    channels == null || !Number.isInteger(channels) || channels <= 0
      ? 'Chưa rõ số kênh'
      : channels === 2
        ? 'Stereo (2 kênh)'
        : channels === 1
          ? 'Mono (1 kênh)'
          : `${channels} kênh`

  if (!speakerSource) return chText
  const srcMap: Record<NonNullable<CallDetail['speakerSource']>, string> = {
    channel: channels === 2 ? 'tách kênh stereo' : 'gán theo kênh (kiểm tra nguồn vai)',
    model: 'diarization',
    provided: 'gán thủ công / nhập sẵn',
    mock: 'mô phỏng vai',
    unassigned: 'chưa tách vai',
  }
  return `${chText} · ${srcMap[speakerSource] ?? 'nguồn vai chưa xác định'}`
}

export function isSyntheticDemoCall(call: Pick<CallDetail, 'id' | 'provenance'>): boolean {
  return call.provenance === 'mock' && /^DEMO-[0-9]{4}$/.test(call.id)
}

/** Pins keep their exact start position; close/coincident moments get separate
 * lanes instead of moving timestamps. Spacing is visual only, not a duration. */
export function layoutMomentPins(moments: MomentDto[], duration: number) {
  const laneEnds: number[] = []
  const pins: Array<{ moment: MomentDto; leftPct: number; lane: number; clipped: boolean }> = []
  for (const moment of moments.filter(m => getTimelineRange(m.start, m.end, duration) !== null).sort((a, b) => a.start - b.start || a.end - b.end || a.id.localeCompare(b.id))) {
    const range = getTimelineRange(moment.start, moment.end, duration)
    if (!range) continue
    let lane = laneEnds.findIndex((end) => end <= range.leftPct)
    if (lane === -1) lane = laneEnds.length
    laneEnds[lane] = range.leftPct + 6
    pins.push({ moment, leftPct: range.leftPct, lane, clipped: range.clipped })
  }
  return { pins, laneCount: Math.max(1, laneEnds.length), omittedCount: moments.length - pins.length }
}
