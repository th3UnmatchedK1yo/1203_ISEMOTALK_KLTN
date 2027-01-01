import { usePreventPageReload } from '@/lib/pageImport'
import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { Link, useBlocker } from 'react-router-dom'
import { Timer, Play, Bookmark, Download } from 'lucide-react'
import { requestJson } from '@/lib/api'
import { playbackAt } from '@/lib/studyPlayback'
import { OP_STATUS_LABEL_VI, EMO_STATUS_LABEL_VI } from '@/lib/contract'
import { clock, clipPlan, outcomes, choices, STEPS } from '../../shared/workflow'
import './study.css'

import {
  arms,
  protocol,
  trialExposure,
  hundredth as round,
  type Trial,
  type StudyMarker,
} from '../../shared/study'

const timing = { id: z.string().min(1).max(80), start: z.number().nonnegative(), end: z.number().positive() }
const fixed = z.string().regex(/^[a-f0-9]{64}$/)
const localPacket = z.object({
  hash: fixed,
  snapshot: fixed,
  duration: z.number().positive().max(601),
  turns: z
    .array(
      z.object({ ...timing, text: z.string().max(4000), speaker: z.enum(['customer', 'agent', 'unknown']) }),
    )
    .max(5000),
  cues: z
    .array(z.object({ ...timing, source: z.enum(['text', 'emotion']), reason: z.string().max(200) }))
    .max(5000),
})
const assignment = z
  .object({
    schema: z.literal('isemotalk.plan.v3'),
    rater: z.string().regex(/^[A-Za-z0-9_]{1,24}$/),
    tasks: z
      .array(
        z.object({
          callId: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_-]{0,79}$/),
          arm: z.enum(['A', 'B', 'C', 'D']),
          local: localPacket.optional(),
        }),
      )
      .min(1)
      .max(10000),
  })
  .refine((p) => new Set(p.tasks.map((t) => t.callId)).size === p.tasks.length)
type Assignment = z.infer<typeof assignment>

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
  const [plan, setPlan] = useState<Assignment | null>(null)
  const files = useRef(new Map<string, File>())
  const [loaded, setLoaded] = useState(0)
  const [position, setPosition] = useState(0)
  function chooseTask(list: Assignment | null, index = 0) {
    if (!list) {
      files.current.clear()
      setLoaded(0)
    }
    setPlan(list)
    setPosition(index)
    setRater(list?.rater ?? '')
    setSource(list?.tasks[index]?.callId ?? '')
    select(list?.tasks[index]?.arm ?? 'A')
    warn('')
  }
  async function importPlan(file?: File) {
    if (!file || busy) return
    wait(true)
    try {
      if (file.size > 10_000_000) throw Error()
      chooseTask(assignment.parse(JSON.parse(await file.text())))
    } catch {
      warn('Cần lịch cá nhân plan-*.json v3 hợp lệ, tối đa 10 MB.')
    } finally {
      wait(false)
    }
  }
  const [trial, setTrial] = useState<Trial | null>(null),
    [busy, wait] = useState(false),
    [ready, setReady] = useState(false)
  const [error, warn] = useState('')
  const audio = useRef<HTMLAudioElement>(null)
  const [start, begin] = useState<number | null>(null)
  const [anchor, mark] = useState<number | null>(null)
  const [playedHere, setPlayedHere] = useState(false)
  const [noEvidence, setNoEvidence] = useState('')
  const [markerCount, setMarkerCount] = useState(0)
  const markers = useRef<StudyMarker[]>([]),
    stopTime = useRef<number | null>(null)
  const [answers, answer] = useState<Record<string, string>>({})
  const [result, finish] = useState<null | { seconds: number; heardSeconds: number; json: string }>(null)
  useEffect(
    () => () => {
      if (trial?.audio.startsWith('blob:')) URL.revokeObjectURL(trial.audio)
    },
    [trial],
  )
  const active = start !== null && !result
  usePreventPageReload(active)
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
    if (plan) chooseTask(plan, position + (result ? 1 : 0))
    else setSource('')
    markers.current = []
    setMarkerCount(0)
    setNoEvidence('')
    stopTime.current = null
  }
  async function load() {
    if (busy || (plan && !plan.tasks[position])) return
    wait(true)
    warn('')
    try {
      const local = plan?.tasks[position]?.local
      if (local) {
        const f = files.current.get(source + '.wav')
        if (!f || f.size > 20000000) throw Error('Chọn các tệp WAV trong thư mục audio của đợt này.')
        const sha = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await f.arrayBuffer())))
          .map((n) => n.toString(16).padStart(2, '0'))
          .join('')
        if (sha !== local.hash) throw Error('Bản ghi không khớp lịch cá nhân.')
        if (
          (arm === 'A' && local.turns.length) ||
          (['A', 'B'].includes(arm) && local.cues.length) ||
          (arm === 'C' && local.cues.some((c) => c.source !== 'text'))
        )
          throw Error('Gợi ý không khớp lịch.')
        setTrial({ ...local, protocol, arm, provenance: 'synthetic', audio: URL.createObjectURL(f) })
        return
      }
      const data = await requestJson<Trial>(
        '/api/study/' + encodeURIComponent(source.trim()) + '?v=3&arm=' + arm,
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
    if (
      !a ||
      !trial ||
      start === null ||
      (anchor === null && !noEvidence) ||
      !active ||
      fields.some(([k]) => !answers[k])
    )
      return
    a.pause()
    const seconds = round((performance.now() - start) / 1000)
    const { heardSeconds, canMark } = playbackAt(a.played, anchor ?? 0)
    if (anchor === null) {
      if (markers.current.length || heardSeconds <= 0) {
        warn('Cần nghe bản ghi trước khi nộp lượt không có bằng chứng.')
        return
      }
    } else if (!canMark) {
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
      firstMarkerSeconds: markers.current[0]?.elapsed ?? null,
      noEvidence: noEvidence || null,
      exposure: trialExposure(trial),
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
    <div className={active ? 'is-study measuring' : 'is-study'}>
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
            Mở báo cáo sau khi đo →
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
          <div className="study-plan">
            {plan ? (
              <>
                <span>
                  {plan.rater} ·{' '}
                  {position === plan.tasks.length
                    ? 'Đã đến cuối lịch'
                    : 'Lượt ' + (position + 1) + ' / ' + plan.tasks.length}
                </span>
                <select
                  aria-label="Vị trí trong lịch"
                  value={position}
                  disabled={busy}
                  onChange={(e) => chooseTask(plan, Number(e.target.value))}
                >
                  {plan.tasks.map((t, i) => (
                    <option key={t.callId} value={i}>
                      {i + 1} · {t.callId}
                    </option>
                  ))}
                  {position === plan.tasks.length && <option value={position}>Hoàn tất</option>}
                </select>
                <button type="button" disabled={busy} onClick={() => chooseTask(null)}>
                  Đóng lịch
                </button>
              </>
            ) : (
              <label>
                Mở lịch cá nhân (tùy chọn)
                <input
                  type="file"
                  accept=".json"
                  disabled={busy}
                  onChange={(e) => {
                    void importPlan(e.target.files?.[0])
                    e.target.value = ''
                  }}
                />
              </label>
            )}
          </div>
          {plan?.tasks[position]?.local && (
            <label>
              OneVoice · Chọn tất cả WAV trong thư mục audio ({loaded} tệp đã chọn)
              <input
                type="file"
                multiple
                accept=".wav"
                disabled={busy}
                onChange={(e) => {
                  files.current = new Map(Array.from(e.target.files ?? []).map((f) => [f.name, f]))
                  setLoaded(files.current.size)
                }}
              />
              <small>Giọng tổng hợp. Âm thanh chỉ mở tại máy này.</small>
            </label>
          )}
          {plan && position === plan.tasks.length ? (
            <p role="status">Hết lịch cá nhân. Kiểm tra các tệp đã tải trước khi đóng trang.</p>
          ) : (
            <>
              <div className={plan ? 'study-choices assigned' : 'study-choices'}>
                {Object.entries(arms).map(([code, label]) => (
                  <button
                    type="button"
                    key={code}
                    aria-pressed={arm === code}
                    disabled={busy || !!plan}
                    onClick={() => select(code as Trial['arm'])}
                  >
                    <strong>{code}</strong>
                    {label}
                  </button>
                ))}
              </div>
              <h2>Chuẩn bị lượt đo</h2>
              <p>
                Dùng mã ẩn danh và điều kiện được phân trước. Mỗi người chỉ đánh giá một lần trên mỗi cuộc
                gọi.
              </p>
              <fieldset disabled={busy || !!plan}>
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
                    pattern="[A-Za-z0-9_][A-Za-z0-9_\-]{0,79}"
                    placeholder="CALL-0001"
                    value={source}
                    onChange={(e) => setSource(e.target.value)}
                  />
                </label>
              </fieldset>
              <button className="study-action" disabled={busy || (!!plan && position === plan.tasks.length)}>
                {busy ? 'Đang chuẩn bị…' : 'Chuẩn bị'}
              </button>
            </>
          )}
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
                {trial.provenance === 'synthetic'
                  ? 'OneVoice · Giọng tổng hợp, đánh giá riêng.'
                  : trial.provenance === 'mock'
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
                  là dẫn chứng chính. Nếu đã nghe mà chưa xác định được mốc, chọn lý do bên dưới. Hoàn tất bảy
                  mục trước khi nộp.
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
                      setNoEvidence('')
                      setMarkerCount(markers.current.length)
                      mark(at)
                      warn('')
                    }
                  }}
                >
                  <Bookmark size={15} /> Chọn mốc hiện tại
                </button>
                {markerCount === 0 && (
                  <label className="study-absence">
                    Chưa tìm thấy bằng chứng?
                    <select
                      value={noEvidence}
                      onChange={(e) => {
                        setNoEvidence(e.target.value)
                        warn('')
                      }}
                    >
                      <option value="">Tôi sẽ đánh dấu mốc</option>
                      <option value="not_found">Đã nghe nhưng chưa tìm thấy</option>
                      <option value="unclear_role">Chưa xác định được người nói</option>
                      <option value="unclear_audio">Âm thanh không đủ rõ</option>
                    </select>
                    {noEvidence && (
                      <small>
                        Chọn mốc sẽ thay thế lý do này. Nếu chưa đủ căn cứ, chọn kết luận chưa rõ.
                      </small>
                    )}
                  </label>
                )}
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
                    {trial.turns.some((t) => t.speaker === 'unknown') && (
                      <p>
                        Với lượt chưa rõ vai, chỉ dùng từ khóa để định vị. Nghe trước khi xác định người nói.
                      </p>
                    )}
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
                  disabled={(anchor === null && !noEvidence) || fields.some(([k]) => !answers[k])}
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
