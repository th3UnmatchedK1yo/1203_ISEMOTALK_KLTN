import { useEffect, useRef, useState } from 'react'
import { useBlocker, Link } from 'react-router-dom'
import { z } from 'zod'
import { Timer, Bookmark, Download, Play } from 'lucide-react'
import { playbackAt } from '@/lib/studyPlayback'
import { clock } from '../../shared/workflow'
import './study.css'

const hash = z.string().regex(/^[a-f0-9]{64}$/)
const span = { id: z.string().min(1).max(128), start: z.number().nonnegative(), end: z.number().positive() }
const packet = z
  .object({
    schema: z.literal('isemotalk.session.v1'),
    study: hash,
    arm: z.enum(['C', 'D']),
    roleSource: z.enum(['worker', 'verified']),
    items: z
      .array(
        z.object({
          id: z.string().regex(/^OV-[a-f0-9]{16}$/),
          hash,
          duration: z.number().positive().max(601),
          turns: z
            .array(
              z.object({
                ...span,
                text: z.string().max(4096),
                speaker: z.enum(['customer', 'agent', 'unknown']),
              }),
            )
            .max(5000),
          cues: z
            .array(z.object({ ...span, reason: z.string().max(180), source: z.enum(['text', 'emotion']) }))
            .max(5000),
        }),
      )
      .min(2)
      .max(32),
  })
  .refine(
    (p) =>
      new Set(p.items.map((i) => i.id)).size === p.items.length &&
      new Set(p.items.map((i) => i.hash)).size === p.items.length &&
      p.items.every(
        (i) =>
          [...i.turns, ...i.cues].every((t) => t.end > t.start && t.end <= i.duration + 0.1) &&
          i.cues.every(
            (c) =>
              (p.arm === 'D' || c.source === 'text') &&
              i.turns.some((t) => t.id === c.id && t.start === c.start && t.end === c.end),
          ),
      ),
  )
type Plan = z.infer<typeof packet>
const limit = 1800
type Hit = { id: string; at: number; elapsed: number }
const now = () => ({ perf: performance.now(), time: Date.now() })
function elapsed(t: ReturnType<typeof now>) {
  return Math.max(performance.now() - t.perf, Date.now() - t.time) / 1000
}
export default function ShiftPage() {
  const [rater, name] = useState(''),
    [plan, load] = useState<Plan>(),
    [error, warn] = useState('')
  const [audio, choose] = useState<File[]>([]),
    [busy, wait] = useState(false)
  const [start, begin] = useState<ReturnType<typeof now>>(),
    [left, tick] = useState(limit)
  const [index, move] = useState(0),
    [hits, save] = useState<Hit[]>([]),
    [finished, finish] = useState<number>()
  const [url, setUrl] = useState('')
  const player = useRef<HTMLAudioElement>(null)
  const active = start !== undefined && finished === undefined
  const entry = plan?.items[index]
  const blocker = useBlocker(active)
  useEffect(() => {
    if (blocker.state === 'blocked') {
      if (confirm('Bỏ phiên đo và mất các mốc đã chọn?')) blocker.proceed()
      else blocker.reset()
    }
  }, [blocker])
  useEffect(() => {
    if (!active || !start) return
    const update = () => {
      const d = elapsed(start)
      tick(Math.max(0, Math.ceil(limit - d)))
      if (d >= limit) {
        player.current?.pause()
        finish(limit)
      }
    }
    const leave = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    const timer = window.setInterval(update, 200)
    window.addEventListener('beforeunload', leave)
    document.addEventListener('visibilitychange', update)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('beforeunload', leave)
      document.removeEventListener('visibilitychange', update)
    }
  }, [active, start])
  useEffect(() => {
    if (!active || !entry) return
    const u = URL.createObjectURL(audio[index])
    setUrl(u)
    return () => URL.revokeObjectURL(u)
  }, [active, audio, index, entry])
  async function prepare(file: File) {
    wait(true)
    warn('')
    load(undefined)
    choose([])
    try {
      if (file.size > 12000000) throw Error()
      load(packet.parse(JSON.parse(await file.text())))
    } catch {
      warn('Cần tệp session-C.json hoặc session-D.json hợp lệ của riêng bạn.')
    } finally {
      wait(false)
    }
  }
  async function verify(files: File[]) {
    if (!plan) return
    wait(true)
    warn('')
    choose([])
    try {
      const checked = []
      for (const i of plan.items) {
        const f = files.find((a) => a.name === i.id + '.wav')
        if (!f || f.size > 20000000) throw Error()
        const bytes = await crypto.subtle.digest('SHA-256', await f.arrayBuffer())
        if (Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, '0')).join('') !== i.hash)
          throw Error()
        checked.push(f)
      }
      choose(checked)
    } catch {
      warn('Thiếu WAV hoặc bản ghi không khớp với lịch. Chọn lại toàn bộ tệp trong thư mục audio.')
    } finally {
      wait(false)
    }
  }
  function play(at: number) {
    const a = player.current
    if (!a || !start || elapsed(start) >= limit) return
    a.currentTime = Math.max(0, at - 0.7)
    void a.play().catch(() => warn('Hãy phát bằng thanh nghe.'))
  }
  function mark() {
    const a = player.current
    if (!a || !entry || !start) return
    const at = a.currentTime,
      seconds = elapsed(start)
    if (seconds >= limit) return
    if (a.seeking || !playbackAt(a.played, at).canMark) {
      warn('Nghe đoạn cần làm bằng chứng rồi mới đánh dấu.')
      return
    }
    warn('')
    save((old) => [...old, { id: entry.id, at: Math.min(at, entry.duration), elapsed: seconds }])
  }
  function next() {
    if (!start || !plan) return
    const d = elapsed(start)
    player.current?.pause()
    warn('')
    if (d >= limit || index + 1 === plan.items.length) finish(Math.min(limit, d))
    else {
      setUrl('')
      move(index + 1)
    }
  }
  function download() {
    if (!plan || finished === undefined) return
    const record = {
      schema: 'isemotalk.shift.v1',
      study: plan.study,
      arm: plan.arm,
      rater,
      roleSource: plan.roleSource,
      seconds: finished,
      visited: index + 1,
      markers: hits,
    }
    const a = document.createElement('a')
    a.download = 'shift-' + rater + '.json'
    a.href = URL.createObjectURL(new Blob([JSON.stringify(record)], { type: 'application/json' }))
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
  return (
    <div className="is-study">
      <header>
        <span>
          <Timer size={18} /> THỰC NGHIỆM · PHIÊN 30 PHÚT
        </span>
        <h1>{active ? clock(left) + ' còn lại' : 'Tìm bằng chứng trong ca duyệt'}</h1>
        <p>
          Nghe và đánh dấu từng vấn đề đáng xử lý ngay lúc có bằng chứng. Đồng hồ chạy xuyên suốt, kể cả khi
          đọc, chuyển cuộc và rời tab. Các cuộc chưa nghe vẫn được tính khi chấm.
        </p>
      </header>
      {error && (
        <p role="alert" className="text-amber-200">
          {error}
        </p>
      )}
      {!start && (
        <section>
          <h2>Mỗi người nhận một lịch riêng</h2>
          <p>
            Cả hai nhóm dùng cùng tập WAV tổng hợp theo cùng thứ tự. Cần người khác lập đáp án trước. Tệp được
            xử lý ngay trên máy.
          </p>
          <label>
            Mã người duyệt
            <input
              placeholder="R01"
              maxLength={24}
              value={rater}
              onChange={(e) => name(e.target.value.trim())}
            />
          </label>
          <label>
            Lịch phiên
            <input
              type="file"
              disabled={busy}
              accept=".json"
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) void prepare(f)
                e.target.value = ''
              }}
            />
          </label>
          {plan && (
            <label>
              {plan.items.length} bản ghi · chọn cùng lúc các WAV
              <input
                type="file"
                multiple
                accept=".wav"
                disabled={busy}
                onChange={(e) => {
                  void verify(Array.from(e.target.files ?? []))
                  e.target.value = ''
                }}
              />
            </label>
          )}
          <button
            className="study-action"
            disabled={!plan || busy || audio.length !== plan.items.length || !/^\w{1,24}$/.test(rater)}
            onClick={() => begin(now())}
          >
            {busy ? 'Đang kiểm tra…' : 'Bắt đầu tính giờ'}
          </button>
          <Link to="/study" className="study-link">
            Đo từng cuộc
          </Link>
        </section>
      )}
      {active && entry && (
        <>
          <section>
            <h2>
              Cuộc {index + 1} / {plan!.items.length} · {hits.filter((h) => h.id === entry.id).length} mốc đã
              chọn
            </h2>
            {url && (
              <audio
                key={url}
                ref={player}
                controls
                src={url}
                onError={() => warn('Không phát được tệp. Báo người điều phối để loại phiên lỗi.')}
              />
            )}
            <button className="study-action" onClick={mark}>
              <Bookmark size={16} /> Đánh dấu lúc này
            </button>
            <button onClick={() => save(hits.slice(0, -1))} disabled={hits[hits.length-1]?.id !== entry.id}>
              Bỏ mốc cuối
            </button>
            <button onClick={next}>
              {index + 1 === plan!.items.length ? 'Hoàn tất tập cuộc gọi' : 'Chuyển cuộc'}
            </button>
          </section>
          <div className="study-grid">
            <section>
              <h2>Lời thoại</h2>
              {entry.turns.map((t) => (
                <button className="study-turn" key={t.id} onClick={() => play(t.start)}>
                  <span>
                    {clock(t.start)} ·{' '}
                    {{ customer: 'Khách', agent: 'Nhân viên', unknown: 'Chưa rõ vai' }[t.speaker]}
                  </span>
                  {t.text}
                </button>
              ))}
            </section>
            <section>
              <h2>Đoạn gợi ý</h2>
              {entry.cues.length === 0 && <p>Chưa có gợi ý cho cuộc này.</p>}
              {entry.cues.map((c) => (
                <button className="study-turn" key={c.id} onClick={() => play(c.start)}>
                  <Play size={15} />
                  {clock(c.start)} · {c.reason}
                </button>
              ))}
            </section>
          </div>
        </>
      )}
      {finished !== undefined && (
        <section>
          <h2>{finished === limit ? 'Hết 30 phút' : 'Đã hết danh sách trước 30 phút'}</h2>
          <p>
            {hits.length} mốc trong {clock(finished)}. Người điều phối sẽ đối chiếu với đáp án độc lập.
          </p>
          <button className="study-action" onClick={download}>
            <Download size={16} /> Tải kết quả ẩn nội dung
          </button>
        </section>
      )}
    </div>
  )
}
