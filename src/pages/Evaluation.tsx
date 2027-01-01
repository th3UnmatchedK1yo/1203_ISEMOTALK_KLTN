import { useState } from 'react'
import { FileChartColumn, ShieldCheck, Headphones, Activity, ChevronRight } from 'lucide-react'
import {
  conditionNames,
  reportSchema,
  type EvaluationReport,
  type EvaluationRow,
} from '../../shared/evaluation'
import './evaluation.css'

const pct = (x: number | null) => (x === null ? '—' : (x * 100).toFixed(1) + '%')
const pp = (x: number | null) => (x === null ? '—' : (x > 0 ? '+' : '') + (100 * x).toFixed(1) + ' điểm %')
function Pair({ a, proposed }: { a: NonNullable<EvaluationRow['attention']>; proposed?: EvaluationRow }) {
  const [mode, setRef] = useState(0)
  const ref = mode === 1
  const p = mode === 2 && proposed?.attention ? proposed.attention.raw : ref ? a.assisted : a.raw
  const b = p.budget
  return (
    <section className="ev-section">
      <h2>Cuộc cần chú ý có được tìm thấy?</h2>
      <p>
        Đối chiếu với nhãn needs_attention. Mỗi cách đánh dấu cuộc có ít nhất một mốc tương ứng. Cuộc xử lý
        lỗi tính là không cảnh báo.
      </p>
      <div className="ev-options">
        {['Vai từ worker', 'Thử khớp vai từ kịch bản', ...(proposed ? ['Vai dự đoán từ ASR'] : [])].map(
          (name, i) => (
            <button key={name} aria-pressed={mode === i} onClick={() => setRef(i)}>
              {name}
            </button>
          ),
        )}
      </div>
      {mode === 2 && proposed && (
        <p className="ev-warn">
          Giả thuyết ngoại tuyến trên kịch bản giữ lại · {proposed.customerUsable}/{proposed.customers} lượt
          khách được tự chốt. Vai dự đoán chưa được xác minh.
        </p>
      )}
      {ref && (
        <p className="ev-warn">
          Phân tích phụ. Đã ghép {a.matched} lượt theo từ tương đồng. Có dùng kịch bản tham chiếu, có thể ghép
          sai. Tách khỏi kết quả tự động.
        </p>
      )}
      <div className="ev-scroll">
        <table>
          <thead>
            <tr>
              {['Phương pháp', 'Đúng', 'Báo nhầm', 'Bỏ sót', 'Âm đúng', 'Precision', 'Recall', 'F1'].map(
                (t) => (
                  <th key={t}>{t}</th>
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {[p.C, p.D].map((m, i) => (
              <tr key={i}>
                <th>{i ? 'D · Thêm cảm xúc' : 'C · Từ khóa'}</th>
                {[m.tp, m.fp, m.fn, m.tn, pct(m.precision), pct(m.recall), pct(m.f1)].map((x, j) => (
                  <td key={j}>{x}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="ev-cards">
        <div>
          Đúng thêm<strong>{p.won}</strong>
        </div>
        <div>
          Báo nhầm thêm<strong>{p.lost}</strong>
        </div>
        <div>
          Độ chính xác D − C<strong>{pp(p.delta)}</strong>
        </div>
      </div>
      <p>
        {p.interval
          ? 'Khoảng 95% theo giọng khách từ ' +
            pp(p.interval[0]) +
            ' đến ' +
            pp(p.interval[1]) +
            '. Ít giọng, chỉ để mô tả.'
          : 'Dưới 5 nhóm giọng khách, chưa hiển thị khoảng 95%.'}{' '}
        Đây là phép thử tự động trên nhãn cuộc gọi. Hiệu quả với người duyệt cần đo riêng ở A/B/C/D.
      </p>
      <h2>Nếu QA chỉ đủ thời gian kiểm tra 20% số cuộc?</h2>
      <p>
        Chọn {b.slots} cuộc (làm tròn lên). Có {b.positives} cuộc cần chú ý trong mẫu. Khi đồng hạng, tính số
        tìm đúng kỳ vọng nếu bốc thăm đều.
      </p>
      <div className="ev-scroll">
        <table>
          <thead>
            <tr>
              <th>Quy tắc ưu tiên</th>
              <th>Đúng kỳ vọng</th>
              <th>Recall</th>
            </tr>
          </thead>
          <tbody>
            {[b.uniform, b.C, b.D, b.withReview].map((h, i) => (
              <tr key={i}>
                <th>
                  {['Ngẫu nhiên', 'C · Từ khóa', 'D · Thêm cảm xúc', 'D · Ưu tiên bất đồng khi đồng hạng'][i]}
                </th>
                <td>{h.expected.toFixed(2)}</td>
                <td>{pct(h.recall)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        Quy tắc cuối chỉ dùng bất đồng ở lượt AI từ chối để sắp thứ tự nghe lại. Đây là ngân sách theo số
        cuộc, chưa đo thời gian nhân viên.
      </p>
    </section>
  )
}
function Ser({ s, n }: { s: NonNullable<EvaluationRow['ser']>; n: number }) {
  return (
    <section className="ev-section">
      <h2>Nhận diện cảm xúc trên đoạn đã gán nhãn</h2>
      <p>
        UAR và Macro-F1 cần đủ bốn lớp trong số đoạn chấm được ở từng nhánh. Kiểm tra mẫu số trước khi so
        sánh.
      </p>
      <div className="ev-scroll">
        <table>
          <thead>
            <tr>
              <th>Nhánh</th>
              <th>Số đoạn</th>
              <th>UAR</th>
              <th>Macro-F1</th>
              <th>Đúng</th>
            </tr>
          </thead>
          <tbody>
            {[s.audio, s.text, s.fused].map((x, i) => (
              <tr key={i}>
                <th>{['Âm thanh', 'Lời thoại', 'Kết hợp'][i]}</th>
                <td>
                  {x.evaluated}/{n}
                </td>
                <td>{pct(x.uar)}</td>
                <td>{pct(x.macroF1)}</td>
                <td>{pct(x.accuracy)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h2>Độ phủ và tỷ lệ sai</h2>
      <p>
        Với quyết định conformal gốc, {s.accepted}/{n} đoạn có tất cả lượt tự chốt cùng nhãn. Tỷ lệ sai trong
        số đó là {pct(s.risk)}.
      </p>
      <div className="ev-curve">
        <b>Ngưỡng</b>
        <b>Đoạn giữ lại</b>
        <b>Sai trên phần giữ lại</b>
      </div>
      {s.curve.map((x) => (
        <div className="ev-curve" key={x.threshold}>
          <span>{pct(x.threshold)}</span>
          {[x.coverage, x.risk].map((v, i) => (
            <span key={i}>
              <i style={{ width: pct(v ?? 0) }} />
              {pct(v)}
            </span>
          ))}
        </div>
      ))}
      <p>
        Quét ngưỡng xác suất cao nhất để đối chiếu. Quy tắc này độc lập với conformal và không thay đổi mô
        hình đang chạy.
      </p>
    </section>
  )
}
export function Evaluation() {
  const [data, set] = useState<EvaluationReport | null>(null),
    [err, warn] = useState(''),
    [index, choose] = useState(0)
  async function read(f: File) {
    set(null)
    warn('')
    choose(0)
    try {
      if (f.size > 2000000) throw Error()
      set(reportSchema.parse(JSON.parse(await f.text())))
    } catch {
      warn('Không đọc được báo cáo. Chọn evaluation.json v1 hợp lệ, tối đa 2 MB.')
    }
  }
  const r = data?.rows[index]
  return (
    <div className="ev">
      <div className="ev-section ev-top">
        <div>
          <small>THỰC NGHIỆM NGOẠI TUYẾN</small>
          <h2>Điều gì thay đổi khi tín hiệu xấu đi?</h2>
          <p>Mở evaluation.json do FTISU xuất. Tệp được đọc cục bộ trên trình duyệt.</p>
        </div>
        <label className="lab-upload">
          <FileChartColumn size={17} />
          Mở kết quả
          <input
            type="file"
            accept=".json"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void read(f)
              e.target.value = ''
            }}
          />
        </label>
      </div>
      {err && (
        <p role="alert" className="ev-warn">
          {err}
        </p>
      )}
      {!data && (
        <div className="ev-guide">
          {[
            [
              Headphones,
              'OneVoice',
              'Đo gợi ý trên cuộc gọi tổng hợp. Kiểm tra cả khách chưa gán vai và lượt AI từ chối.',
            ],
            [ShieldCheck, 'Độ tin cậy', 'Dùng tập có nhãn chuẩn để đo tỷ lệ sai khi thay đổi độ phủ.'],
            [
              Activity,
              'Độ bền',
              'So từng bản ghi ở điều kiện gốc, 8 kHz, ba mức nhiễu, âm lượng thấp và MP3.',
            ],
          ].map(([Icon, t, p]) => (
            <div key={String(t)}>
              <Icon size={26} />
              <h3>{String(t)}</h3>
              <p>{String(p)}</p>
            </div>
          ))}
        </div>
      )}
      {data && r && (
        <>
          <section className="ev-section">
            <small>
              {data.kind === 'onevoice' ? 'ONEVOICE · GIỌNG TỔNG HỢP' : 'SER · ' + data.split.toUpperCase()} ·{' '}
              {data.n} BẢN GHI · {data.groupCount} NHÓM
            </small>
            <h2>{data.rows.length === 1 ? 'Kết quả đầu vào gốc' : 'So sánh điều kiện âm thanh'}</h2>
            <p>Chọn một dòng để xem chi tiết. Mỗi thanh biểu diễn phần lượt được AI tự chốt.</p>
            <div className="ev-scroll">
              <table className="ev-profile">
                <thead>
                  <tr>
                    <th>Điều kiện</th>
                    <th>Độ phủ lượt</th>
                    <th>Lỗi</th>
                    <th>{r.ser ? 'UAR kết hợp' : 'Recall D'}</th>
                    <th>P50</th>
                    <th>P95</th>
                    <th>RTF</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((x, i) => (
                    <tr key={x.condition} data-selected={index === i} onClick={() => choose(i)}>
                      <th>
                        <button aria-pressed={index === i}>
                          <ChevronRight size={14} />
                          {conditionNames[x.condition]}
                        </button>
                      </th>
                      <td>
                        <span className="ev-meter">
                          <i style={{ width: pct(x.coverage ?? 0) }} />
                        </span>
                        {pct(x.coverage)}
                      </td>
                      <td>{x.failed}</td>
                      <td>{pct(x.ser ? x.ser.fused.uar : (x.attention?.raw.D.recall ?? null))}</td>
                      {[x.p50, x.p95].map((v, j) => (
                        <td key={j}>{v === null ? '—' : (v / 1000).toFixed(2) + ' s'}</td>
                      ))}
                      <td>{x.rtf?.toFixed(3) ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p>
              P50, P95 và RTF tính cho yêu cầu thành công, gồm thời gian chờ worker. Dấu — nghĩa là chưa đủ dữ
              liệu.
            </p>
          </section>
          <section className="ev-section">
            <h2>
              {conditionNames[r.condition]} · Phân bổ {r.turns} lượt
            </h2>
            <div className="ev-cards">
              <div>
                Tự chốt
                <strong>
                  {r.accepted} / {r.turns}
                </strong>
              </div>
              <div>
                Chưa rõ vai<strong>{r.unknown}</strong>
              </div>
              <div>
                Lượt khách tự chốt
                <strong>
                  {r.customerUsable} / {r.customers}
                </strong>
              </div>
            </div>
            {r.attention && (
              <p>
                {r.missingCustomer} cuộc xử lý được nhưng thiếu vai khách. {r.attention.raw.added} cuộc chỉ D
                cảnh báo.
              </p>
            )}
            <p>
              {r.conflicts} lượt có bất đồng giữa giọng và lời. {r.review} lượt vừa bất đồng vừa cần duyệt.
            </p>
            {Object.entries(r.reasons).map(([k, v]) => (
              <div className="ev-reason" key={k}>
                {k} <b>{v}</b>
              </div>
            ))}
          </section>
          {r.attention && (
            <Pair key={data.fingerprint} a={r.attention} proposed={data.proposedRows?.[index]} />
          )}
          {r.ser && <Ser s={r.ser} n={r.n} />}
          <p>
            Phiên bản {data.build} · {data.device} · {data.worker} · seed {data.seed} · Nguồn{' '}
            {data.revision.slice(0, 12)} · Đầu vào {data.fingerprint.slice(0, 16)}
          </p>
        </>
      )}
    </div>
  )
}
