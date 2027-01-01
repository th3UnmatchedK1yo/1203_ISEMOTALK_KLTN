import { FieldLab } from './FieldLab'
import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ArrowUpRight, BarChart3, Cpu, GitCompare, Play, Timer } from 'lucide-react'
import { listCalls, requestJson } from '@/lib/api'
import { PROVENANCE_LABEL_VI } from '@/lib/contract'
import { clock, type Cue } from '../../shared/workflow'
import { cuePlans, protocol, withinBudget, type Trial } from '../../shared/study'
import { StudyReport } from './StudyReport'
import { Evaluation } from './Evaluation'
import { ComputeReport } from './ComputeReport'
import './compare.css'

import { demo } from '@/lib/studyExample'
const keys = ['C', 'D'] as const
function Board({ data }: { data: typeof demo | Trial }) {
  const [limit, setLimit] = useState(Math.min(15, Math.ceil(data.duration)))
  const [selected, select] = useState('')
  const audio = useRef<HTMLAudioElement>(null)
  const [err, showError] = useState('')
  const live = 'audio' in data
  const unknown = data.turns.filter((t) => t.speaker === 'unknown').length
  const extra = data.cues.filter((c) => c.source === 'emotion')
  const { duration } = data
  const plans = cuePlans(data.cues, duration)
  function jump(c: Cue) {
    select(c.id)
    if (!audio.current) return
    showError('')
    audio.current.currentTime = Math.max(0, c.start - 1)
    void audio.current.play().catch(() => showError('Không phát được đoạn đã chọn. Kiểm tra tệp ghi âm.'))
  }
  return (
    <>
      <div className="lab-block">
        <div className="lab-row">
          <h2>Gợi ý nghe trên cùng bản ghi</h2>
          <span className="lab-tag">{live ? 'Dữ liệu gốc' : 'Minh họa · Nhãn giả lập'}</span>
        </div>
        <p>
          {live
            ? 'Dùng kết quả đã lưu. Không gửi yêu cầu suy luận mới.'
            : 'Tình huống hư cấu với một chuyển biến cảm xúc giả định. Không có audio hoặc kết quả mô hình thật.'}
        </p>
        <div className="lab-track-legend">
          <span>● Từ khóa</span> <span>● Cảm xúc bổ sung</span>
          <span>Vạch dưới là phần nằm trong ngân sách</span>
        </div>
        {keys.map((k) => {
          const spans = withinBudget(plans[k], limit)
          const total = plans[k].reduce((sum, s) => sum + s.end - s.start, 0)
          return (
            <div className="lab-track" key={k}>
              <b>
                {k} <small>{k === 'C' ? 'Từ khóa' : 'Từ khóa + SER'}</small>
              </b>
              <div className="lab-rail">
                {data.cues
                  .filter((c) => k === 'D' || c.source === 'text')
                  .map((c) => (
                    <button
                      aria-label={k + ' · ' + clock(c.start) + ' · ' + c.reason}
                      title={c.reason}
                      className={c.source}
                      key={c.id}
                      style={{
                        left: (100 * c.start) / duration + '%',
                        width: (100 * (c.end - c.start)) / duration + '%',
                      }}
                      onClick={() => jump(c)}
                    />
                  ))}
                {spans.map((s) => (
                  <i
                    key={s.start}
                    style={{
                      left: (100 * s.start) / duration + '%',
                      width: (100 * (s.end - s.start)) / duration + '%',
                    }}
                  />
                ))}
              </div>
              <span>
                {Math.min(limit, total).toFixed(1)} / {total.toFixed(1)} s
              </span>
            </div>
          )
        })}
        <div className="lab-axis">
          {[0, 0.25, 0.5, 0.75, 1].map((f) => (
            <span key={f}>{clock(duration * f)}</span>
          ))}
        </div>
        <label className="lab-range">
          <Timer size={18} /> Ngân sách mỗi phương pháp
          <input
            aria-label="Ngân sách giây"
            type="range"
            min="1"
            max={Math.ceil(duration)}
            value={limit}
            onChange={(e) => setLimit(+e.target.value)}
          />
          <b>{limit} giây</b>
        </label>
        <p>
          Phần đã phân bổ / tổng số giây đề xuất. Gộp đoạn trùng, thêm một giây ngữ cảnh mỗi bên rồi lấy theo
          thứ tự thời gian. A và B không có gợi ý tự động.
        </p>
        {live && (
          <audio
            ref={audio}
            src={data.audio}
            controls
            preload="metadata"
            aria-label="Nghe ngữ cảnh gốc"
            onError={() => showError('Không tải được bản ghi.')}
          />
        )}
        {err && <p role="alert">{err}</p>}
      </div>
      <div className="lab-block">
        <h2>
          {extra.length
            ? 'D gợi ý thêm ' + extra.length + ' lượt ngoài từ khóa'
            : 'D chưa tìm thêm lượt nào ngoài từ khóa'}
        </h2>
        <p>
          Chọn một lượt để {live ? 'nghe tiếp từ một giây trước mốc' : 'xem vị trí'}. Số gợi ý tăng chưa cho
          biết QA tìm đúng hơn. Xem báo cáo để đối chiếu với đáp án độc lập.
        </p>
        {unknown > 0 && (
          <p className="lab-note">
            {unknown}/{data.turns.length} lượt chưa rõ vai. Hai cách cùng tìm từ khóa ở những lượt này. Hãy
            nghe để xác minh người nói. D chỉ bổ sung cảm xúc khi đã xác định vai khách.
          </p>
        )}
        {data.cues.length === 0 && <p>Không có gợi ý cho cuộc này. Vẫn cần lấy mẫu kiểm tra.</p>}
        {data.cues.map((c) => {
          const t = data.turns.find((t) => t.id === c.id)
          return (
            <button
              type="button"
              key={c.id}
              className="lab-cue"
              onClick={() => jump(c)}
              aria-pressed={selected === c.id}
            >
              <b>
                {live && <Play size={13} />}
                {clock(c.start)}
              </b>
              <span>{t?.text || 'Chưa có lời thoại'}</span>
              <small className={c.source}>
                {c.source === 'emotion' ? 'D' : 'C + D'} · {c.reason}
              </small>
            </button>
          )
        })}
      </div>
    </>
  )
}
function Explorer() {
  const [id, setId] = useState('')
  const [input, edit] = useState('')
  const choices = useQuery({
    queryKey: ['study-choices'],
    queryFn: ({ signal }) => listCalls({ status: 'ready', pageSize: 50 }, signal),
    retry: false,
  })
  const result = useQuery({
    queryKey: ['study-compare', id],
    enabled: !!id,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const packets = await Promise.all(
        keys.map((k) =>
          requestJson<Trial>('/api/study/' + encodeURIComponent(id) + '?v=3&arm=' + k, { signal }),
        ),
      )
      const [c, d] = packets
      if (
        c.protocol !== protocol ||
        d.protocol !== protocol ||
        c.arm !== 'C' ||
        d.arm !== 'D' ||
        c.snapshot !== d.snapshot ||
        d.audio !== c.audio ||
        !d.audio.startsWith('/api/calls/') ||
        JSON.stringify(c.cues) !== JSON.stringify(d.cues.filter((x) => x.source === 'text'))
      )
        throw Error('Dữ liệu C/D không khớp. Hãy tải lại cùng phiên bản.')
      return d
    },
  })
  return (
    <>
      <form
        className="lab-source"
        onSubmit={(e) => {
          e.preventDefault()
          if (input.trim() === id) {
            if (id) void result.refetch()
          } else setId(input.trim())
        }}
      >
        <label>
          Mã cuộc gọi
          <input
            list="study-ids"
            aria-label="Mã cuộc gọi"
            placeholder="Chọn hoặc nhập mã"
            value={input}
            onChange={(e) => edit(e.target.value)}
          />
          <datalist id="study-ids">
            {choices.data?.items
              .filter((x) => x.hasAudio)
              .map((x) => (
                <option key={x.id} value={x.id} />
              ))}
          </datalist>
        </label>
        <button disabled={result.isFetching || !input.trim()}>So sánh</button>
        <button
          type="button"
          onClick={() => {
            edit('')
            setId('')
          }}
        >
          Ví dụ
        </button>
      </form>
      {result.isFetching ? (
        <p role="status">Đang đọc hai điều kiện…</p>
      ) : result.error ? (
        <p role="alert">{result.error.message}</p>
      ) : id && result.data ? (
        <>
          <p>
            <b>{id}</b> ·{' '}
            {result.data.provenance
              ? PROVENANCE_LABEL_VI[result.data.provenance as keyof typeof PROVENANCE_LABEL_VI]
              : 'Chưa rõ nguồn'}{' '}
            · {clock(result.data.duration)}
          </p>
          <Board key={id + result.data.snapshot} data={result.data} />
        </>
      ) : (
        <Board key="demo" data={demo} />
      )}
    </>
  )
}
export default function ComparePage() {
  const [view, show] = useState<'compare' | 'review' | 'compute' | 'experiment' | 'field'>('compare')
  return (
    <div className="lab">
      <header>
        <div className="lab-row">
          <small>THỬ NGHIỆM QA &nbsp; / &nbsp; PHÂN TÍCH SAU KHI ĐO</small>
          <Link to="/study/session">
            Đo 30 phút <ArrowUpRight size={16} />
          </Link>
          <Link to="/study">
            Đo độc lập <ArrowUpRight size={16} />
          </Link>
        </div>
        <h1>Cảm xúc giúp tìm thêm điều gì?</h1>
        <p>
          Đối chiếu từ khóa với gợi ý có thêm tín hiệu cảm xúc (SER). Chỉ mở trang này sau khi hoàn tất lượt
          đo trên cùng cuộc gọi.
        </p>
        <div className="lab-switch">
          <button aria-pressed={view === 'compare'} onClick={() => show('compare')}>
            <GitCompare size={17} /> So sánh C/D
          </button>
          <button aria-pressed={view === 'review'} onClick={() => show('review')}>
            <BarChart3 size={17} /> Báo cáo A/B/C/D
          </button>
          <button aria-pressed={view === 'compute'} onClick={() => show('compute')}>
            <Cpu size={17} /> Chi phí xử lý
          </button>
          <button aria-pressed={view === 'field'} onClick={() => show('field')}>
            <BarChart3 size={17} /> AlloSat & vai
          </button>
          <button aria-pressed={view === 'experiment'} onClick={() => show('experiment')}>
            <BarChart3 size={17} /> Độ bền & độ phủ
          </button>
        </div>
      </header>
      <div hidden={view !== 'field'}>
        <FieldLab />
      </div>
      {view === 'compare' && <Explorer />}
      <div hidden={view !== 'review'}>
        <StudyReport />
      </div>
      <div hidden={view !== 'experiment'}>
        <Evaluation />
      </div>
      <div hidden={view !== 'compute'}>
        <ComputeReport />
      </div>
    </div>
  )
}
