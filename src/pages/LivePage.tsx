import { watchPaint, liveSummary } from '@/lib/livePaint'
import {decisionPolicy,POLICY} from '../../shared/decisionPolicy'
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
  const paints = useRef(new Map<string, number>())
  useEffect(() => watchPaint(paints.current), [])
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
    paints.current.clear()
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
    .filter((t) => t.decision === 'ABSTAIN' && decisionPolicy(t).action!=='quiet')
    .sort((a, b) => Number(b.conflict) - Number(a.conflict) || a.start - b.start)
  const auto = state.turns.filter(t=>t.decision==='AUTO_ACCEPT').length
  const mock = state.turns.some((t) => t.mode === 'mock')
  function exportLog() {
    const cards = active.map(d => {
      const t = state.turns.find(x => x.id === d.id)!
      const paint = paints.current.get('assist-' + state.sessionId + '-' + d.id)
      return { id: d.id, cut: t.cut, feedback: rates[d.id] ?? null,
        paintMs: paint !== undefined && paint >= t.speechEndMs ? Math.round(paint - t.speechEndMs) : null }
    })
    const payload = {
      cards,
      liveBenchmark: liveSummary(cards, state.delays.length, state.dropped, state.skips),
      schema: 'isemotalk.assist.v1',
      policy: POLICY,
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
        policyAction: decisionPolicy(t).action,
        conformalSet:t.conformalSet,
        jsdCrossModal:t.jsdCrossModal,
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
                    <span>{t.decision === 'ABSTAIN' ? decisionPolicy(t).action==='quiet'?'Chưa kết luận': 'Chờ QA' : labels[t.emotion as Answer]}</span>
                  </small>
                  {t.text}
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
                  <b {...{ elementtiming: 'assist-' + state.sessionId + '-' + d.id }}>{actions[d.action][0]}</b>
                  {actions[d.action][1]}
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
                  {clock(t.start)} · {human[t.speaker]} · {t.conflict ? 'Bất đồng' : decisionPolicy(t).action==='risk_review'?'Xác minh rủi ro':'Chờ QA'}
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
