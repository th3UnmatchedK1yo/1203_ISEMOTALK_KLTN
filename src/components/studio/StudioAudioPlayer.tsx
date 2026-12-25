import { type KeyboardEvent, type MouseEvent, useCallback, useEffect, useMemo, useRef, useState, memo } from 'react'
import { AlertCircle, Loader2, Pause, Play, RotateCcw, SkipBack, SkipForward, Volume2, VolumeX } from 'lucide-react'
import { callAudioUrl, isAbortError } from '@/lib/api'
import { formatSecondsClock } from '@/lib/contract'
import { clampTime, createStudioSeekController, isSyntheticDemoCall, normalizePeaks, timeToPercent, type StudioSeekRequest, type StudioSeekCursor } from '@/lib/studioTimeline'
import type { CallDetail } from '@/types/api'

export interface StudioAudioPlayerProps {
  call: Pick<CallDetail, 'id' | 'hasAudio' | 'audioUrl' | 'audioName' | 'peaks' | 'duration' | 'provenance' | 'attempts'>
  currentTime: number
  /** Shared axis from computeTimelineDuration; useful for transcript-only calls. */
  timelineDuration?: number
  /** Monotonic sequence per call. Only user-triggered commands may request autoplay. */
  seekRequest?: StudioSeekRequest | null
  onTimeUpdate: (timeSec: number) => void
  onDurationResolved?: (durationSec: number) => void
}

const RATES = [0.75, 1, 1.25, 1.5, 2] as const
const positiveDuration = (v: number | undefined): number => v != null && Number.isFinite(v) && v > 0 ? v : 0

/** Changing call/media identity resets the playback session, not ordinary API refreshes. */
function StudioAudioPlayerImpl(props: StudioAudioPlayerProps) {
  return <CallAudioSession key={props.call.id} {...props} />
}

function CallAudioSession(props: StudioAudioPlayerProps) {
  const { call } = props
  const cursor = useRef<StudioSeekCursor>({ lastSeq: -1 })
  const key = JSON.stringify([call.hasAudio, call.audioUrl, call.attempts])
  return <AudioSession key={key} {...props} cursor={cursor.current} />
}

function AudioSession({ call, currentTime, timelineDuration, seekRequest, onTimeUpdate, onDurationResolved, cursor }: StudioAudioPlayerProps & { cursor: StudioSeekCursor }) {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const [seekController] = useState(() => createStudioSeekController(call.id, cursor))
  const stopAt = useRef<number | undefined>(undefined)
  const [playing, setPlaying] = useState(false)
  // Native timeupdate alone can be several hundred milliseconds late.
  const checkBoundary = useCallback((el: HTMLAudioElement) => {
    const end = stopAt.current
    if (end !== undefined && !el.seeking && el.currentTime >= end) {
      stopAt.current = undefined
      el.pause()
      el.currentTime = end
    }
  }, [])
  useEffect(() => {
    const el = audioRef.current
    if (!playing || !el) return
    const timer = window.setInterval(() => checkBoundary(el), 20)
    return () => window.clearInterval(timer)
  }, [playing, checkBoundary])
  const [loading, setLoading] = useState(Boolean(call.hasAudio && call.audioUrl))
  const [muted, setMuted] = useState(false)
  const [rateIndex, setRateIndex] = useState(1)
  const [mediaDuration, setMediaDuration] = useState<number | null>(null)
  const [mediaError, setMediaError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [reloadNonce, setReloadNonce] = useState(0)
  const callbacks = useRef({ onTimeUpdate, onDurationResolved })
  useEffect(() => { callbacks.current = { onTimeUpdate, onDurationResolved } }, [onTimeUpdate, onDurationResolved])

  const hasAudio = Boolean(call.hasAudio && call.audioUrl)
  const audioSrc = hasAudio ? callAudioUrl(call.id) : null
  const effectiveDuration = positiveDuration(mediaDuration ?? undefined) || positiveDuration(timelineDuration) || positiveDuration(call.duration)
  const playhead = clampTime(currentTime, effectiveDuration)
  const progressPct = timeToPercent(playhead, effectiveDuration)
  const playbackRate = RATES[rateIndex]
  const bars = useMemo(() => normalizePeaks(call.peaks, 160), [call.peaks])
  const canSeek = effectiveDuration > 0 && (!hasAudio || !mediaError)

  const requestPlay = useCallback((el: HTMLAudioElement) => {
    setActionError(null)
    // Autoplay restrictions are not decode errors. Keep the controls usable.
    void el.play().catch((error: unknown) => {
      if (audioRef.current !== el || isAbortError(error)) return
      setActionError('Không thể bắt đầu phát. Hãy bấm Phát lại; nếu vẫn lỗi, tải lại audio.')
    })
  }, [])

  const flushSeek = useCallback((): boolean => {
    const el = audioRef.current
    if (!hasAudio) {
      const command = seekController.take(effectiveDuration, true)
      if (!command) return false
      callbacks.current.onTimeUpdate(command.time)
      return true
    }
    // Do not report a successful seek before actual media metadata is available.
    if (!el || el.readyState < 1 || el.error || mediaError) return false
    const command = seekController.take(el.duration, true)
    if (!command) return false
    try {
      stopAt.current = command.stopAt
      el.currentTime = command.time
      setActionError(null)
      callbacks.current.onTimeUpdate(el.currentTime)
      if (command.autoPlay) requestPlay(el)
      return true
    } catch {
      stopAt.current = undefined
      setActionError('Không tua được đến mốc đã chọn. Hãy thử lại sau khi âm thanh tải xong.')
      return false
    }
  }, [hasAudio, effectiveDuration, mediaError, requestPlay, seekController])

  useEffect(() => {
    if (seekRequest) seekController.accept(seekRequest)
    flushSeek()
  }, [seekRequest, seekController, flushSeek])

  useEffect(() => {
    const el = audioRef.current
    if (!el) return
    el.playbackRate = playbackRate
    el.muted = muted
  }, [playbackRate, muted, reloadNonce])

  function seekTo(time: number) {
    if (!canSeek) return
    seekController.queue(time)
    flushSeek()
  }
  function togglePlay() {
    const el = audioRef.current
    if (!el || mediaError) return
    if (el.paused) requestPlay(el)
    else { seekController.cancelAutoplay(); el.pause() }
  }
  function reloadAudio() {
    // Resume the last known position only. Never replay old autoplay requests.
    stopAt.current = undefined
    seekController.queue(playhead)
    setMediaError(null)
    setActionError(null)
    setLoading(true)
    setPlaying(false)
    setMediaDuration(null)
    setReloadNonce(n => n + 1)
  }
  function scrubClick(e: MouseEvent<HTMLDivElement>) {
    if (!canSeek) return
    const rect = e.currentTarget.getBoundingClientRect()
    if (rect.width > 0) seekTo(clampTime((e.clientX - rect.left) / rect.width, 1) * effectiveDuration)
  }
  function scrubKey(e: KeyboardEvent<HTMLDivElement>) {
    if (!canSeek) return
    let next: number
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = playhead - 5
    else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = playhead + 5
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = effectiveDuration
    else return
    e.preventDefault()
    seekTo(next)
  }

  return (
    <section aria-label="Trình phát và sóng âm cuộc gọi" className="rounded-xl border border-slate-800 bg-slate-950 p-4 text-slate-100">
      {audioSrc && (
        <audio
          key={reloadNonce}
          ref={audioRef}
          src={audioSrc}
          preload="metadata"
          onLoadStart={() => setLoading(true)}
          onLoadedMetadata={e => {
            const el = e.currentTarget
            el.playbackRate = playbackRate
            el.muted = muted
            setLoading(false)
            if (!Number.isFinite(el.duration) || el.duration <= 0) {
              setMediaError('Không xác định được thời lượng âm thanh.')
              return
            }
            setMediaDuration(el.duration)
            callbacks.current.onDurationResolved?.(el.duration)
            if (!flushSeek()) callbacks.current.onTimeUpdate(el.currentTime)
          }}
          onCanPlay={() => setLoading(false)}
          onWaiting={() => setLoading(true)}
          onPlaying={() => { setPlaying(true); setLoading(false); setActionError(null) }}
          onPlay={() => setPlaying(true)}
          onPause={() => { setPlaying(false); setLoading(false) }}
          onEnded={e => { stopAt.current = undefined; setPlaying(false); setLoading(false); callbacks.current.onTimeUpdate(e.currentTarget.currentTime) }}
          onTimeUpdate={e => { checkBoundary(e.currentTarget); callbacks.current.onTimeUpdate(e.currentTarget.currentTime) }}
          onSeeked={e => callbacks.current.onTimeUpdate(e.currentTarget.currentTime)}
          onError={() => {
            setLoading(false)
            setPlaying(false)
            stopAt.current = undefined
            seekController.clear()
            setMediaError('Không thể tải hoặc giải mã tệp âm thanh từ máy chủ.')
          }}
        />
      )}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-slate-300">
          <span className="break-all font-medium text-white">{call.audioName || 'Bản ghi cuộc gọi'}</span>
          {!hasAudio && <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">Không có audio · chỉ xem mốc thời gian</span>}
          {loading && hasAudio && !mediaError && <span role="status" className="inline-flex items-center gap-1 text-blue-300"><Loader2 className="h-3 w-3 animate-spin" /> Đang nạp âm thanh</span>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {hasAudio && isSyntheticDemoCall(call) ? <span className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] text-amber-200">Fixture âm thanh tổng hợp, không phải hội thoại thật</span> : call.provenance === 'mock' ? <span className="rounded border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[11px] text-sky-200">Kết quả phân tích mô phỏng; không khẳng định audio là giả</span> : null}
          <span className="studio-num font-mono text-xs text-slate-300">{formatSecondsClock(playhead)} <span className="text-slate-500">/</span> {effectiveDuration > 0 ? formatSecondsClock(effectiveDuration) : '--:--'}</span>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex shrink-0 items-center gap-1">
          <button type="button" disabled={!hasAudio || !!mediaError} onClick={togglePlay} aria-label={playing ? 'Tạm dừng' : 'Phát âm thanh'} className="flex h-10 w-10 items-center justify-center rounded-full bg-blue-600 text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500 focus-visible:ring-2 focus-visible:ring-blue-300">
            {playing ? <Pause className="h-4 w-4" /> : <Play className="ml-0.5 h-4 w-4" />}
          </button>
          <button type="button" disabled={!canSeek} onClick={() => seekTo(playhead - 5)} aria-label="Lùi 5 giây" title="Lùi 5 giây" className="rounded p-2 text-slate-300 hover:bg-slate-800 disabled:opacity-40"><SkipBack className="h-4 w-4" /></button>
          <button type="button" disabled={!canSeek} onClick={() => seekTo(playhead + 5)} aria-label="Tới 5 giây" title="Tới 5 giây" className="rounded p-2 text-slate-300 hover:bg-slate-800 disabled:opacity-40"><SkipForward className="h-4 w-4" /></button>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2 sm:order-3">
          <label className="sr-only" htmlFor={`studio-rate-${call.id}`}>Tốc độ phát</label>
          <select id={`studio-rate-${call.id}`} aria-label="Tốc độ phát" value={rateIndex} disabled={!hasAudio || !!mediaError} onChange={e => setRateIndex(Number(e.target.value))} className="studio-num rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-200 disabled:opacity-40">
            {RATES.map((rate, i) => <option key={rate} value={i}>{rate}x</option>)}
          </select>
          <button type="button" disabled={!hasAudio || !!mediaError} onClick={() => setMuted(v => !v)} aria-pressed={muted} aria-label="Tắt tiếng" title={muted ? 'Bật tiếng' : 'Tắt tiếng'} className="rounded p-2 text-slate-300 hover:bg-slate-800 disabled:opacity-40">{muted ? <VolumeX className="h-4 w-4 text-rose-400" /> : <Volume2 className="h-4 w-4" />}</button>
        </div>
        <div className="min-w-0 basis-full sm:order-2 sm:basis-0 sm:flex-1">
          {mediaError ? (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              <span className="flex items-center gap-1.5"><AlertCircle className="h-4 w-4 shrink-0" />{mediaError}</span>
              <button type="button" onClick={reloadAudio} className="inline-flex items-center gap-1 rounded border border-rose-400/40 px-2 py-1 hover:bg-rose-500/20"><RotateCcw className="h-3 w-3" />Tải lại audio</button>
            </div>
          ) : (
            <div role="slider" tabIndex={canSeek ? 0 : -1} aria-disabled={!canSeek} aria-label={hasAudio ? 'Tua âm thanh theo giây' : 'Chọn mốc thời gian'} aria-valuemin={0} aria-valuemax={effectiveDuration} aria-valuenow={playhead} aria-valuetext={`${formatSecondsClock(playhead)} / ${formatSecondsClock(effectiveDuration)}`} onClick={scrubClick} onKeyDown={scrubKey} className={`relative flex h-14 w-full select-none items-center rounded-lg bg-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${canSeek ? 'cursor-pointer' : 'opacity-60'}`}>
              {bars ? (
                <svg viewBox={`0 0 ${bars.length * 4} 40`} preserveAspectRatio="none" className="h-10 w-full" aria-hidden="true">
                  <line x1="0" y1="20" x2={bars.length * 4} y2="20" stroke="#475569" strokeWidth="0.5" />
                  {bars.map((amp, i) => {
                    const height = amp * 36
                    return <rect key={i} x={i * 4 + 0.9} y={(40 - height) / 2} width={2.2} height={height} rx={1} fill={((i + 0.5) / bars.length) * 100 <= progressPct ? '#60a5fa' : '#64748b'} />
                  })}
                </svg>
              ) : <div className="w-full space-y-1"><div className="h-1.5 w-full rounded-full bg-slate-700"><div className="h-full rounded-full bg-blue-500" style={{ width: `${progressPct}%` }} /></div><div className="px-2 text-[10px] text-slate-300">{hasAudio ? 'Không có peaks hợp lệ từ API · thanh tua theo thời gian' : 'Không có audio · mốc thời gian transcript'}</div></div>}
              {effectiveDuration > 0 && <div aria-hidden="true" className="pointer-events-none absolute inset-y-1 w-0.5 -translate-x-1/2 bg-blue-400" style={{ left: `${progressPct}%` }} />}
            </div>
          )}
        </div>
      </div>
      {actionError && <p role="alert" className="mt-2 text-xs text-amber-200">{actionError}</p>}
      <p className="mt-2 text-[11px] leading-snug text-slate-400">{bars ? 'Sóng biên độ chuẩn hóa từ API (không phải phổ tần hay độ lớn tuyệt đối).' : 'Không dựng sóng thay thế khi thiếu dữ liệu.'} {hasAudio ? 'Dùng phím mũi tên hoặc bấm thanh tua; phím Space trên nút Phát/Tạm dừng.' : 'Không phát âm thanh ở chế độ xem transcript.'}</p>
    </section>
  )
}

export const StudioAudioPlayer = memo(StudioAudioPlayerImpl)
