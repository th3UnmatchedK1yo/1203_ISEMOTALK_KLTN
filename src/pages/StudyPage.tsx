import { useEffect, useRef, useState } from 'react'
import { Link, useBlocker } from 'react-router-dom'
import { Timer, Play, Bookmark, Download } from 'lucide-react'
import { requestJson } from '@/lib/api'
import { playbackAt } from '@/lib/studyPlayback'
import { OP_STATUS_LABEL_VI, EMO_STATUS_LABEL_VI } from '@/lib/contract'
import { clock, clipPlan, outcomes, choices, STEPS } from '../../shared/workflow'
import './study.css'

import { arms, protocol, hundredth as round, type Trial, type StudyMarker } from '../../shared/study'

const fields: [string, string, Record<string, string>][] = [
  ...STEPS.map(([key, label]): [string, string, Record<string, string>] => [key, label, choices]),
  ['op', 'Quy trình nhân viên', OP_STATUS_LABEL_VI],
  ['emo', 'Cảm xúc khách hàng', EMO_STATUS_LABEL_VI],
  ['outcome', 'Kết quả cuối cuộc gọi', outcomes],
]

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
  const [markerCount, setMarkerCount] = useState(0)
  const markers = useRef<StudyMarker[]>([]),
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
    markers.current = []
    setMarkerCount(0)
    stopTime.current = null
  }
  async function load() {
    if (busy) return
    wait(true)
    warn('')
    try {
      const data = await requestJson<Trial>(
        '/api/study/' + encodeURIComponent(source.trim()) + '?v=2&arm=' + arm,
      )
      if (data.protocol !== protocol || data.arm !== arm || !data.audio.startsWith('/api/calls/'))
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
    setPlayedHere(!a.seeking && playbackAt(a.played, a.currentTime).canMark)
  }
  function complete() {
    const a = audio.current
    if (!a || !trial || start === null || anchor === null || !active || fields.some(([k]) => !answers[k]))
      return
    a.pause()
    const seconds = round((performance.now() - start) / 1000)
    const { heardSeconds, canMark } = playbackAt(a.played, anchor)
    if (!canMark) {
      mark(null)
      warn('Hãy phát đoạn ghi âm rồi chọn lại mốc dẫn chứng.')
      return
    }
    const row = {
      schema: protocol,
      snapshot: trial.snapshot,
      markers: markers.current,
      callId: source.trim(),
      rater: rater.trim(),
      arm,
      provenance: trial.provenance,
      seconds,
      heardSeconds,
      duration: round(a.duration),
      firstMarkerSeconds: markers.current[0].elapsed,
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
          Bốn điều kiện cùng dùng bản ghi gốc. Đo thời gian tìm dẫn chứng và bảy kết luận của người duyệt. Kết
          quả chỉ lưu khi bạn tải JSON.
        </p>
        {!trial && (
          <Link className="study-link" to="/compare">
            Xem đối chiếu C/D và báo cáo sau thử nghiệm →
          </Link>
        )}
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
          <div className="study-choices">
            {Object.entries(arms).map(([code, label]) => (
              <button
                type="button"
                key={code}
                aria-pressed={arm === code}
                disabled={busy}
                onClick={() => select(code as Trial['arm'])}
              >
                <strong>{code}</strong>
                {label}
              </button>
            ))}
          </div>
          <h2>Chuẩn bị lượt đo</h2>
          <p>
            Dùng mã ẩn danh và điều kiện được phân trước. Mỗi người chỉ đánh giá một lần trên mỗi cuộc gọi.
          </p>
          <fieldset disabled={busy}>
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
          </fieldset>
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
                  Thời gian tính cả lúc dừng và chuyển tab. Nghe rồi đánh dấu từng đoạn có giá trị. Mốc cuối
                  là dẫn chứng chính. Hoàn tất bảy mục trước khi nộp.
                </p>
                <button className="study-action" disabled={!ready} onClick={() => begin(performance.now())}>
                  Bắt đầu đo
                </button>
              </>
            ) : (
              <>
                {!playedHere && <p>Phát đoạn ghi âm tại vị trí này để chọn mốc dẫn chứng.</p>}
                <button
                  className="study-action"
                  disabled={!playedHere}
                  onClick={() => {
                    const a = audio.current
                    if (a && start !== null) {
                      if (a.seeking || !playbackAt(a.played, a.currentTime).canMark) {
                        setPlayedHere(false)
                        return
                      }
                      warn('')
                      const at = round(a.currentTime)
                      markers.current.push({
                        at,
                        elapsed: round((performance.now() - start) / 1000),
                        heard: playbackAt(a.played, at).heardSeconds,
                      })
                      setMarkerCount(markers.current.length)
                      mark(at)
                      warn('')
                    }
                  }}
                >
                  <Bookmark size={15} /> Chọn mốc hiện tại
                </button>
                {anchor !== null && (
                  <button onClick={() => playFrom(anchor)}>
                    Mốc chính {clock(anchor)} · {markerCount} lần đánh dấu
                  </button>
                )}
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
                {(arm === 'C' || arm === 'D') && (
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
