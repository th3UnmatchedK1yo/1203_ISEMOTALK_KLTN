import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowDown, ArrowRight, ArrowUpRight, Bookmark, Check, MapPin, ScanLine } from 'lucide-react'
import { demo } from '@/lib/studyExample'
import { clock } from '../../shared/workflow'
import './product.css'

const steps = [
  [
    ScanLine,
    'Kiểm tra lời thoại',
    'Nghe bản ghi gốc, xác nhận ai đang nói và sửa những câu bị nhận dạng sai.',
  ],
  [
    MapPin,
    'Tìm đoạn cần nghe',
    'Đối chiếu từ khóa với diễn biến cảm xúc. Nghe cả phần trước và sau để tránh hiểu sai ngữ cảnh.',
  ],
  [
    Bookmark,
    'Dẫn chứng cho từng nhận xét',
    'Gắn mốc vào phiếu QA. Đánh giá cách nhân viên xử lý riêng với cảm xúc của khách, rồi ghi việc cần theo dõi.',
  ],
] as const
function Example() {
  const [combined, setCombined] = useState(true)
  const [selected, select] = useState('3')
  const selectedTurn = demo.turns.find((t) => t.id === selected)!
  const cues = demo.cues.filter((c) => combined || c.source === 'text')
  const cue = cues.find((c) => c.id === selected)
  return (
    <section id="example" className="sample-call" aria-label="Tình huống minh họa">
      <div className="sample-top">
        <span>Tình huống minh họa</span>
        <span>00:45</span>
      </div>
      <div className="sample-options" aria-label="Chọn phương pháp">
        {[false, true].map((mode) => (
          <button
            key={String(mode)}
            aria-pressed={combined === mode}
            onClick={() => {
              setCombined(mode)
              select('3')
            }}
          >
            {combined === mode && <Check size={14} />}
            {mode ? 'Thêm cảm xúc' : 'Chỉ từ khóa'}
          </button>
        ))}
      </div>
      <div className="sample-ruler" aria-hidden="true">
        {demo.turns.map((t) => (
          <i
            key={t.id}
            className={cues.find((c) => c.id === t.id)?.source}
            style={{
              left: (100 * t.start) / demo.duration + '%',
              width: (100 * (t.end - t.start)) / demo.duration + '%',
            }}
          />
        ))}
        <b style={{ left: (100 * selectedTurn.start) / demo.duration + '%' }} />
      </div>
      {demo.turns.map((t) => (
        <button
          key={t.id}
          className="sample-line"
          aria-pressed={selected === t.id}
          onClick={() => select(t.id)}
        >
          <span>{clock(t.start)}</span>
          <span>{t.text}</span>
          <i
            aria-label={cues.some((c) => c.id === t.id) ? 'Có gợi ý' : 'Không có gợi ý'}
            className={cues.find((c) => c.id === t.id)?.source}
          />
        </button>
      ))}
      <div className="sample-note" aria-live="polite">
        <b>
          {clock(selectedTurn.start)} ·{' '}
          {cue?.source === 'emotion'
            ? 'Giả định giọng khách thay đổi'
            : (cue?.reason ?? 'Không khớp từ khóa')}
        </b>
        <p>
          {selected === '3'
            ? combined
              ? 'Nếu giọng khách chuyển sang khó chịu, QA nên nghe lại câu này trước khi kết luận khách đồng ý.'
              : 'Câu này không chứa từ khóa khiếu nại. Thử bật “Thêm cảm xúc” để xem một tín hiệu khác.'
            : selected === '4'
              ? 'Nhân viên hẹn gọi lại. Câu này chưa xác nhận khách đã nhận tiền.'
              : selected === '1'
                ? 'Khách báo bị trừ tiền hai lần. Cần đối chiếu giao dịch để xác minh.'
                : 'Nhân viên đề nghị lùi lịch xử lý. Xem khách phản hồi ở mốc 00:24.'}
        </p>
      </div>
    </section>
  )
}
export function LandingPage({ offline = false }: { offline?: boolean }) {
  return (
    <main className="isemo-home" id="home">
      <header>
        <a href="#home" className="talk-logo">
          <i aria-hidden="true" />
          ISEmoTalk
        </a>
        <a className="how" href="#workflow">
          Quy trình QA
        </a>
        <Link className="door" to="/login">
          {offline ? 'Thử Studio' : 'Đăng nhập'}
          <ArrowUpRight size={17} />
        </Link>
      </header>
      <div className="call-hero">
        <div className="call-pitch">
          <div className="call-label">Phân tích cảm xúc cuộc gọi</div>
          <h1>
            Bạn sẽ nghe lại <em>đoạn nào?</em>
          </h1>
          <p>
            Chuyên viên QA có thể tìm nhanh những đoạn đáng nghe trong cuộc gọi tiếng Việt, kiểm tra ngữ cảnh
            và dẫn chứng cho từng kết luận.
          </p>
          <a href="#example" className="try-call">
            Thử so sánh tại 00:24 <ArrowDown size={17} />
          </a>
        </div>
        <div className="example-wrap">
          <Example />
          <small>
            Lời thoại và tín hiệu cảm xúc đều là giả định. Không sử dụng dữ liệu cuộc gọi thật hoặc kết quả dự
            đoán.
          </small>
        </div>
      </div>
      <section id="workflow">
        <div className="call-label">Quy trình QA</div>
        <h2>Từ bản ghi đến phiếu thẩm định</h2>
        <div className="qa-steps">
          {steps.map(([Icon, title, body]) => (
            <article key={title}>
              <Icon size={25} />
              <h3>{title}</h3>
              <p>{body}</p>
            </article>
          ))}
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
        <Link to="/login" className="door">
          Vào không gian QA <ArrowRight size={16} />
        </Link>
      </section>
    </main>
  )
}
