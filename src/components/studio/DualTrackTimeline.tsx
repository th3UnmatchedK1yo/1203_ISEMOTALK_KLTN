import { type KeyboardEvent, type MouseEvent, useMemo, memo } from 'react'
import { EMOTION_LABEL_VI, formatSecondsClock, SPEAKER_LABEL_VI } from '@/lib/contract'
import {
  computeTimelineDuration,
  formatChannelLayoutLabel,
  layoutSpeakerTracks,
  layoutMomentPins,
  clampTime,
  timeToPercent,
  type TimelineSegment,
} from '@/lib/studioTimeline'
import type { CallDetail, Emotion, MomentDto, MomentType, UtteranceDto } from '@/types/api'

export interface DualTrackTimelineProps {
  /** Shared authoritative duration (use resolved audio duration when available). */
  duration: number
  channels: CallDetail['channels']
  speakerSource: CallDetail['speakerSource']
  utterances: UtteranceDto[]
  moments: MomentDto[]
  currentTime: number
  selectedUtteranceId: string | null
  activeUtteranceIds: string[]
  onSeek: (timeSec: number) => void
  /** Selection callbacks own the seek request; the timeline never issues a second seek. */
  onSelectUtterance: (utterance: UtteranceDto) => void
  onSelectMoment?: (moment: MomentDto) => void
}

const EMOTION_BAR: Record<Emotion, string> = {
  neutral: 'bg-slate-500/80 hover:bg-slate-400',
  happy: 'bg-emerald-500/90 hover:bg-emerald-400',
  sad: 'bg-indigo-500/90 hover:bg-indigo-400',
  angry: 'bg-red-500/90 hover:bg-red-400',
}

const MOMENT_PIN: Record<MomentType, { dot: string; label: string }> = {
  escalation: { dot: 'bg-rose-500', label: 'Leo thang' },
  recovery: { dot: 'bg-emerald-500', label: 'Hồi phục' },
  sustained_negative: { dot: 'bg-orange-500', label: 'Tiêu cực kéo dài' },
  modality_disagreement: { dot: 'bg-violet-400', label: 'Bất đồng âm/chữ' },
  high_confidence_change: { dot: 'bg-sky-400', label: 'Biến động mạnh' },
}

function segmentClass(seg: TimelineSegment, isSelected: boolean, isActive: boolean): string {
  const base = seg.pending
    ? 'border border-dashed border-amber-400 bg-amber-500/30 hover:bg-amber-500/40'
    : seg.displayEmotion
      ? EMOTION_BAR[seg.displayEmotion]
      : 'border border-slate-500 bg-slate-800 hover:bg-slate-700'

  const ring = isSelected
    ? 'ring-2 ring-white ring-offset-1 ring-offset-slate-900 z-20'
    : isActive
      ? 'ring-1 ring-blue-300 z-10'
      : ''

  return `absolute rounded-[2px] transition-colors cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${base} ${ring} ${seg.hasHumanVerdict ? 'border-b-2 border-white' : ''}`
}

function DualTrackTimelineImpl({
  duration,
  channels,
  speakerSource,
  utterances,
  moments,
  currentTime,
  selectedUtteranceId,
  activeUtteranceIds,
  onSeek,
  onSelectUtterance,
  onSelectMoment,
}: DualTrackTimelineProps) {
  const totalDuration = useMemo(() => computeTimelineDuration(duration, utterances), [duration, utterances])
  const tracks = useMemo(() => layoutSpeakerTracks(utterances, totalDuration), [utterances, totalDuration])
  const activeSet = useMemo(() => new Set(activeUtteranceIds), [activeUtteranceIds])
  const playheadPct = timeToPercent(currentTime, totalDuration)
  const { pins, laneCount: pinLaneCount, omittedCount: omittedMoments } = useMemo(() => layoutMomentPins(moments, totalDuration), [moments, totalDuration])
  const omittedTurns = tracks.reduce((n, track) => n + track.omittedCount, 0)
  const clippedTurns = tracks.reduce((n, track) => n + track.segments.filter(s => s.clipped).length, 0)
  const clippedMoments = pins.filter(pin => pin.clipped).length

  const handleRulerKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (totalDuration <= 0) return
    let next: number
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = currentTime - 5
    else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = currentTime + 5
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = totalDuration
    else return
    e.preventDefault()
    onSeek(clampTime(next, totalDuration))
  }

  const handleTrackBackgroundClick = (e: MouseEvent<HTMLDivElement>) => {
    if (totalDuration <= 0) return
    const rect = e.currentTarget.getBoundingClientRect()
    if (rect.width <= 0) return
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
    onSeek(ratio * totalDuration)
  }

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/95 px-4 py-3 text-slate-200">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-white">Trục cảm xúc theo người nói</span>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">
            {formatChannelLayoutLabel(channels, speakerSource)}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-slate-400">
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-slate-500" /> Bình thường
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-emerald-500" /> Vui
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-blue-500" /> Buồn
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-red-500" /> Tức giận
          </span>
          <span className="inline-flex items-center gap-1 text-amber-300">
            <span className="h-2.5 w-3 rounded-[2px] border border-dashed border-amber-400 bg-amber-500/30" /> Chờ QA (ABSTAIN/sửa)
          </span>
          <span className="inline-flex items-center gap-1"><span className="h-2 w-3 border-b-2 border-white bg-slate-500" /> QA đã kết luận</span>
          <span className="inline-flex items-center gap-1"><span className="h-2 w-3 rounded border border-slate-500 bg-slate-800" /> Chưa có kết luận</span>
          <span className="inline-flex items-center gap-1 text-violet-300">
            <span className="h-2 w-2 rounded-full bg-violet-400" /> Bất đồng
          </span>
        </div>
      </div>

      <p className="mb-2 text-[11px] text-slate-400">Các làn thể hiện vai trò gán cho lượt thoại, không phải từng kênh audio riêng. Màu = kết luận hiện có (model hoặc QA); nét trắng = QA. Bấm đoạn để chọn lượt; bấm nền/trục để chọn thời gian.</p>
      {(omittedTurns > 0 || clippedTurns > 0 || omittedMoments > 0 || clippedMoments > 0) && <p role="status" className="mb-2 rounded bg-amber-500/10 p-2 text-xs text-amber-200">Mốc không hợp lệ/ngoài thời lượng: {omittedTurns} lượt và {omittedMoments} điểm nóng không vẽ; {clippedTurns} lượt và {clippedMoments} điểm nóng vượt cuối trục. Dữ liệu gốc vẫn giữ trong transcript/điểm nóng.</p>}
      {totalDuration <= 0 && <p className="mb-2 text-xs text-slate-400">Chưa có thời lượng hợp lệ.</p>}
      <div className="max-h-[420px] overflow-auto pb-1">
      <div className="min-w-[480px] space-y-2 pr-2">
        <div className="flex items-center gap-3">
          <div className="w-24 shrink-0 text-right text-[10px] font-medium text-slate-400">Thời gian</div>
          <div role="slider" tabIndex={totalDuration > 0 ? 0 : -1} aria-disabled={totalDuration <= 0} aria-label="Chọn mốc trên trục cuộc gọi" aria-valuemin={0} aria-valuemax={totalDuration} aria-valuenow={clampTime(currentTime, totalDuration)} aria-valuetext={formatSecondsClock(clampTime(currentTime, totalDuration))} onClick={handleTrackBackgroundClick} onKeyDown={handleRulerKey} className="studio-num relative flex h-6 min-w-0 flex-1 cursor-pointer justify-between border-b border-slate-700 text-[10px] text-slate-400 focus-visible:ring-2 focus-visible:ring-blue-400">
            {[0, 0.25, 0.5, 0.75, 1].map(f => <span key={f} className="absolute top-1" style={{ left: `${f * 100}%`, transform: `translateX(-${f * 100}%)` }}>{formatSecondsClock(totalDuration * f)}</span>)}
            {totalDuration > 0 && <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 w-0.5 bg-blue-400" style={{ left: `${playheadPct}%` }} />}
          </div>
        </div>
        {tracks.map((track) => {
          const laneHeight = track.speaker === 'customer' ? 20 : 14
          const laneGap = 4
          const containerHeight = track.laneCount * laneHeight + (track.laneCount - 1) * laneGap + 8

          return (
            <div key={track.speaker} className="flex items-center gap-3">
              <div className="w-24 shrink-0 text-right text-[11px] font-medium text-slate-400">
                {SPEAKER_LABEL_VI[track.speaker]}
                {track.laneCount > 1 && <span className="ml-1 text-[10px] text-slate-500">({track.laneCount} làn)</span>}
              </div>

              <div className="min-w-0 flex-1">
              <div
                onClick={handleTrackBackgroundClick}
                className="relative cursor-pointer rounded-md bg-slate-950/90"
                style={{ height: `${containerHeight}px` }}
              >
                {track.segments.length === 0 ? (
                  <div className="flex h-full items-center px-2 text-[10px] text-slate-400">Không có lượt nói</div>
                ) : (
                  track.segments.map((seg) => {
                    const u = seg.utterance
                    const isSelected = u.id === selectedUtteranceId
                    const isActive = activeSet.has(u.id)
                    const topPx = 4 + seg.lane * (laneHeight + laneGap)
                    const labelText = seg.pending
                      ? 'Chờ QA (ABSTAIN hoặc đã sửa transcript)'
                      : seg.displayEmotion
                        ? `${seg.hasHumanVerdict ? 'QA' : 'Model'}: ${EMOTION_LABEL_VI[seg.displayEmotion]}`
                        : 'Chưa có dự đoán'
                    const title = `${SPEAKER_LABEL_VI[track.speaker]} · ${formatSecondsClock(u.start)}–${formatSecondsClock(u.end)} (${u.start.toFixed(3)}–${u.end.toFixed(3)} s) · ${labelText}${
                      seg.conflictKind ? ` · Bất đồng (${seg.conflictKind})` : ''
                    }${seg.clipped ? ' · Vượt cuối trục' : ''}`

                    return (
                      <button
                        key={u.id}
                        type="button"
                        title={title}
                        aria-label={title}
                        aria-pressed={isSelected}
                        onClick={(e) => {
                          e.stopPropagation()
                          onSelectUtterance(u)
                        }}
                        className={segmentClass(seg, isSelected, isActive)}
                        style={{
                          left: `${seg.leftPct}%`,
                          width: `${seg.widthPct}%`,
                          top: `${topPx}px`,
                          height: `${laneHeight}px`,
                        }}
                      >
                        {seg.conflictKind && (
                          <span
                            aria-hidden="true"
                            className="absolute -top-1 right-0.5 h-2 w-2 rounded-full border border-slate-950 bg-violet-400"
                          />
                        )}
                      </button>
                    )
                  })
                )}

                {totalDuration > 0 && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 z-30 w-0.5 -translate-x-1/2 bg-blue-400/90"
                    style={{ left: `${playheadPct}%` }}
                  />
                )}
              </div>
              </div>
            </div>
          )
        })}

      {pins.length > 0 && (
        <div className="mt-2.5 flex items-start gap-3 border-t border-slate-800/80 pt-2">
          <div className="w-24 shrink-0 pt-1 text-right text-[10px] font-medium text-slate-400">Điểm nóng mô hình ({pins.length}/{moments.length})</div>
          <div className="min-w-0 flex-1">
            <div className="relative" style={{ height: `${pinLaneCount * 24}px` }}>
              {pins.map(({ moment: m, leftPct, lane, clipped }) => {
                const meta = MOMENT_PIN[m.type] ?? { dot: 'bg-slate-400', label: 'Điểm nóng' }
                return <button key={m.id} type="button" onClick={() => (onSelectMoment ? onSelectMoment(m) : onSeek(m.start))} title={`${meta.label} (${formatSecondsClock(m.start)}): ${m.description}${clipped ? ' · Vượt cuối trục' : ''}`} aria-label={`${meta.label} lúc ${formatSecondsClock(m.start)}: ${m.description}`} className="absolute -translate-x-1/2 rounded-full p-1 hover:bg-slate-700 focus-visible:ring-2 focus-visible:ring-white" style={{ left: `${leftPct}%`, top: `${lane * 24 + 2}px` }}><span className={`block h-2.5 w-2.5 rounded-full ring-2 ring-slate-900 ${meta.dot}`} /></button>
              })}
            </div>
          </div>
        </div>
      )}
      </div>
      </div>
    </div>
  )
}

export const DualTrackTimeline = memo(DualTrackTimelineImpl)
