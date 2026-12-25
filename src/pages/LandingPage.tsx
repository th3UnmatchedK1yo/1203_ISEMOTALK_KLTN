import { memo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowDown, ArrowRight, ArrowUpRight, AudioLines, Pause, Play } from 'lucide-react'
import './product.css'

const scene = [
  [
    '00:04',
    'Khách hàng',
    'Tôi bị trừ tiền hai lần cho cùng một đơn hàng.',
    'Vấn đề của khách',
    'Có hai giao dịch cho cùng một đơn. Cần đối chiếu lại trước khi kết luận đã trừ tiền sai.',
  ],
  [
    '00:17',
    'Nhân viên',
    'Em đã gửi yêu cầu đối soát cho bộ phận thanh toán.',
    'Hành động của nhân viên',
    'Nhân viên cho biết đã gửi yêu cầu. Lượt này chưa xác nhận khách đã nhận lại tiền.',
  ],
  [
    '00:32',
    'Nhân viên',
    'Em sẽ gọi lại cho anh trước 10 giờ sáng mai.',
    'Việc cần theo dõi',
    'Ghi nhận cam kết gọi lại. Giữ trạng thái đang xử lý cho đến khi có kết quả đối soát.',
  ],
]
const process = [
  [
    '01',
    'Xác nhận vai',
    'Nghe lại bản ghi, kiểm tra kênh và sửa lời thoại. Nếu chưa phân biệt được ai đang nói, hãy giữ vai chưa xác định.',
  ],
  [
    '02',
    'Tìm dẫn chứng',
    'Chọn mốc thời gian từ lời thoại, từ khóa hoặc diễn biến cảm xúc. Nghe thêm phần trước và sau để hiểu ngữ cảnh.',
  ],
  [
    '03',
    'Chốt và theo dõi',
    'Đánh giá từng tiêu chí, tách cách xử lý của nhân viên khỏi cảm xúc khách hàng rồi ghi người phụ trách bước tiếp theo.',
  ],
]
export const Tide = memo(function Tide() {
  // Three independent families of splines. CSS only animates the parent transforms.
  return (
    <svg viewBox="0 0 1600 460" preserveAspectRatio="none" className="tide" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="ribbon">
          <stop stopColor="#6a9bff" />
          <stop offset=".16" stopColor="#54fff1" />
          <stop offset=".46" stopColor="#55b4f8" />
          <stop offset=".72" stopColor="#b09afa" />
          <stop offset="1" stopColor="#e8c2ff" />
        </linearGradient>
        <linearGradient id="iris">
          <stop stopColor="#728bff" />
          <stop offset=".26" stopColor="#65d6ff" />
          <stop offset=".56" stopColor="#d4d0ff" />
          <stop offset=".82" stopColor="#8e71ff" />
          <stop offset="1" stopColor="#90efff" />
        </linearGradient>
      </defs>
      {[0, 1, 2].map((k) => (
        <g key={k} stroke={k === 0 ? 'url(#ribbon)' : 'url(#iris)'}>
          {Array.from({ length: 38 }, (_, i) => {
            const t = i / 37
            const d =
              k === 0
                ? [
                    -100,
                    200 + 210 * t,
                    180,
                    55 - 65 * t,
                    265,
                    165 + 165 * t,
                    530,
                    250 + 55 * t,
                    890,
                    368 - 126 * t,
                    1130,
                    260 + 122 * t,
                    1370,
                    154 - 52 * t,
                    1540,
                    72 - 52 * t,
                    1630,
                    160 + 210 * t,
                    1750,
                    240,
                  ]
                : k === 1
                  ? [
                      -100,
                      135 + 44 * t,
                      130,
                      120 + 245 * t,
                      250,
                      390 - 50 * t,
                      590,
                      302 - 61 * t,
                      920,
                      232 - 55 * t,
                      1130,
                      331 + 104 * t,
                      1390,
                      253 - 30 * t,
                      1580,
                      197 - 91 * t,
                      1640,
                      176 - 24 * t,
                      1750,
                      221,
                    ]
                  : [
                      -100,
                      160 + 115 * t,
                      100,
                      470 - 100 * t,
                      370,
                      154 + 31 * t,
                      615,
                      234 + 108 * t,
                      935,
                      337 + 80 * t,
                      1150,
                      92 + 112 * t,
                      1410,
                      178 + 148 * t,
                      1590,
                      244 + 122 * t,
                      1660,
                      310 - 144 * t,
                      1750,
                      154,
                    ]
            return (
              <path
                key={i}
                d={'M' + d.slice(0, 2).map(Math.round).join(' ') + ' C' + d.slice(2).map(Math.round).join(' ')}
                strokeWidth={i === 0 ? 1.75 : 0.82}
                opacity={i === 0 ? 0.84 : (0.09 + 0.36 * (1 - t) ** 2) * (k === 0 ? 1 : 0.68)}
              />
            )
          })}
        </g>
      ))}
      <g fill="#ade9ff">
        {Array.from({ length: 93 }, (_, i) => (
          <circle
            key={i}
            cx={(i * 271) % 1600}
            cy={62 + ((i * 51) % 285)}
            r={i % 9 === 1 ? 1.5 : 0.8}
            opacity={0.14 + (i % 5) * 0.09}
          />
        ))}
      </g>
    </svg>
  )
})
export function LandingPage({ offline = false }: { offline?: boolean } = {}) {
  const [active, pick] = useState(0)
  const [paused, stop] = useState(false)
  const v = scene[active]
  const video = import.meta.env.VITE_ISEMO_INTRO_VIDEO === '1'
  const signIn = (
    <Link to="/login" className="door">
      {offline ? 'Thử Studio' : 'Đăng nhập'} <ArrowUpRight size={16} />
    </Link>
  )
  return (
    <main className="isemo-home" id="home" data-rest={paused}>
      <header>
        <a className="intro-logo" href="#home">
          <AudioLines aria-hidden="true" /> ISEmoTalk
        </a>
        <nav aria-label="Điều hướng trang chủ">
          <a href="#example">Trong cuộc gọi</a>
          <a href="#workflow">Quy trình QA</a>
        </nav>
        {signIn}
      </header>
      <section className="intro-hero">
        <div className="atmosphere" aria-hidden="true">
          <Tide />
        </div>
        <div className="intro-copy">
          <p className="intro-label">Phân tích cảm xúc cuộc gọi</p>
          <h1>
            Nghe đúng đoạn.
            <br />
            Hiểu trọn <em>cuộc gọi.</em>
          </h1>
          <p>
            ISEmoTalk giúp chuyên viên QA tìm đoạn cần nghe, đối chiếu lời thoại và theo dõi những gì đã hứa với
            khách hàng.
          </p>
          <a className="action-intro" href="#example">
            Xem một tình huống <ArrowDown size={17} />
          </a>
        </div>
        <div className="intro-bottom">
          <span>01 &nbsp; / &nbsp; 03</span>
          <a href="#example" aria-label="Đến tình huống">
            <ArrowDown size={19} />
          </a>
          <button
            aria-pressed={paused}
            aria-label={paused ? 'Bật chuyển động' : 'Dừng chuyển động'}
            onClick={() => stop(!paused)}
          >
            {paused ? <Play size={14} /> : <Pause size={14} />}
          </button>
        </div>
      </section>
      <section className="intro-body" id="example">
        <div className="intro-kicker">
          <span>02 &nbsp; / &nbsp; 03</span> Tình huống minh họa
        </div>
        <h2>
          Khách đã được
          <br />
          <em>hoàn tiền chưa?</em>
        </h2>
        <p>Chọn một lượt thoại để xem căn cứ cho nhận xét của QA.</p>
        <div className="intro-case">
          <div>
            {scene.map(([time, who, line], i) => (
              <button key={time} aria-pressed={active === i} onClick={() => pick(i)}>
                <span>
                  {time} &nbsp; · &nbsp; {who}
                </span>
                <q>{line}</q>
              </button>
            ))}
          </div>
          <aside aria-live="polite">
            <span>Ghi nhận của QA &nbsp; / &nbsp; {v[0]}</span>
            <h3>{v[3]}</h3>
            <p>{v[4]}</p>
            <button onClick={() => pick((active + 1) % scene.length)}>
              {active === 2 ? 'Về lượt đầu' : 'Lượt tiếp theo'} <ArrowRight size={16} />
            </button>
          </aside>
        </div>
        <small>
          Hội thoại hư cấu để minh họa thao tác. Không sử dụng dữ liệu cuộc gọi thật hoặc kết quả dự đoán.
        </small>
        {video && (
          <video
            controls
            playsInline
            preload="none"
            src="/intro-demo.webm"
            aria-label="Video giới thiệu ISEmoTalk"
          />
        )}
      </section>
      <section className="intro-body" id="workflow">
        <div className="intro-kicker">
          <span>03 &nbsp; / &nbsp; 03</span> Chuyên viên QA
        </div>
        <h2>
          Từ lời nói đến <em>hành động.</em>
        </h2>
        <div className="intro-process">
          {process.map(([n, t, d]) => (
            <article key={n}>
              <span>{n}</span>
              <h3>{t}</h3>
              <p>{d}</p>
            </article>
          ))}
        </div>
        <Link to="/login" className="action-intro">
          {offline ? 'Thử phiếu QA' : 'Vào không gian QA'} <ArrowRight size={16} />
        </Link>
      </section>
      <footer>
        <a className="intro-logo" href="#home">
          <AudioLines /> ISEmoTalk
        </a>
        <a href="#home">Về đầu trang ↑</a>
      </footer>
    </main>
  )
}
