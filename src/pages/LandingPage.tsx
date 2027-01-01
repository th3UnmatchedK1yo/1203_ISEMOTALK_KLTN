import { ToneDemo, LiveIntro } from './ToneDemo'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  AudioLines,
  Check,
  Pause,
  Play,
  RotateCcw,
} from 'lucide-react'
import '@fontsource-variable/playfair-display/wght-italic.css'
import { demo } from '@/lib/studyExample'
import { clock } from '../../shared/workflow'
import { cuePlans, withinBudget } from '../../shared/study'
import { CallStory } from './CallStory'
import './product.css'

const chapters = [
  ['workflow', 'Lời thoại'],
  ['example', 'Gợi ý'],
  ['verdict', 'Phiếu QA'],
  ['measure', 'So sánh'],
  ['tone', 'Nghe thử'],
  ['assist', 'Live'],
] as const
const [issue, delay, reply, promise] = demo.turns
const plans = cuePlans(demo.cues, demo.duration)
const modes = ['C', 'D'] as const

// A decorative signal, independent of the sample's timeline. No audio is synthesized or loaded.
function Signal() {
  return (
    <svg className="story-signal" viewBox="0 0 600 70" aria-hidden="true">
      <defs>
        <linearGradient id="call-light" gradientUnits="userSpaceOnUse" x1="0" x2="600">
          <stop stopColor="#97fff2" stopOpacity="0" />
          <stop offset=".28" stopColor="#97fff2" />
          <stop offset=".68" stopColor="#ffcc97" />
          <stop offset="1" stopColor="#ffaf82" stopOpacity="0" />
        </linearGradient>
      </defs>
      <g stroke="url(#call-light)" strokeLinecap="round" strokeWidth="2.4">
        {Array.from({ length: 119 }, (_, i) => {
          const peak =
            26 * Math.exp(-((i - 39) ** 2) / 104) +
            14 * Math.exp(-((i - 53) ** 2) / 32) +
            25 * Math.exp(-((i - 76) ** 2) / 78)
          const amp =
            1 +
            peak * (0.65 + 0.35 * Math.sin(i * 51)) +
            2 * (1 + Math.sin(i * 99)) * Math.sin((Math.PI * i) / 118)
          return (
            <path
              key={i}
              d={'M' + (5 + i * 5) + ' ' + (35 - amp) + 'l.1 ' + 2 * amp}
              style={{ animationDelay: -(i % 17) * 0.085 + 's' }}
            />
          )
        })}
      </g>
    </svg>
  )
}

function Transcript() {
  const [turn, select] = useState(issue)
  const notes = new Map([
    [issue, 'Khách báo bị trừ tiền hai lần. Cần đối chiếu giao dịch để xác minh.'],
    [delay, 'Nhân viên đề nghị lùi thời hạn xử lý. Hãy xem khách phản hồi thế nào.'],
    [reply, 'Khách đáp lại lời hẹn. Chỉ đọc câu này chưa đủ để biết khách có hài lòng hay không.'],
    [promise, 'Nhân viên cam kết gọi lại. Chưa có xác nhận hoàn tiền.'],
  ])
  return (
    <div className="story-panel story-chat">
      <div className="story-caption">
        <span>Trích đoạn hội thoại</span>{' '}
        <span>
          {clock(turn.start)} / {clock(demo.duration)}
        </span>
      </div>
      <div className="story-track" aria-hidden="true">
        {demo.turns.map((t) => (
          <i
            key={t.id}
            className={t.speaker}
            style={{
              left: (t.start / demo.duration) * 100 + '%',
              width: ((t.end - t.start) / demo.duration) * 100 + '%',
            }}
          />
        ))}
        <b style={{ left: (turn.start / demo.duration) * 100 + '%' }} />
      </div>
      {demo.turns.map((t) => (
        <button
          key={t.id}
          type="button"
          className={'story-turn ' + t.speaker}
          aria-pressed={t === turn}
          onClick={() => select(t)}
        >
          <span>{clock(t.start)}</span>
          <span>
            <small>{t.speaker === 'agent' ? 'Nhân viên' : 'Khách hàng'}</small>
            {t.text}
          </span>
        </button>
      ))}
      <p className="story-note" aria-live="polite">
        {notes.get(turn)}
      </p>
    </div>
  )
}

function CueSwitch() {
  const [combined, setCombined] = useState(true)
  const cues = demo.cues.filter((c) => combined || c.source === 'text')
  return (
    <div className="story-focus">
      <div role="group" aria-label="Chọn phương pháp" className="story-options">
        {modes.map((mode) => (
          <button
            key={mode}
            aria-pressed={combined === (mode === 'D')}
            onClick={() => setCombined(mode === 'D')}
          >
            {combined === (mode === 'D') && <Check size={15} />}
            {mode === 'D' ? 'Thêm cảm xúc' : 'Chỉ từ khóa'}
          </button>
        ))}
      </div>
      <div className="story-moments" aria-label="Các mốc được gợi ý">
        {demo.turns
          .filter((t) => t !== delay)
          .map((t) => (
            <span key={t.id} className={cues.find((c) => c.id === t.id)?.source}>
              {clock(t.start)}
              <small>{cues.some((c) => c.id === t.id) ? 'Có gợi ý' : 'Bỏ qua'}</small>
            </span>
          ))}
      </div>
      <blockquote>“{reply.text}”</blockquote>
      <div className="sample-note" aria-live="polite">
        <strong>{combined ? 'Giả định giọng khách thay đổi' : 'Không khớp từ khóa'}</strong>
        <p>
          {combined
            ? 'Giọng khách có thể trở nên khó chịu ở giây 24. Nên nghe lại cả lời hẹn trước đó.'
            : 'Câu trả lời không chứa từ khóa khiếu nại. Thử bật “Thêm cảm xúc” để xem mốc nào xuất hiện.'}
        </p>
      </div>
    </div>
  )
}

function Decision() {
  const [answer, choose] = useState<'done' | 'pending' | null>(null)
  return (
    <div className="story-panel story-sheet">
      <div className="story-caption">
        <span>Phiếu QA mẫu</span>
        <span>{clock(promise.start)} · Nhân viên</span>
      </div>
      <blockquote>“{promise.text}”</blockquote>
      <fieldset>
        <legend>Kết quả cuối cuộc gọi</legend>
        <button aria-pressed={answer === 'done'} onClick={() => choose('done')}>
          Đã hoàn tiền
        </button>
        <button aria-pressed={answer === 'pending'} onClick={() => choose('pending')}>
          Đang chờ xử lý
        </button>
      </fieldset>
      <div aria-live="polite" className="story-note">
        {answer === 'pending' ? (
          <>
            <b>Đúng với lời hẹn lúc 00:32.</b> Ghi việc cần theo dõi là gọi lại trước 10 giờ sáng mai để cập
            nhật kết quả đối soát.
          </>
        ) : answer === 'done' ? (
          <>
            <b>Chưa có bằng chứng hoàn tiền.</b> Nhân viên mới hẹn gọi lại. Hãy xem lại mốc 00:32 và chọn lần
            nữa.
          </>
        ) : (
          'Thử chọn một kết quả. Câu trả lời này chỉ hiển thị trên máy bạn.'
        )}
      </div>
    </div>
  )
}

function Budget() {
  const [seconds, change] = useState(10)
  return (
    <div className="story-panel story-cost">
      <label htmlFor="listen-budget">
        Thời gian nghe mỗi cách <b>{seconds} giây</b>
      </label>
      <input
        type="range"
        min={1}
        max={17}
        id="listen-budget"
        value={seconds}
        aria-valuetext={seconds + ' giây'}
        onChange={(e) => change(Number(e.target.value))}
      />
      {modes.map((mode) => {
        const spans = withinBudget(plans[mode], seconds)
        return (
          <div key={mode} className="story-method">
            <strong>{mode === 'C' ? 'C · Chỉ từ khóa' : 'D · Thêm cảm xúc'}</strong>
            <div className="story-track" aria-hidden="true">
              {plans[mode].map((t) => (
                <i
                  key={t.start}
                  style={{
                    left: (t.start / demo.duration) * 100 + '%',
                    width: ((t.end - t.start) / demo.duration) * 100 + '%',
                  }}
                />
              ))}
              {spans.map((t) => (
                <i
                  key={'span' + t.start}
                  className={t.start === reply.start - 1 ? 'customer' : 'agent'}
                  style={{
                    left: (t.start / demo.duration) * 100 + '%',
                    width: ((t.end - t.start) / demo.duration) * 100 + '%',
                  }}
                />
              ))}
            </div>
            <span>{spans.map((s) => clock(s.start) + '–' + clock(s.end)).join('　')}</span>
          </div>
        )
      })}
      <p className="story-note" aria-live="polite">
        {seconds <= 6
          ? 'Cả hai cách bắt đầu từ phản ánh bị trừ tiền hai lần. Tăng thời gian để xem phần tiếp theo.'
          : seconds <= 11
            ? 'C chuyển sang lời hẹn gọi lại. D dành phần thời gian này cho câu trả lời của khách nên chưa đến lời hẹn.'
            : seconds < 17
              ? 'D đã đến đoạn lời hẹn nhưng vẫn thiếu phần cuối đoạn gợi ý. C đã hết các đoạn cần nghe.'
              : 'D bao gồm cả ba đoạn. Để nghe hết, D cần thêm 5 giây so với C.'}
      </p>
    </div>
  )
}

function Progress() {
  const [current, set] = useState<string>('workflow')
  useEffect(() => {
    const items = chapters.map(([id]) => document.getElementById(id)!)
    if (!('IntersectionObserver' in window)) return
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) if (entry.isIntersecting) set(entry.target.id)
      },
      { rootMargin: '-38% 0px -45% 0px' },
    )
    items.forEach((el) => observer.observe(el))
    return () => observer.disconnect()
  }, [])
  return (
    <nav className="story-steps" aria-label="Quy trình QA">
      {chapters.map(([id, name], i) => (
        <a href={'#' + id} key={id} aria-current={current === id ? 'step' : undefined}>
          <span>0{i + 1}</span>
          {name}
        </a>
      ))}
    </nav>
  )
}

export function LandingPage({
  signedIn = false,
  offline = false,
}: {
  signedIn?: boolean
  offline?: boolean
}) {
  const [paused, pause] = useState(false)
  const entry = signedIn ? '/calls' : '/login'
  useEffect(() => {
    // Direct links to an example can arrive before the React mount.
    const id = window.location.hash.slice(1)
    if (chapters.some(([key]) => key === id))
      document.getElementById(id)?.scrollIntoView({ behavior: 'instant' })
    else if (!id) window.scrollTo({ top: 0, behavior: 'instant' })
  }, [])
  return (
    <main className={'isemo-home' + (paused ? ' is-still' : '')} id="home">
      <div className="story-hero">
        <div className="river-lights" aria-hidden="true">
          {[12, 22, 28, 32, 38, 52, 58, 65, 70, 82, 86].map((x, i) => (
            <i
              key={x}
              style={{ left: x + '%', bottom: ((i * 23) % 83) + '%', animationDelay: -i * 0.74 + 's' }}
            />
          ))}
        </div>
        <header>
          <a href="#home" className="story-logo">
            <AudioLines aria-hidden="true" size={28} />
            ISEmoTalk
          </a>
          <a className="story-jump" href="#workflow">
            Quy trình QA
          </a>
          <a className="story-jump" href="#tone">
            Nghe thử
          </a>
          <Link className="story-door" to={entry}>
            {signedIn ? 'Vào Studio' : offline ? 'Thử Studio' : 'Đăng nhập'}
            <ArrowUpRight size={16} />
          </Link>
        </header>
        <div className="story-pitch">
          <div className="story-kicker">Phân tích cảm xúc cuộc gọi</div>
          <h1>
            “Ừ, vậy cũng được.” <em>Khách đã hài lòng?</em>
          </h1>
          <p>Thử làm chuyên viên QA trong một cuộc gọi khiếu nại. Tìm lời hẹn và chọn kết luận có căn cứ.</p>
          <div className="story-actions">
            <a className="story-start" href="#workflow">
              Thử thẩm định <ArrowDown size={18} />
            </a>
            <CallStory paused={paused} />
          </div>
          <Signal />
        </div>
        <div className="story-bottom">
          <button type="button" onClick={() => pause(!paused)}>
            {paused ? <Play size={15} /> : <Pause size={15} />}
            {paused ? 'Bật chuyển động' : 'Dừng chuyển động'}
          </button>
          <a href="#example">
            Đến mốc 00:24 <ArrowDown size={14} />
          </a>
        </div>
      </div>
      <div className="story-sequence">
        <Progress />
        <section id="workflow" tabIndex={-1}>
          <div className="story-copy">
            <div className="story-kicker">01 · Tình huống minh họa</div>
            <h2>
              Một đơn hàng,
              <br />
              <em>hai lần trừ tiền.</em>
            </h2>
            <p>
              Khách gọi hỏi về một giao dịch. Chọn từng câu để xem ai nói gì và chuyện gì còn cần xác minh.
            </p>
            <small>
              Hội thoại hư cấu, chỉ có văn bản. Không sử dụng dữ liệu cuộc gọi thật hoặc kết quả dự đoán.
            </small>
          </div>
          <Transcript />
          <a href="#example" className="story-next">
            Xem gợi ý ở giây 24 <ArrowDown size={15} />
          </a>
        </section>
        <section id="example" tabIndex={-1}>
          <div className="story-copy">
            <div className="story-kicker">02 · Gợi ý nghe lại</div>
            <h2>
              Đồng ý hay
              <br />
              <em>miễn cưỡng?</em>
            </h2>
            <p>
              Đọc câu trả lời sau khi nhân viên đề nghị đợi đến tuần sau. Đổi giữa hai cách để xem vì sao giây
              24 đáng chú ý.
            </p>
            <small>Chuyên viên QA vẫn cần nghe giọng thật và xem ngữ cảnh trước khi đánh giá cảm xúc.</small>
          </div>
          <CueSwitch />
          <a href="#verdict" className="story-next">
            Thử chốt phiếu QA <ArrowDown size={15} />
          </a>
        </section>
        <section id="verdict" tabIndex={-1}>
          <div className="story-copy">
            <div className="story-kicker">03 · Phiếu thẩm định</div>
            <h2>
              Tiền đã về
              <br />
              <em>tài khoản chưa?</em>
            </h2>
            <p>
              Khách có thể đã đồng ý chờ. Để ghi kết quả xử lý, hãy xem điều nhân viên thực sự cam kết ở giây
              32.
            </p>
          </div>
          <Decision />
          <a href="#measure" className="story-next">
            So sánh thời gian nghe <ArrowDown size={15} />
          </a>
        </section>
        <section id="measure" tabIndex={-1}>
          <div className="story-copy">
            <div className="story-kicker">04 · So sánh hai cách</div>
            <h2>
              Thêm gợi ý,
              <br />
              <em>liệu có tốt hơn?</em>
            </h2>
            <p>
              Thử dành 10 giây cho mỗi cách. Nếu nghe theo thứ tự, bạn có thể bỏ lỡ lời hẹn khi dành thời gian
              cho cảm xúc.
            </p>
            <small>
              Đây là mô phỏng, mỗi đoạn có thêm một giây ở hai đầu. Muốn biết QA tìm đúng hơn hay không, cần
              đối chiếu với đáp án độc lập.
            </small>
          </div>
          <Budget />
          <a className="story-next" href="#tone">
            Thử nghe hai ngữ điệu <ArrowDown size={15} />
          </a>
        </section>
        <section id="tone" tabIndex={-1}>
          <div className="story-copy">
            <div className="story-kicker">05 · Đổi ngữ điệu</div>
            <h2>
              Cùng lời nói,
              <br />
              <em>cùng cảm xúc?</em>
            </h2>
            <p>Nghe từng giọng, chọn cách hiểu rồi đối chiếu với kết quả của mô hình.</p>
            <small>
              Hai cách đọc do eSpeak NG tổng hợp. Không có nhãn cảm xúc chuẩn. Khách truy cập chỉ xem kết quả
              đã tính sẵn.
            </small>
          </div>
          <ToneDemo />
          <a className="story-next" href="#assist">
            Thử hỗ trợ khi đang gọi <ArrowDown size={15} />
          </a>
        </section>
        <section id="assist" tabIndex={-1}>
          <div className="story-copy">
            <div className="story-kicker">06 · Hỗ trợ trực tiếp</div>
            <h2>
              Khi khách
              <br />
              <em>vẫn ở đầu dây.</em>
            </h2>
            <p>Chuyển giữa hai lượt để xem gợi ý thay đổi theo lời thoại vừa xuất hiện.</p>
            <small>
              Ví dụ này dùng quy tắc Live trên lời thoại dựng sẵn. Trong Studio, nhân viên có thể thử WAV,
              micro hoặc kết nối hai trình duyệt.
            </small>
          </div>
          <LiveIntro signedIn={signedIn} />
          <a className="story-next" href="#workflow">
            <RotateCcw size={15} /> Xem lại các bước
          </a>
        </section>
      </div>
      {import.meta.env.VITE_ISEMO_INTRO_VIDEO === '1' && (
        <video
          controls
          playsInline
          preload="none"
          src="/intro-demo.webm"
          aria-label="Video giới thiệu ISEmoTalk"
        />
      )}
      <footer>
        <a href="#home">
          <ArrowUp size={16} />
          Đầu trang
        </a>
        <Link to={entry} className="story-start">
          {signedIn ? 'Trở về Studio' : 'Vào không gian QA'} <ArrowRight size={17} />
        </Link>
      </footer>
    </main>
  )
}
