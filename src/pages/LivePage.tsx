import { useEffect, useRef, useState } from 'react'
import {
  Headphones,
  PhoneCall,
  Mic,
  MicOff,
  AudioLines,
  ArrowRight,
  FileAudio,
  PhoneOff,
  Radio,
  Copy,
  Download,
  CheckCircle2,
  Clock3,
  Bookmark,
  ChevronRight,
} from 'lucide-react'
import { useAuth } from '@/components/auth/AuthProvider'
import { LiveSession, type Sample, type LiveMode, type Side } from '@/lib/live'
import { actions, suggest, ratings, type Rating, quantile } from '../../shared/assist'
import { clock } from '../../shared/workflow'
import './live.css'

const modes = [
  ['replay', FileAudio, 'Phát lại 1×', 'Gửi từng đoạn WAV theo thời gian phát'],
  ['mic', Mic, 'Một micro', 'Nghe trực tiếp, không gán vai'],
  ['host', Headphones, 'Nhân viên', 'Mở phòng và xem gợi ý'],
  ['join', PhoneCall, 'Khách hàng', 'Dùng mã từ máy nhân viên'],
] as const
const human = { customer: 'Khách hàng', agent: 'Nhân viên', unknown: 'Chưa rõ vai' }
const labels = { neutral: 'Bình thường', happy: 'Vui', sad: 'Buồn', angry: 'Tức giận', unclear: 'Chưa rõ' }
type Answer = keyof typeof labels
type State = {
  sessionId: string
  roleSource: Side | 'track'
  status: string
  joined: boolean
  stopped: boolean
  code: string
  elapsed: number
  busy: boolean
  dropped: number
  skips: number
  message: string
  turns: Sample[]
  delays: number[]
  levels: number[]
}
function initial(): State {
  return {
    sessionId: '',
    roleSource: 'unknown',
    status: 'Chưa mở phiên',
    joined: false,
    stopped: false,
    code: '',
    elapsed: 0,
    busy: false,
    dropped: 0,
    skips: 0,
    message: '',
    turns: [],
    delays: [],
    levels: Array(56).fill(0),
  }
}
function delay(ms: number[], q: number) {
  const m = quantile(ms, q)
  return m === null ? '—' : (m / 1000).toFixed(2) + ' s'
}
export default function LivePage() {
  const admin = useAuth().user?.role === 'admin'
  const [mode, select] = useState<LiveMode>(admin ? 'replay' : 'join')
  const [side, channel] = useState<Side>('unknown')
  const [file, choose] = useState<File | null>(null)
  const [code, enter] = useState(''),
    [allowed, consent] = useState(false)
  const [state, set] = useState(initial),
    [muted, mute] = useState(false)
  const [copied, copy] = useState(false)
  const [rates, rate] = useState<Record<string, Rating>>({}),
    [gold, label] = useState<Record<string, Answer>>({})
  const [outcome, resolve] = useState('unknown')
  const [used, adopt] = useState<Record<string, boolean>>({})
  const [commitments, edit] = useState<Record<string, string>>({})
  const [confirmed, confirm] = useState<Record<string, boolean>>({})
  const [issue, note] = useState('')
  const [missed, miss] = useState<Record<string, boolean>>({})
  const session = useRef<LiveSession | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const running = !!session.current && !state.stopped
  useEffect(() => {
    function exit() {
      session.current?.stop()
    }
    window.addEventListener('pagehide', exit)
    return () => {
      window.removeEventListener('pagehide', exit)
      const s = session.current
      session.current = null
      s?.stop()
    }
  }, [])
  useEffect(() => {
    const el = list.current
    if (el) el.scrollTop = el.scrollHeight
  }, [state.turns.length])
  function launch() {
    if (running || !allowed) return
    if (!window.isSecureContext || !crypto.randomUUID) {
      set({ ...initial(), status: 'Cần trình duyệt hiện đại và HTTPS hoặc localhost.' })
      return
    }
    consent(false)
    resolve('unknown')
    adopt({})
    edit({})
    confirm({})
    note('')
    miss({})
    rate({})
    label({})
    copy(false)
    mute(false)
    set({
      ...initial(),
      sessionId: crypto.randomUUID(),
      roleSource: mode === 'host' ? 'track' : mode === 'mic' ? 'unknown' : side,
      status: 'Đang chuẩn bị…',
    })
    const s: LiveSession = new LiveSession((u) => {
      if (session.current !== s) return
      if (u.stopped) session.current = null
      set((prev) => ({
        ...prev,
        ...u,
        turns: u.turns ? [...prev.turns, ...u.turns] : prev.turns,
        delays: u.delays ? [...prev.delays, ...u.delays] : prev.delays,
        levels: u.level === undefined ? prev.levels : [...prev.levels.slice(1), u.level],
      }))
    })
    session.current = s
    void s.start(mode, code, file, side)
  }
  const ideas = suggest(state.turns),
    active = ideas.filter((t) => t.action !== 'review').reverse()
  const review = state.turns
    .filter((t) => t.decision === 'ABSTAIN')
    .sort((a, b) => Number(b.conflict) - Number(a.conflict) || a.start - b.start)
  const auto = state.turns.length - review.length
  const mock = state.turns.some((t) => t.mode === 'mock')
  const promises = ideas.filter((i) => i.action === 'promise')
  const issues = ideas.filter((i) => ['check', 'repeat', 'escalate', 'verify','confirm'].includes(i.action))
  const outcomes: Record<string, string> = {
    unknown: 'Chưa rõ',
    resolved: 'Đã giải quyết',
    pending: 'Đang chờ',
    unresolved: 'Chưa giải quyết',
  }
  const source = (id: string) => state.turns.find((t) => t.id === id)!.text
  function handoff() {
    const payload = {
      schema: 'isemotalk.handoff.v1',
      source: mock ? 'mock' : 'worker',
      sessionId: state.sessionId,
      issue: issue.trim() || null,
      outcome,
      incomplete: state.dropped + state.skips > 0,
      candidates: issues.map((i) => ({ at: i.at, reason: i.why, adopted: used[i.id] ?? null })),
      commitments: promises
        .filter((i) => confirmed[i.id])
        .map((i) => ({ at: i.at, detail: commitments[i.id] ?? source(i.id) })),
      unverified: promises.filter((i) => !confirmed[i.id]).map((i) => i.at),
      review: state.turns
        .filter((t) => t.decision === 'ABSTAIN' || missed[t.id])
        .map((t) => ({ at: t.start, end: t.end, missed: !!missed[t.id], conflict: t.conflict })),
    }
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }))
    a.download = 'handoff-private-' + Date.now() + '.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
  function exportLog() {
    const payload = {
      schema: 'isemotalk.assist.v1',
      policy: 'rules-v2',
      outcome,
      missed: state.turns.filter((t) => missed[t.id]).map((t) => t.id),
      mode,
      sessionId: state.sessionId,
      roleSource: state.roleSource,
      fixture: state.turns.length ? mock : null,
      seconds: state.elapsed,
      dropped: state.dropped,
      unfinished: state.skips,
      delayMs: state.delays,
      p50: quantile(state.delays, 0.5),
      p95: quantile(state.delays, 0.95),
      turns: state.turns.map((t) => ({
        id: t.id,
        at: t.start,
        end: t.end,
        speaker: t.speaker,
        decision: t.decision,
        conflict: t.conflict,
        disputed: !!t.disputed,
        predicted: t.emotion,
        confidence: t.confidence,
        human: gold[t.id] || null,
      })),
      actions: ideas.map(({ id, action, at, signal }) => ({
        id,
        action,
        at,
        signal,
        feedback: rates[id] ?? null,
        adopted: used[id] ?? null,
        confirmed: action === 'promise' ? (confirmed[id] ?? false) : null,
      })),
    }
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }))
    a.download = 'assist-' + Date.now() + '.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
  return (
    <div className="live">
      <header>
        <div>
          <small>
            <Radio size={15} /> STUDIO &nbsp; / &nbsp; PHIÊN THỬ
          </small>
          <h1>Hỗ trợ trực tiếp</h1>
        </div>
        <span className={running ? 'on' : ''}>
          <i />
          {running ? 'Đang mở phiên' : 'Chế độ thử nghiệm'}
        </span>
      </header>
      {!running && (
        <section className="lv-setup">
          <h2>{state.stopped ? 'Bắt đầu phiên mới' : 'Chọn cách kết nối'}</h2>
          <div className="lv-modes">
            {modes
              .filter(([k]) => admin || k === 'join')
              .map(([k, Icon, title, desc]) => (
                <button
                  key={k}
                  aria-pressed={mode === k}
                  onClick={() => {
                    select(k)
                    consent(false)
                    if (state.stopped) set(initial())
                  }}
                >
                  <Icon size={22} />
                  <b>{title}</b>
                  <small>{desc}</small>
                </button>
              ))}
          </div>
          {mode === 'replay' ? (
            <div className="lv-source">
              <label>
                <FileAudio size={18} />
                {file ? file.name : 'Chọn tệp WAV'}
                <input type="file" accept=".wav" onChange={(e) => choose(e.target.files?.[0] ?? null)} />
              </label>
              <select
                aria-label="Kênh nhân viên"
                value={side}
                onChange={(e) => channel(e.target.value as Side)}
              >
                <option value="unknown">Mono / Chưa rõ vai</option>
                <option value="left">Stereo · Nhân viên bên trái</option>
                <option value="right">Stereo · Nhân viên bên phải</option>
              </select>
              <small>Tối đa 9 phút · 60 MB</small>
              {(['a', 'b'] as const).map((key) => (
                <button
                  key={key}
                  onClick={async () => {
                    consent(false)
                    try {
                      const name = 'tone-' + key + '.wav'
                      const res = await fetch('/' + name)
                      if (!res.ok) throw Error()
                      choose(new File([await res.blob()], name, { type: 'audio/wav' }))
                      channel('unknown')
                    } catch {
                      set((prev) => ({ ...prev, message: 'Không nạp được mẫu.' }))
                    }
                  }}
                >
                  Mẫu giọng {key.toUpperCase()}
                </button>
              ))}
            </div>
          ) : mode === 'mic' ? (
            <p>
              Nghe qua micro máy này. Các lượt đều chưa rõ vai. Dùng để thử từ khóa và đo độ trễ khi không kết
              nối được hai máy.
            </p>
          ) : (
            <>
              {mode === 'join' && (
                <input
                  className="lv-code"
                  aria-label="Mã phòng"
                  placeholder="Nhập mã phòng"
                  value={code}
                  maxLength={16}
                  onChange={(e) => enter(e.target.value.trim().toLowerCase())}
                />
              )}
              <p>
                Dùng hai trình duyệt đã đăng nhập trên cùng mạng, có tai nghe và micro. Phòng WebRTC riêng tối
                đa 10 phút. Chỉ thử nội bộ, không kết nối tổng đài.
              </p>
            </>
          )}
          <div className="lv-source">
            <label className="lv-consent">
              <input type="checkbox" checked={allowed} onChange={(e) => consent(e.target.checked)} />
              <span>
                Tôi có quyền dùng âm thanh và đồng ý gửi từng đoạn cho worker phân tích. Hai bên đã biết về
                việc này.
              </span>
            </label>
            <button
              className="lv-primary"
              onClick={launch}
              disabled={
                !allowed || (mode === 'replay' && !file) || (mode === 'join' && !/^[0-9a-f]{16}$/.test(code))
              }
            >
              {mode === 'replay'
                ? 'Phát và phân tích'
                : mode === 'mic'
                  ? 'Bắt đầu nghe'
                  : mode === 'host'
                    ? 'Mở phòng'
                    : 'Tham gia'}{' '}
              <ArrowRight size={17} />
            </button>
          </div>
          {state.stopped && (
            <small>
              Đổi chế độ hoặc bắt đầu lại sẽ xóa phiên trước trên màn hình. Hãy xuất kết quả trước.
            </small>
          )}
        </section>
      )}
      <section className="lv-monitor">
        <div className="lv-now">
          <b>
            <i className={running ? 'on' : ''} />
            {state.status}
          </b>
          <span>
            <Clock3 size={15} />
            {clock(state.elapsed)}
          </span>
          {running && (
            <div>
              {mode !== 'replay' && (
                <button
                  aria-pressed={muted}
                  onClick={() => {
                    session.current?.mute(!muted)
                    mute(!muted)
                  }}
                >
                  {muted ? <MicOff size={16} /> : <Mic size={16} />}
                  {muted ? 'Bật mic' : 'Tắt mic'}
                </button>
              )}
              <button className="lv-stop" onClick={() => session.current?.stop()}>
                <PhoneOff size={16} />
                Kết thúc
              </button>
            </div>
          )}
          {state.stopped && mode !== 'join' && state.joined && (
            <button onClick={exportLog}>
              <Download size={16} />
              Xuất số đo
            </button>
          )}
        </div>
        {state.code && (
          <div className="lv-room">
            Mở /live trên máy khách và nhập mã{' '}
            <button
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(state.code)
                  copy(true)
                } catch {
                  copy(false)
                }
              }}
            >
              <strong>{state.code}</strong>
              <Copy size={16} />
              {copied ? 'Đã chép' : ''}
            </button>
          </div>
        )}
        {mode !== 'join' && (
          <>
            <div className="lv-wave" aria-hidden>
              {state.levels.map((v, i) => (
                <i
                  key={i}
                  style={{ height: Math.min(100, 6 + Math.sqrt(v) * 260) + '%', opacity: 0.32 + i / 84 }}
                />
              ))}
            </div>
            <div className="lv-stats">
              {[
                ['Tự chốt', auto + ' / ' + state.turns.length],
                ['Chờ QA', review.length],
                ['P50', delay(state.delays, 0.5)],
                ['P95', delay(state.delays, 0.95)],
                ['Đoạn bỏ / dở', state.dropped + ' / ' + state.skips],
              ].map(([name, value]) => (
                <div key={name}>
                  {name}
                  <b>{value}</b>
                </div>
              ))}
            </div>
            <small>
              Độ trễ từ cuối tín hiệu giọng trong mỗi đoạn đến khi nhận kết quả, gồm chờ và truyền.{' '}
              {state.delays.length} đoạn thành công.
            </small>
          </>
        )}
        {mock && <p role="alert">Worker mô phỏng. Không sử dụng làm số liệu mô hình thật.</p>}
        {state.message && <p role="alert">{state.message}</p>}
      </section>
      {mode !== 'join' && (
        <div className="lv-grid">
          <section>
            <h2>
              <AudioLines size={19} />
              Lời thoại <small>{state.busy ? 'Đang phân tích…' : state.turns.length + ' lượt'}</small>
            </h2>
            <div className="lv-list" ref={list}>
              {!state.turns.length && (
                <div className="lv-empty">
                  <AudioLines size={36} />
                  Lời thoại xuất hiện sau khi phát hiện giọng nói và nhận kết quả từng đoạn.
                </div>
              )}
              {state.turns.map((t) => (
                <article key={t.id}>
                  <small>
                    {clock(t.start)} · {human[t.speaker]}{' '}
                    <span>{t.decision === 'ABSTAIN' ? 'Chờ QA' : labels[t.emotion as Answer]}</span>
                  </small>
                  {t.text}
                  {state.stopped && (
                    <div>
                      <button
                        aria-pressed={!!missed[t.id]}
                        onClick={() => miss((old) => ({ ...old, [t.id]: !old[t.id] }))}
                      >
                        {missed[t.id] ? 'Đã đánh dấu bỏ sót' : 'Đánh dấu AI bỏ sót'}
                      </button>
                    </div>
                  )}
                </article>
              ))}
            </div>
          </section>
          <section>
            <h2>
              <CheckCircle2 size={19} />
              Gợi ý xử lý <small>{active.length} gợi ý</small>
            </h2>
            {active.length === 0 && (
              <div className="lv-empty">
                Chưa có căn cứ để nhắc. Hệ thống không suy ra cảm xúc khi AI từ chối chốt.
              </div>
            )}
            <div className="lv-list">
              {active.map((d) => (
                <article key={d.id} className="lv-idea">
                  <small>
                    {clock(d.at)} · {d.why}
                  </small>
                  <b>{actions[d.action][0]}</b>
                  {actions[d.action][1]}
                  {d.action === 'promise' && (
                    <label className="lv-edit">
                      Nội dung hẹn cần xác minh
                      <input
                        maxLength={500}
                        disabled={confirmed[d.id]}
                        value={commitments[d.id] ?? source(d.id)}
                        onChange={(e) => edit((old) => ({ ...old, [d.id]: e.target.value }))}
                      />
                      <button
                        aria-pressed={!!confirmed[d.id]}
                        disabled={!(commitments[d.id] ?? source(d.id)).trim()}
                        onClick={() => confirm((old) => ({ ...old, [d.id]: !old[d.id] }))}
                      >
                        {confirmed[d.id] ? 'Đã xác nhận · Sửa' : 'Xác nhận lời hẹn'}
                      </button>
                    </label>
                  )}
                  <div>
                    {[true, false].map((x) => (
                      <button
                        key={String(x)}
                        aria-pressed={used[d.id] === x}
                        onClick={() => adopt((old) => ({ ...old, [d.id]: x }))}
                      >
                        {x ? 'Đã áp dụng' : 'Bỏ qua'}
                      </button>
                    ))}
                  </div>
                  <div>
                    {(Object.keys(ratings) as Rating[]).map((k) => (
                      <button
                        key={k}
                        aria-pressed={rates[d.id] === k}
                        onClick={() => rate((old) => ({ ...old, [d.id]: k }))}
                      >
                        {ratings[k]}
                      </button>
                    ))}
                  </div>
                </article>
              ))}
            </div>
          </section>
        </div>
      )}
      {state.stopped && mode !== 'join' && state.turns.length > 0 && (
        <section className="lv-handoff">
          <h2>
            <Bookmark size={18} /> Bàn giao sau cuộc gọi
          </h2>
          <p>
            {issues.length} mốc vấn đề · {promises.filter((d) => confirmed[d.id]).length}/{promises.length}{' '}
            lời hẹn đã xác nhận · {review.length} lượt cần kiểm tra.
          </p>
          {issues.map((i) => (
            <p key={i.id}>
              {clock(i.at)} · {i.why} · {source(i.id)}
            </p>
          ))}
          {promises.map((i) => (
            <p key={i.id}>
              {clock(i.at)} · {confirmed[i.id] ? 'Đã xác nhận' : 'Cần xác nhận'} ·{' '}
              {commitments[i.id] ?? source(i.id)}
            </p>
          ))}
          <label className="lv-edit">
            Vấn đề đã kiểm tra
            <input
              maxLength={500}
              value={issue}
              onChange={(e) => note(e.target.value)}
              placeholder="Ghi nội dung cần theo dõi, tránh thông tin cá nhân"
            />
          </label>
          <div className="lv-source">
            <label>
              Kết quả do người duyệt xác nhận{' '}
              <select value={outcome} onChange={(e) => resolve(e.target.value)}>
                {Object.entries(outcomes).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <button onClick={handoff}>
              <Download size={15} /> Lưu phiếu riêng
            </button>
          </div>
          <small>
            Phiếu riêng chứa nội dung bạn ghi và lời hẹn đã xác nhận. Tệp số đo riêng biệt chỉ lưu mã, mốc và
            phản hồi.
          </small>
        </section>
      )}
      {state.stopped && mode !== 'join' && (
        <section>
          <h2>
            <Bookmark size={18} />
            Duyệt sau phiên
          </h2>
          <p>
            Ưu tiên lượt có bất đồng rồi đến lượt chưa đủ chắc chắn. Ghi nhận phản hồi kiểm tra, không dùng
            làm nhãn chuẩn hoặc tự động huấn luyện lại.
          </p>
          {review.map((t) => (
            <div className="lv-qa" key={t.id}>
              <div>
                <small>
                  {clock(t.start)} · {human[t.speaker]} · {t.conflict ? 'Bất đồng' : 'Chờ QA'}
                </small>
                {t.text}
              </div>
              <ChevronRight size={14} />
              <select
                aria-label={'Phản hồi ' + t.id}
                value={gold[t.id] ?? ''}
                onChange={(e) => label((old) => ({ ...old, [t.id]: e.target.value as Answer }))}
              >
                <option value="">Chưa duyệt</option>
                {Object.entries(labels).map(([v, title]) => (
                  <option key={v} value={v}>
                    {title}
                  </option>
                ))}
              </select>
            </div>
          ))}
          <small>
            Xuất số đo chỉ lưu mốc, trạng thái, nhãn và phản hồi. Không chứa âm thanh, lời thoại hay mã phòng.
          </small>
        </section>
      )}
    </div>
  )
}
