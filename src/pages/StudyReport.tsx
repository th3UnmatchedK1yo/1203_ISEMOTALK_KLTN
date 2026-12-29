import { useRef, useState } from 'react'
import { z } from 'zod'
import { FileText, Upload } from 'lucide-react'
import { arms, protocol, legacyProtocol, type Arm } from '../../shared/study'

const count = z.number().int().nonnegative()
const rate = z.number().min(0).max(1).nullable()
const callCounts = z.object({
  more: count,
  equal: count,
  fewer: count,
  critical_calls: count,
  lost_critical_calls: count,
  gained_critical_calls: count,
  more_with_critical_loss: count,
})
const interval = z
  .tuple([z.number(), z.number()])
  .refine(([lo, hi]) => lo <= hi)
  .nullable()
const exposure = z.object({
  added: count,
  extended: count,
  unchanged: count,
  empty: count,
  unknown_roles: count,
  no_customer: count,
  fallback: count,
  scored_added: count,
  time_ci: interval,
  budgets: z.record(
    z.string(),
    z.object({
      recall_ci: interval,
      added_delta: z.number().min(-1).max(1).nullable(),
    }),
  ),
})
const armStats = z.object({
  matched_trials: count,
  median_seconds: z.number().nonnegative().nullable(),
  median_first_correct_seconds: z.number().nonnegative().nullable(),
  any_hit_n: count,
  evidence_n: count,
  final_hit_rate: rate,
  marker_precision: rate,
  precision_n: count.optional(),
  without_marker: z.object({ not_found: count, unclear_audio: count, unclear_role: count }).optional(),
  reference_violations: count,
  reference_n: count.optional(),
  agreement_by_field: z.object({ op: rate, emo: rate, outcome: rate }).optional(),
  missed_violations: count.nullable(),
  recall_at_heard_seconds: z.record(z.string(), rate),
  missed_critical_at_heard_seconds: z.record(z.string(), count.nullable()).optional(),
})
const schema = z
  .object({
    protocol: z.enum([protocol, legacyProtocol]),
    exposure: exposure.optional(),
    matched_calls: count,
    unmatched_calls: count,
    evidence_pairs: count,
    gained_final_hits: count,
    lost_final_hits: count,
    median_paired_seconds_D_minus_C: z.number().nullable(),
    median_paired_time_reduction_pct: z.number().max(100).nullable().optional(),
    reference_events: count.optional(),
    critical_events: count.optional(),
    paired_calls_at_heard_seconds: z.record(z.string(), callCounts).optional(),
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
    const x = s.exposure
    if ((s.protocol === protocol) !== !!x) return false
    if (
      x &&
      (x.added + x.unchanged + x.empty !== s.matched_calls ||
        x.extended > x.added ||
        x.no_customer + x.added > s.matched_calls ||
        x.unknown_roles > s.matched_calls ||
        x.fallback > Math.min(x.unknown_roles, x.unchanged + x.added) ||
        x.scored_added > Math.min(s.evidence_pairs, x.added) ||
        x.added - x.scored_added > s.matched_calls - s.evidence_pairs ||
        (x.time_ci != null) !== s.matched_calls >= 5 ||
        Object.keys(x.budgets).length !== budgets.length ||
        budgets.some(
          (b) =>
            !x.budgets[b] ||
            (x.budgets[b].recall_ci != null) !== s.evidence_pairs >= 5 ||
            x.budgets[b].recall_ci?.some((v) => Math.abs(v) > 1) ||
            (x.budgets[b].added_delta != null) !== x.scored_added > 0,
        ))
    )
      return false
    const paired = s.paired_events_at_heard_seconds
    const calls = s.paired_calls_at_heard_seconds
    if (calls && (!paired || Object.keys(calls).length !== budgets.length)) return false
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
      const n = calls?.[b]
      if (
        calls &&
        (!n ||
          !events ||
          n.more + n.equal + n.fewer !== s.evidence_pairs ||
          n.more + n.more_with_critical_loss > events.gained ||
          n.fewer > events.lost ||
          n.critical_calls !== calls['30']?.critical_calls ||
          n.critical_calls > Math.min(s.evidence_pairs, s.critical_events ?? 0) ||
          Boolean(n.critical_calls) !== Boolean(s.critical_events) ||
          n.lost_critical_calls >
            Math.min(n.critical_calls, events.lost, s.arms.D.missed_critical_at_heard_seconds?.[b] ?? 0) ||
          n.gained_critical_calls >
            Math.min(n.critical_calls, events.gained, s.arms.C.missed_critical_at_heard_seconds?.[b] ?? 0) ||
          n.more_with_critical_loss > Math.min(n.more, n.lost_critical_calls) ||
          n.more + n.lost_critical_calls - n.more_with_critical_loss > s.evidence_pairs)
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
        if (x) {
          if (!a.without_marker || a.precision_n == null) return false
          const absent = Object.values(a.without_marker).reduce((sum, n) => sum + n, 0)
          if (
            absent > s.matched_calls ||
            a.precision_n < Math.max(a.any_hit_n, a.evidence_n - absent) ||
            a.precision_n > Math.min(a.evidence_n, s.matched_calls - absent)
          )
            return false
        }
        const missed = a.missed_critical_at_heard_seconds?.[b]
        const recall = a.recall_at_heard_seconds[b]
        if (
          a.reference_n !== s.arms.A.reference_n ||
          a.reference_violations !== s.arms.A.reference_violations ||
          (a.reference_n !== undefined &&
            (a.reference_n < Math.max(s.evidence_pairs, a.reference_violations) ||
              a.reference_n > s.matched_calls ||
              !a.agreement_by_field ||
              !Object.values(a.agreement_by_field).every((v) => (v != null) === a.reference_n! > 0)))
        )
          return false
        return (
          a.matched_trials === s.matched_calls &&
          a.evidence_n === s.evidence_pairs &&
          a.any_hit_n <= a.evidence_n &&
          a.reference_violations <= s.matched_calls &&
          a.matched_trials > 0 === (a.median_seconds != null) &&
          a.any_hit_n > 0 === (a.median_first_correct_seconds != null) &&
          a.evidence_n > 0 === (a.final_hit_rate != null) &&
          (x ? a.precision_n! : a.evidence_n) > 0 === (a.marker_precision != null) &&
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
  z.string().refine((key) => ['real', 'imported', 'mock', 'synthetic', 'unknown'].includes(key)),
  schema,
)
const names: Record<string, string> = {
  real: 'Mô hình thật',
  imported: 'Dữ liệu nhập',
  mock: 'Mô phỏng',
  synthetic: 'OneVoice · Giọng tổng hợp',
  unknown: 'Chưa rõ nguồn',
}
const codes = Object.keys(arms) as Arm[]
const percent = (x?: number | null) => (x == null ? '—' : (100 * x).toFixed(1) + '%')
const seconds = (x: number | null) => (x == null ? '—' : x.toFixed(1) + ' s')
function signed(x: number | null | undefined, unit: string) {
  if (x == null) return '—'
  if (x !== 0 && Math.abs(x) < 0.05) return (x > 0 ? '+' : '') + Number(x.toPrecision(2)) + unit
  return (x > 0 ? '+' : '') + x.toFixed(1) + unit
}
function intervalText(x: [number, number] | null, factor: number, unit: string) {
  return x
    ? signed(x[0] * factor, unit) + ' đến ' + signed(x[1] * factor, unit)
    : 'Cần ít nhất 5 cuộc đủ dữ liệu'
}

function ExposurePanel({ s, budget }: { s: z.infer<typeof schema>; budget: string }) {
  const x = s.exposure
  if (!x || !s.matched_calls) return null
  const stats = x.budgets[budget]
  return (
    <>
      <section className="lab-block exposure">
        <div className="lab-row">
          <h2>D bổ sung gợi ý ở bao nhiêu cuộc?</h2>
          <span className="lab-tag">Tất cả {s.matched_calls} cuộc đủ bốn lượt</span>
        </div>
        <div className="exposure-split">
          <div>
            <strong>{percent(x.added / s.matched_calls)}</strong>
            <p>
              {x.added}/{s.matched_calls} cuộc có thêm mốc cảm xúc
            </p>
          </div>
          <div>
            <div className="exposure-bar" aria-hidden="true">
              {[x.added, x.unchanged, x.empty].map((n, i) => (
                <i key={i} style={{ flex: n }} />
              ))}
            </div>
            <div className="exposure-key">
              <span>
                Thêm mốc <b>{x.added}</b>
              </span>
              <span>
                Cùng từ khóa <b>{x.unchanged}</b>
              </span>
              <span>
                Đều trống <b>{x.empty}</b>
              </span>
            </div>
          </div>
        </div>
        <p>
          Chỉ {x.extended} cuộc có thêm thời lượng gợi ý sau khi gộp đoạn. Một mốc mới có thể nằm trong đoạn
          cũ.
        </p>
        <p>
          {x.unknown_roles} cuộc có lượt chưa rõ vai, {x.fallback} cuộc có từ khóa ở các lượt này.{' '}
          {x.no_customer} cuộc không có lượt nào được gán cho khách.
        </p>
        {!x.added && (
          <p className="paired-warning">
            C và D có cùng gợi ý. Không thể quy chênh lệch quan sát được cho mốc cảm xúc.
          </p>
        )}
      </section>
      <section className="lab-block">
        <div className="lab-row">
          <h2>Chênh lệch D − C và khoảng tin cậy 95%</h2>
          <span className="lab-tag">{budget} giây âm thanh</span>
        </div>
        <div className="lab-cols">
          <div>
            <small>Tìm đúng · {s.evidence_pairs} cuộc có mốc chuẩn</small>
            <strong>{intervalText(stats.recall_ci, 100, ' đpt')}</strong>
            <p>Chênh lệch tỷ lệ tìm thấy, trung bình theo cuộc</p>
          </div>
          <div>
            <small>Thời gian nộp · {s.matched_calls} cuộc</small>
            <strong>{intervalText(x.time_ci, 1, ' s')}</strong>
            <p>Trung vị theo cặp, số dương nghĩa là D lâu hơn</p>
          </div>
          <div>
            <small>Riêng {x.scored_added} cuộc có mốc chuẩn và gợi ý thêm</small>
            <strong>{signed(stats.added_delta == null ? null : stats.added_delta * 100, ' đpt')}</strong>
            <p>Chỉ dùng để tìm hiểu nhóm này, không suy rộng cho toàn mẫu.</p>
          </div>
        </div>
        <p>
          Lấy mẫu lại 2.000 lần theo cuộc, giữ nguyên cặp C/D. Khoảng chứa 0 còn phù hợp với khả năng không có
          chênh lệch. Mẫu nhỏ hoặc nhiều lượt do cùng người duyệt có thể làm khoảng ước lượng kém tin cậy.
        </p>
        <p>
          Mức nghe được tính sau khi nộp theo số giây ghi âm khác nhau đã phát. Thời gian nộp tính toàn bộ
          thao tác.
        </p>
      </section>
      <section className="lab-block">
        <h2>Lượt nộp không có mốc bằng chứng</h2>
        <div className="lab-table">
          <table>
            <thead>
              <tr>
                <th>Nhóm</th>
                <th>Không tìm thấy</th>
                <th>Chưa rõ vai</th>
                <th>Khó nghe</th>
                <th>Tổng</th>
              </tr>
            </thead>
            <tbody>
              {codes.map((k) => {
                const a = s.arms[k].without_marker!
                return (
                  <tr key={k}>
                    <th>{k}</th>
                    <td>{a.not_found}</td>
                    <td>{a.unclear_role}</td>
                    <td>{a.unclear_audio}</td>
                    <td>
                      {a.not_found + a.unclear_audio + a.unclear_role} / {s.matched_calls}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        <p>
          Lượt không có mốc vẫn tính vào thời gian và có 0 sự kiện tìm thấy khi đã có đáp án mốc. Tỷ lệ mốc
          đúng chỉ tính khi có đánh dấu.
        </p>
      </section>
    </>
  )
}

function Results({ summary: s }: { summary: z.infer<typeof schema> }) {
  const [budget, setBudget] = useState('30')
  const delta = s.recall_delta_D_minus_C[budget]
  const events = s.paired_events_at_heard_seconds?.[budget]
  const calls = s.paired_calls_at_heard_seconds?.[budget]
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
          {calls && s.evidence_pairs > 0 && (
            <div className="lab-block">
              <div className="lab-row">
                <h2>Thêm cảm xúc có làm mất bằng chứng?</h2>
                <span className="lab-tag">
                  {s.evidence_pairs} cuộc · {budget} giây
                </span>
              </div>
              <p>
                So số sự kiện tìm đúng trong từng cuộc với cùng thời gian nghe. C dùng từ khóa. D có thêm gợi
                ý cảm xúc.
              </p>
              <div className="paired-distribution" aria-hidden="true">
                {[calls.more, calls.equal, calls.fewer].map((value, i) => (
                  <i key={i} style={{ width: (100 * value) / s.evidence_pairs + '%' }} />
                ))}
              </div>
              <div className="paired-labels">
                <span>
                  D tìm nhiều hơn <b>{calls.more}</b>
                </span>
                <span>
                  Bằng nhau <b>{calls.equal}</b>
                </span>
                <span>
                  D tìm ít hơn <b>{calls.fewer}</b>
                </span>
              </div>
              {calls.critical_calls ? (
                <>
                  <p>
                    Trong {calls.critical_calls} cuộc có sự kiện quan trọng, D bỏ sót ít nhất một sự kiện mà C
                    tìm được ở <b>{calls.lost_critical_calls} cuộc</b>. Chiều ngược lại có{' '}
                    <b>{calls.gained_critical_calls} cuộc</b>. Một cuộc có thể thuộc cả hai nhóm.
                  </p>
                  {calls.more_with_critical_loss > 0 && (
                    <p className="paired-warning">
                      <b>Cần xem lại {calls.more_with_critical_loss} cuộc.</b> D tìm đúng nhiều sự kiện hơn
                      nhưng bỏ sót ít nhất một sự kiện quan trọng mà C tìm được trong chính cuộc đó.
                    </p>
                  )}
                </>
              ) : (
                <p>
                  Chưa có sự kiện nào được đánh dấu quan trọng trong đáp án. Chưa đánh giá được rủi ro bỏ sót
                  các sự kiện này.
                </p>
              )}
              {s.matched_calls > s.evidence_pairs && (
                <p>
                  {s.matched_calls - s.evidence_pairs} cuộc đủ bốn lượt nhưng thiếu mốc chuẩn đã được loại
                  khỏi phép tính này.
                </p>
              )}
            </div>
          )}
          <ExposurePanel s={s} budget={budget} />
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
          {s.arms.A.reference_n !== undefined && (
            <div className="lab-block">
              <h2>Kết luận có khớp đáp án?</h2>
              {s.arms.A.reference_n > 0 ? (
                <>
                  <p>
                    Tỷ lệ khớp trên {s.arms.A.reference_n} cuộc có đáp án, tính lúc nộp phiếu, độc lập với mức
                    nghe đang chọn. Kết quả phụ thuộc cả vào người duyệt.
                  </p>
                  <div className="lab-table">
                    <table>
                      <thead>
                        <tr>
                          <th>Nhóm</th>
                          <th>Quy trình</th>
                          <th>Cảm xúc</th>
                          <th>Kết quả cuối cuộc</th>
                        </tr>
                      </thead>
                      <tbody>
                        {codes.map((k) => (
                          <tr key={k}>
                            <th>{k}</th>
                            {(['op', 'emo', 'outcome'] as const).map((field) => (
                              <td key={field}>{percent(s.arms[k].agreement_by_field?.[field])}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : (
                <p>
                  Thiếu đáp án thẩm định. Chưa thể kết luận người duyệt chấm đúng hơn từ thời gian hoàn thành.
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
                        <td>
                          {percent(a.marker_precision)}
                          {a.precision_n != null && <small> · {a.precision_n} cuộc</small>}
                        </td>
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
              Tỷ lệ mốc đúng tính trên lượt có đánh dấu rồi lấy trung bình theo cuộc. Thời gian là trung vị từ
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
        'Cần báo cáo JSON v2 hoặc v3 của study_summary.py, dung lượng tối đa 2 MB. Kiểm tra phiên bản và nguồn dữ liệu.',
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
        <code>
          python3 -I scripts/study_summary.py ./trials --schedule plan.csv --gold ./gold.csv &gt; summary.json
        </code>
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
