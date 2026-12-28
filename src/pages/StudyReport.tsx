import { useRef, useState } from 'react'
import { z } from 'zod'
import { FileText, Upload } from 'lucide-react'
import { arms, protocol, type Arm } from '../../shared/study'

const count = z.number().int().nonnegative()
const rate = z.number().min(0).max(1).nullable()
const armStats = z.object({
  matched_trials: count,
  median_seconds: z.number().nonnegative().nullable(),
  median_first_correct_seconds: z.number().nonnegative().nullable(),
  any_hit_n: count,
  evidence_n: count,
  final_hit_rate: rate,
  marker_precision: rate,
  reference_violations: count,
  missed_violations: count.nullable(),
  recall_at_heard_seconds: z.record(z.string(), rate),
  missed_critical_at_heard_seconds: z.record(z.string(), count.nullable()).optional(),
})
const schema = z
  .object({
    protocol: z.literal(protocol),
    matched_calls: count,
    unmatched_calls: count,
    evidence_pairs: count,
    gained_final_hits: count,
    lost_final_hits: count,
    median_paired_seconds_D_minus_C: z.number().nullable(),
    median_paired_time_reduction_pct: z.number().max(100).nullable().optional(),
    reference_events: count.optional(),
    critical_events: count.optional(),
    paired_events_at_heard_seconds: z
      .record(
        z.string(),
        z.object({
          gained: count,
          lost: count,
          both: count,
          neither: count,
        }),
      )
      .optional(),
    recall_delta_D_minus_C: z.record(z.string(), z.number().min(-1).max(1).nullable()),
    arms: z.object({ A: armStats, B: armStats, C: armStats, D: armStats }),
  })
  .refine((s) => {
    const budgets = Object.keys(s.recall_delta_D_minus_C)
    if (
      !budgets.includes('30') ||
      budgets.some((b) => !['5', '10', '15', '30', '60', '120', '300'].includes(b)) ||
      s.matched_calls > 0 !== (s.median_paired_seconds_D_minus_C != null) ||
      s.evidence_pairs > s.matched_calls ||
      s.gained_final_hits + s.lost_final_hits > s.evidence_pairs
    )
      return false
    const paired = s.paired_events_at_heard_seconds
    if (
      paired &&
      (s.reference_events == null ||
        s.critical_events == null ||
        s.critical_events > s.reference_events ||
        s.reference_events < s.evidence_pairs)
    )
      return false
    return budgets.every((b) => {
      const events = paired?.[b]
      if (
        paired &&
        (!events || events.gained + events.lost + events.both + events.neither !== s.reference_events)
      )
        return false
      const delta = s.recall_delta_D_minus_C[b]
      const c = s.arms.C.recall_at_heard_seconds[b],
        d = s.arms.D.recall_at_heard_seconds[b]
      if (
        s.evidence_pairs
          ? c == null || d == null || delta == null || Math.abs(d - c - delta) > 0.00016
          : delta !== null
      )
        return false
      return Object.values(s.arms).every((a) => {
        const missed = a.missed_critical_at_heard_seconds?.[b]
        const recall = a.recall_at_heard_seconds[b]
        return (
          a.matched_trials === s.matched_calls &&
          a.evidence_n === s.evidence_pairs &&
          a.any_hit_n <= a.evidence_n &&
          a.reference_violations <= s.matched_calls &&
          a.matched_trials > 0 === (a.median_seconds != null) &&
          a.any_hit_n > 0 === (a.median_first_correct_seconds != null) &&
          a.evidence_n > 0 === (a.final_hit_rate != null) &&
          a.evidence_n > 0 === (a.marker_precision != null) &&
          (s.evidence_pairs ? recall != null : recall === null) &&
          (s.critical_events ? missed != null && missed <= s.critical_events : missed == null) &&
          (a.reference_violations
            ? a.missed_violations != null && a.missed_violations <= a.reference_violations
            : a.missed_violations === null)
        )
      })
    })
  })
export const reports = z.record(
  z.string().refine((key) => ['real', 'imported', 'mock', 'unknown'].includes(key)),
  schema,
)
const names: Record<string, string> = {
  real: 'Mô hình thật',
  imported: 'Dữ liệu nhập',
  mock: 'Mô phỏng',
  unknown: 'Chưa rõ nguồn',
}
const codes = Object.keys(arms) as Arm[]
const percent = (x?: number | null) => (x == null ? '—' : (100 * x).toFixed(1) + '%')
const seconds = (x: number | null) => (x == null ? '—' : x.toFixed(1) + ' s')
function signed(x: number | null | undefined, unit: string) {
  return x == null ? '—' : (x > 0 ? '+' : '') + x.toFixed(1) + unit
}
function Results({ summary: s }: { summary: z.infer<typeof schema> }) {
  const [budget, setBudget] = useState('30')
  const delta = s.recall_delta_D_minus_C[budget]
  const events = s.paired_events_at_heard_seconds?.[budget]
  const reduction = s.median_paired_time_reduction_pct
  return (
    <>
      <div className="lab-cols">
        <div>
          <small>Cuộc đủ A/B/C/D</small>
          <strong>{s.matched_calls}</strong>
          <p>{s.unmatched_calls} cuộc thiếu điều kiện</p>
        </div>
        <div>
          <small>Thời gian D − C</small>
          <strong>{signed(s.median_paired_seconds_D_minus_C, ' s')}</strong>
          <p>
            Trung vị chênh lệch theo cuộc
            {reduction != null && (
              <>
                {' '}
                · D {reduction > 0 ? 'nhanh hơn' : reduction < 0 ? 'chậm hơn' : 'ngang'} C{' '}
                {reduction === 0 ? '' : Math.abs(reduction).toFixed(1) + '%'}
              </>
            )}
          </p>
        </div>
        <div>
          <small>Độ bao phủ bằng chứng D − C</small>
          <strong>{signed(delta == null ? null : delta * 100, ' đpt')}</strong>
          <p>{s.evidence_pairs} cuộc có đáp án mốc</p>
        </div>
      </div>
      {s.matched_calls === 0 ? (
        <p role="status">Chưa có cuộc nào đủ bốn lượt. Những cuộc thiếu được loại khỏi phép so sánh.</p>
      ) : (
        <>
          <div className="lab-block">
            <div className="lab-row">
              <h2>Tỷ lệ sự kiện tìm được</h2>
              <label>
                Ngân sách nghe mỗi cuộc{' '}
                <select value={budget} onChange={(e) => setBudget(e.target.value)}>
                  {Object.keys(s.recall_delta_D_minus_C).map((b) => (
                    <option key={b} value={b}>
                      {b} giây
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {s.evidence_pairs === 0 ? (
              <p>
                Chưa có khoảng thời gian chuẩn. Hãy bổ sung cột evidence trong đáp án trước khi đánh giá khả
                năng tìm đúng đoạn.
              </p>
            ) : (
              codes.map((k) => {
                const v = s.arms[k].recall_at_heard_seconds[budget]
                return (
                  <div className="lab-bar" key={k}>
                    <span>
                      {k} · {arms[k]}
                    </span>
                    <div>
                      <i className={'bar-' + k} style={{ width: percent(v ?? 0) }} />
                    </div>
                    <b>{percent(v)}</b>
                  </div>
                )
              })
            )}
            <p>
              Trung bình theo cuộc, mỗi sự kiện chỉ tính một lần. Ngân sách tính theo số giây ghi âm khác nhau
              đã phát. Đpt là điểm phần trăm.
            </p>
          </div>
          {events && !!s.reference_events && (
            <div className="lab-block">
              <div className="lab-row">
                <h2>Cùng mức nghe {budget} giây, ai tìm đúng?</h2>
                <span className="lab-tag">{s.reference_events} sự kiện chuẩn</span>
              </div>
              <div className="event-split" aria-hidden="true">
                {[events.both, events.gained, events.lost, events.neither].map((n, i) => (
                  <i key={i} style={{ width: (n / s.reference_events!) * 100 + '%' }} />
                ))}
              </div>
              <div className="event-keys">
                <span>
                  Đều tìm thấy <b>{events.both}</b>
                </span>
                <span>
                  Chỉ D <b>{events.gained}</b>
                </span>
                <span>
                  Chỉ C <b>{events.lost}</b>
                </span>
                <span>
                  Đều bỏ sót <b>{events.neither}</b>
                </span>
              </div>
              <p>
                Mỗi sự kiện chỉ tính một lần, kể cả khi có nhiều mốc tương đương. Bảng trên lấy trung bình
                theo cuộc nên hai cách tính có thể khác nhau.
              </p>
              {!!s.critical_events && (
                <p>
                  <b>Bỏ sót sự kiện quan trọng</b> ·{' '}
                  {codes
                    .map(
                      (k) =>
                        k +
                        '  ' +
                        s.arms[k].missed_critical_at_heard_seconds![budget] +
                        ' / ' +
                        s.critical_events,
                    )
                    .join('  ·  ')}
                </p>
              )}
            </div>
          )}
          <div className="lab-block">
            <h2>Chất lượng và tốc độ thẩm định</h2>
            <div className="lab-table">
              <table>
                <thead>
                  <tr>
                    <th>Nhóm</th>
                    <th>Thời gian nộp</th>
                    <th>Đúng mốc cuối</th>
                    <th>Tỷ lệ mốc đúng</th>
                    <th>Mốc đúng đầu tiên</th>
                    <th>Có mốc đúng</th>
                    <th>Bỏ sót vi phạm</th>
                  </tr>
                </thead>
                <tbody>
                  {codes.map((k) => {
                    const a = s.arms[k]
                    return (
                      <tr key={k}>
                        <th>{k}</th>
                        <td>{seconds(a.median_seconds)}</td>
                        <td>{percent(a.final_hit_rate)}</td>
                        <td>{percent(a.marker_precision)}</td>
                        <td>{seconds(a.median_first_correct_seconds)}</td>
                        <td>{a.evidence_n ? a.any_hit_n + ' / ' + a.evidence_n : '—'}</td>
                        <td>
                          {a.reference_violations
                            ? a.missed_violations + ' / ' + a.reference_violations
                            : '—'}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <p>
              Tỷ lệ mốc đúng tính trên mọi lần đánh dấu rồi lấy trung bình theo cuộc. Thời gian là trung vị từ
              khi bắt đầu. Cột mốc đúng đầu tiên chỉ tính lượt tìm thấy. Dấu gạch ngang chỉ số đo chưa đủ dữ
              liệu.
            </p>
            {s.evidence_pairs > 0 && (
              <p>
                Ở mốc cuối có {s.gained_final_hits} cuộc D đúng và C sai, {s.lost_final_hits} cuộc C đúng và D
                sai. Kết quả mô tả mẫu này, cần xem cả các trường hợp bỏ sót.
              </p>
            )}
          </div>
        </>
      )}
    </>
  )
}
export function StudyReport() {
  const [report, setReport] = useState<z.infer<typeof reports> | null>(null)
  const [err, setErr] = useState('')
  const current = useRef(0)
  async function open(file?: File) {
    if (!file) return
    const version = ++current.current
    setErr('')
    setReport(null)
    try {
      if (file.size > 2_000_000) throw Error()
      const parsed = reports.parse(JSON.parse(await file.text()))
      if (!Object.keys(parsed).length) throw Error()
      if (version === current.current) setReport(parsed)
    } catch {
      if (version !== current.current) return
      setErr(
        'Cần báo cáo JSON v2 của study_summary.py, dung lượng tối đa 2 MB. Kiểm tra phiên bản và nguồn dữ liệu.',
      )
    }
  }
  return (
    <>
      <div className="lab-block">
        <div className="lab-row">
          <h2>
            <FileText size={20} /> Kết quả từ người duyệt
          </h2>
          <label className="lab-upload">
            <Upload size={16} /> Mở báo cáo JSON
            <input
              type="file"
              className="sr-only"
              accept=".json"
              onChange={(e) => {
                void open(e.target.files?.[0])
                e.target.value = ''
              }}
            />
          </label>
        </div>
        <p>
          Đọc tệp ngay trên trình duyệt. Chỉ dùng các cuộc đủ bốn điều kiện, tách riêng từng nguồn. Chạy từ
          thư mục dự án sau khi thu các lượt đo.
        </p>
        <code>python3 -I scripts/study_summary.py ./trials --gold ./gold.csv &gt; summary.json</code>
        {err && <p role="alert">{err}</p>}
      </div>
      {report &&
        Object.entries(report).map(([key, s]) => (
          <section key={key}>
            <h2>
              {names[key]}
              {key !== 'real' ? ' · Báo cáo riêng' : ''}
            </h2>
            <Results summary={s} />
          </section>
        ))}
    </>
  )
}
