import { useEffect, useRef, useState } from 'react'
import { useBlocker } from 'react-router-dom'
import { Timer, Play, Bookmark, Download } from 'lucide-react'
import { requestJson } from '@/lib/api'
import { playbackAt } from '@/lib/studyPlayback'
import { OP_STATUS_LABEL_VI, EMO_STATUS_LABEL_VI } from '@/lib/contract'
import { clock, clipPlan, outcomes, choices, STEPS, type Cue } from '../../shared/workflow'
import './study.css'

type Trial = {
  arm: 'A' | 'B' | 'C'
  audio: string
  duration: number
  provenance: string | null
  cues: Cue[]
  turns: { id: string; speaker: 'customer' | 'agent' | 'unknown'; text: string; start: number; end: number }[]
}
const arms = { A: 'Chỉ nghe', B: 'Nghe + lời thoại', C: 'Nghe + lời thoại + gợi ý' }
const fields: [string, string, Record<string, string>][] = [
  ...STEPS.map(([key, label]): [string, string, Record<string, string>] => [key, label, choices]),
  ['op', 'Quy trình nhân viên', OP_STATUS_LABEL_VI],
  ['emo', 'Cảm xúc khách hàng', EMO_STATUS_LABEL_VI],
  ['outcome', 'Kết quả cuối cuộc gọi', outcomes],
]
const round = (x: number) => Math.round(x * 100) / 100
export default function StudyPage() {
  const [source, setSource] = useState(''),
    [rater, setRater] = useState('')
  const [arm, select] = useState<Trial['arm']>('A')
  const [trial, setTrial] = useState<Trial | null>(null),
    [busy, wait] = useState(false),
    [ready, setReady] = useState(false)
  const [error, warn] = useState('')
  const audio = useRef<HTMLAudioElement>(null)
  const [start, begin] = useState<number | null>(null)
  const [anchor, mark] = useState<number | null>(null)
  const [playedHere, setPlayedHere] = useState(false)
  const first = useRef<number | null>(null),
    stopTime = useRef<number | null>(null)
  const [answers, answer] = useState<Record<string, string>>({})
  const [result, finish] = useState<null | { seconds: number; heardSeconds: number; json: string }>(null)
  const active = start !== null && !result
  const blocker = useBlocker(active)
  useEffect(() => {
    if (blocker.state === 'blocked') {
      if (confirm('Bỏ lượt đo đang chạy?')) blocker.proceed()
      else blocker.reset()
    }
  }, [blocker])
  useEffect(() => {
    if (!active) return
    const leave = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', leave)
    return () => window.removeEventListener('beforeunload', leave)
  }, [active])
  function reset() {
    audio.current?.pause()
    setTrial(null)
    setReady(false)
    setPlayedHere(false)
    mark(null)
    begin(null)
    finish(null)
    answer({})
    warn('')
    setSource('')
    first.current = null
    stopTime.current = null
  }
  async function load() {
    if (busy) return
    wait(true)
    warn('')
    try {
      const data = await requestJson<Trial>('/api/study/' + encodeURIComponent(source.trim()) + '?arm=' + arm)
      if (data.arm !== arm || !data.audio.startsWith('/api/calls/'))
        throw Error('Gói dữ liệu không khớp điều kiện đo.')
      setTrial(data)
    } catch (e) {
      warn(e instanceof Error ? e.message : 'Không thể nạp cuộc gọi.')
    } finally {
      wait(false)
    }
  }
  function playFrom(pos: number, end?: number) {
    const a = audio.current
    if (!a || !active) return
    a.currentTime = pos
    stopTime.current = end ?? null
    void a.play().catch(() => warn('Hãy dùng nút phát của trình nghe.'))
  }
  function checkPosition(a: HTMLAudioElement) {
    if (arm === 'A') setPlayedHere(!a.seeking && playbackAt(a.played, a.currentTime).canMark)
  }
  function complete() {
    const a = audio.current
    if (!a || !trial || start === null || anchor === null || !active || fields.some(([k]) => !answers[k])) return
    a.pause()
    const seconds = round((performance.now() - start) / 1000)
    const { heardSeconds, canMark } = playbackAt(a.played, anchor)
    if (arm === 'A' && !canMark) {
      mark(null)
      warn('Hãy phát đoạn ghi âm rồi chọn lại mốc dẫn chứng.')
      return
    }
    const row = {
      schema: 'isemotalk.trial.v1',
      callId: source.trim(),
      rater: rater.trim(),
      arm,
      provenance: trial.provenance,
      seconds,
      heardSeconds,
      duration: round(a.duration),
      firstMarkerSeconds: first.current,
      evidenceAt: anchor,
      answers,
    }
    finish({ seconds, heardSeconds, json: JSON.stringify(row, null, 2) })
  }
  function save() {
    if (!result) return
    const a = document.createElement('a')
    const href = URL.createObjectURL(new Blob([result.json], { type: 'application/json' }))
    a.href = href
    a.download = ['trial', rater.trim(), source.trim(), arm].join('-') + '.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(href), 1000)
  }
  const clips = trial ? clipPlan(trial.cues, trial.duration) : []
  return (
    <div className="is-study">
      <header>
        <span>
          <Timer size={16} /> ISEmoTalk · Đo thao tác
        </span>
        <h1>Thử nghiệm QA</h1>
        <p>
          Đánh giá cùng một bộ tiêu chí trong ba điều kiện. Kết quả chỉ tải về máy và tách riêng khỏi hồ sơ thẩm
          định.
        </p>
      </header>
      {error && (
        <p role="alert" className="text-amber-300">
          {error}
        </p>
      )}
      {!trial ? (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void load()
          }}
        >
          <h2>Chuẩn bị lượt đo</h2>
          <p>Dùng mã ẩn danh và điều kiện được phân trước. Mỗi người chỉ đánh giá một lần trên mỗi cuộc gọi.</p>
          <label>
            Mã người duyệt
            <input
              autoComplete="off"
              required
              disabled={busy}
              pattern="[A-Za-z0-9_]{1,24}"
              placeholder="R01"
              value={rater}
              onChange={(e) => setRater(e.target.value)}
            />
          </label>
          <label>
            Mã cuộc gọi
            <input
              autoComplete="off"
              required
              disabled={busy}
              pattern="[A-Za-z0-9_\-]{1,80}"
              placeholder="CALL-0001"
              value={source}
              onChange={(e) => setSource(e.target.value)}
            />
          </label>
          <label>
            Điều kiện
            <select
              aria-label="Điều kiện"
              value={arm}
              disabled={busy}
              onChange={(e) => select(e.target.value as Trial['arm'])}
            >
              {Object.entries(arms).map(([k, label]) => (
                <option key={k} value={k}>
                  {k} · {label}
                </option>
              ))}
            </select>
          </label>
          <button className="study-action" disabled={busy}>
            {busy ? 'Đang chuẩn bị…' : 'Chuẩn bị'}
          </button>
        </form>
      ) : result ? (
        <section>
          <h2>Đã kết thúc lượt đo</h2>
          <p>
            {result.seconds} giây thao tác · đã phát {result.heardSeconds} giây ghi âm khác nhau. Tải kết quả
            trước khi chuyển lượt.
          </p>
          <button className="study-action" onClick={save}>
            <Download size={15} /> Tải kết quả JSON
          </button>
          <button
            onClick={() => {
              if (confirm('Đã lưu kết quả? Xóa lượt đo khỏi trình duyệt?')) reset()
            }}
          >
            Lượt tiếp theo
          </button>
        </section>
      ) : (
        <>
          <section>
            <h2>
              {arm} · {arms[arm]}
            </h2>
            {trial.provenance !== 'real' && (
              <p className="text-amber-200">
                {trial.provenance === 'mock'
                  ? 'Dữ liệu mô phỏng. Chỉ dùng để diễn tập.'
                  : 'Nguồn nhập hoặc chưa xác minh. Phân tích riêng.'}
              </p>
            )}
            <audio
              aria-label="Bản ghi thử nghiệm"
              controlsList="nodownload"
              controls={active}
              ref={audio}
              src={trial.audio}
              preload="metadata"
              onLoadedMetadata={(e) =>
                setReady(Number.isFinite(e.currentTarget.duration) && e.currentTarget.duration > 0)
              }
              onError={() => warn('Không đọc được bản ghi. Hủy lượt này và kiểm tra tệp.')}
              onSeeking={() => setPlayedHere(false)}
              onSeeked={(e) => checkPosition(e.currentTarget)}
              onEnded={(e) => checkPosition(e.currentTarget)}
              onTimeUpdate={(e) => {
                const a = e.currentTarget
                checkPosition(a)
                if (stopTime.current !== null && a.currentTime >= stopTime.current) {
                  const end = stopTime.current
                  stopTime.current = null
                  a.pause()
                  a.currentTime = end
                }
              }}
              onPause={(e) => {
                checkPosition(e.currentTarget)
                stopTime.current = null
              }}
            />
            {!active ? (
              <>
                <p>
                  Thời gian tính từ lúc bấm bắt đầu đến khi nộp, kể cả thời gian dừng và chuyển tab. Chọn một mốc
                  làm căn cứ và hoàn tất bảy mục.
                </p>
                <button className="study-action" disabled={!ready} onClick={() => begin(performance.now())}>
                  Bắt đầu đo
                </button>
              </>
            ) : (
              <>
                {arm === 'A' && !playedHere && (
                  <p>Phát đoạn ghi âm tại vị trí này để chọn mốc dẫn chứng.</p>
                )}
                <button
                  className="study-action"
                  disabled={arm === 'A' && !playedHere}
                  onClick={() => {
                    const a = audio.current
                    if (a && start !== null) {
                      if (arm === 'A' && (a.seeking || !playbackAt(a.played, a.currentTime).canMark)) {
                        setPlayedHere(false)
                        return
                      }
                      warn('')
                      first.current ??= round((performance.now() - start) / 1000)
                      mark(round(a.currentTime))
                    }
                  }}
                >
                  <Bookmark size={15} /> Chọn mốc hiện tại
                </button>
                {anchor !== null && <button onClick={() => playFrom(anchor)}>Dẫn chứng {clock(anchor)}</button>}
              </>
            )}
            <button
              onClick={() => {
                if (!active || confirm('Bỏ lượt đo chưa nộp?')) reset()
              }}
            >
              Hủy lượt
            </button>
          </section>
          {active && (
            <div className="study-grid">
              <section>
                {arm === 'C' && (
                  <>
                    <h2>Đoạn gợi ý</h2>
                    {!clips.length && <p>Chưa có đoạn gợi ý.</p>}
                    {clips.map((c) => (
                      <button key={c.start} onClick={() => playFrom(c.start, c.end)}>
                        <Play size={12} />
                        {clock(c.start)} – {clock(c.end)}
                      </button>
                    ))}
                  </>
                )}
                {arm !== 'A' ? (
                  <>
                    <h2>Lời thoại</h2>
                    {trial.turns.map((t) => (
                      <button className="study-turn" key={t.id} onClick={() => playFrom(t.start)}>
                        <span>
                          {clock(t.start)} ·{' '}
                          {{ agent: 'Nhân viên', customer: 'Khách hàng', unknown: 'Chưa rõ vai' }[t.speaker]}
                          <b>{trial.cues.find((c) => c.id === t.id)?.reason}</b>
                        </span>
                        {t.text || '…'}
                      </button>
                    ))}
                  </>
                ) : (
                  <>
                    <h2>Nghe thủ công</h2>
                    <p>Sử dụng thanh phát để tìm mốc làm căn cứ.</p>
                  </>
                )}
              </section>
              <section>
                <h2>Đánh giá độc lập</h2>
                {fields.map(([k, label, opts]) => (
                  <label key={k}>
                    {label}
                    <select
                      value={answers[k] ?? ''}
                      onChange={(e) => answer({ ...answers, [k]: e.target.value })}
                    >
                      <option value="">Chọn…</option>
                      {Object.entries(opts)
                        .filter(([v]) => v !== 'unassessed')
                        .map(([v, name]) => (
                          <option value={v} key={v}>
                            {name}
                          </option>
                        ))}
                    </select>
                  </label>
                ))}
                <button
                  className="study-action"
                  onClick={complete}
                  disabled={anchor === null || fields.some(([k]) => !answers[k])}
                >
                  Nộp và dừng đo
                </button>
              </section>
            </div>
          )}
        </>
      )}
    </div>
  )
}
