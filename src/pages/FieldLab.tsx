import { useState } from 'react'
import { FileChartColumn } from 'lucide-react'
import { z } from 'zod'
import { clock } from '../../shared/workflow'
import './evaluation.css'

const count = z.number().int().min(0)
const unit = z.number().min(0).max(1)
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const score = z.object({
  ccc: z.number().min(-1.00001).max(1.00001).nullable(),
  mae: unit,
  lowCalls: count,
  recall20: unit.nullable(),
})
const interval = z.object({
  n: count,
  delta: z.number().nullable(),
  ci95: z.tuple([z.number(), z.number()]).nullable(),
})
const fr = z
  .object({
    schema: z.enum(['isemotalk.allosat.v1', 'isemotalk.allosat.v2']),
    pilot: z.boolean(),
    split: z.enum(['dev', 'test']),
    fingerprint: digest,
    train: count.positive(),
    test: count.positive(),
    threshold: unit,
    windows: count.positive(),
    slots: count.optional(),
    constant: score,
    acoustic: score,
    temporal: score.optional(),
    encoder: score.optional(),
    contrasts: z.record(z.string(), z.object({ recall20: interval, callMae: interval })).optional(),
    weights: z.record(z.string(), z.array(unit).max(1800)).optional(),
    trace: z.array(z.array(z.number()).min(3).max(5)).min(1).max(1800),
  })
  .superRefine((d, ctx) => {
    const keys = branches.filter((k) => d[k])
    const bad = () => ctx.addIssue({ code: 'custom', message: 'Sai cấu trúc' })
    if ((d.encoder && !d.temporal) || d.trace.length > d.windows || (d.slots ?? 0) > d.windows) bad()
    d.trace.forEach((p, i) => {
      if (
        p.length !== keys.length + 1 ||
        p[0] % 2 ||
        p[0] < 0 ||
        p[0] > 3598 ||
        (i && p[0] <= d.trace[i - 1][0]) ||
        p.slice(1).some((y) => y < 0 || y > 1)
      )
        bad()
    })
    for (const k of keys) {
      const m = d[k]!
      if (m.lowCalls !== d.constant.lowCalls || m.lowCalls > d.test || !m.lowCalls !== (m.recall20 === null))
        bad()
      if (d.schema.endsWith('v2')) {
        const w = d.weights?.[k]
        if (
          w?.length !== d.trace.length ||
          Math.abs(w.reduce((a, b) => a + b, 0) - Math.ceil(w.length / 5)) > 1e-5
        )
          bad()
        if (k !== 'constant' && d.contrasts?.[k]?.recall20.n !== m.lowCalls) bad()
      }
    }
  })
const methods = ['worker', 'spectral', 'lexical', 'hybrid', 'reference', 'verified'] as const
const names = {
  worker: 'Worker gốc',
  spectral: 'Phổ giọng',
  lexical: 'Từ ngữ',
  hybrid: 'Từ ngữ + phổ',
  reference: 'Kịch bản tham chiếu',
  verified: 'Vai đã duyệt',
}
const diagnostics = z
  .object({
    schema: z.literal('isemotalk.pilot.v1'),
    source: digest,
    n: count.positive().max(32),
    methods: z
      .array(
        z.object({
          method: z.enum(methods),
          turns: count,
          assigned: count,
          customers: count,
          usable: count,
          negative: count,
          events: count,
          emotion: count,
          prompts: count.optional(),
          cueCalls: count,
          roleGold: count,
          roleCompared: count,
          roleCorrect: count,
          comparison: z.object({ added: count, won: count, lost: count }),
        }),
      )
      .min(1)
      .max(6),
    calibration: z
      .array(
        z.object({
          name: z.enum(['forced', 'auto', 'abstain']),
          n: count,
          risk: unit.nullable(),
          ece: unit.nullable(),
        }),
      )
      .max(3),
  })
  .refine(
    (d) =>
      new Set(d.methods.map((m) => m.method)).size === d.methods.length &&
      d.methods.every(
        (m) =>
          m.turns >= m.assigned &&
          m.assigned >= m.customers &&
          m.customers >= m.usable &&
          m.usable >= m.negative &&
          m.cueCalls <= d.n &&
          m.roleCorrect <= m.roleCompared &&
          m.roleCompared <= m.roleGold &&
          m.comparison.added === m.comparison.won + m.comparison.lost,
      ),
  )
const branches = ['constant', 'acoustic', 'temporal', 'encoder'] as const
const titles = {
  constant: 'Trung bình train',
  acoustic: 'Âm học',
  temporal: 'Âm học + lịch sử',
  encoder: 'RA-ALSER cố định',
}
const pct = (x: number | null) => (x === null ? '—' : (100 * x).toFixed(2) + '%')
const dec = (x: number | null) => (x === null ? '—' : x.toFixed(4))
function Trace({ data: d }: { data: z.infer<typeof fr> }) {
  const keys = branches.filter((k) => d[k])
  const [method, set] = useState<(typeof branches)[number]>('acoustic')
  const [at, jump] = useState(0)
  const w = d.weights?.[method]
  const col = keys.indexOf(method) + 1
  const value = (p: number[]) => (method === 'constant' ? null : p[col])
  const span = d.trace[d.trace.length - 1][0] + 2
  const x = (s: number) => (s * 900) / span
  const y = (v: number) => 8 + (1 - v) * 218
  const path = (column: number) =>
    d.trace
      .map(
        ([s, ...vals], i) =>
          (i && d.trace[i - 1][0] === s - 2 ? 'L' : 'M') + x(s) + ',' + y(vals[column - 1]) + 'H' + x(s + 2),
      )
      .join(' ')
  const point = d.trace[at],
    ci = d.contrasts?.[method]?.recall20
  return (
    <>
      <section className="ev-section">
        <small>
          ALLOSAT · TIẾNG PHÁP · {d.split.toUpperCase()} {d.pilot ? '· CHẠY THỬ' : ''}
        </small>
        <h2>Đoạn ít hài lòng nào được nghe lại?</h2>
        <p>
          {d.train} cuộc huấn luyện · {d.test} cuộc đánh giá · {d.windows.toLocaleString('vi')} cửa sổ 2 giây.
          Chọn 20% cửa sổ đủ điều kiện của từng cuộc, làm tròn lên{d.slots ? ' (' + d.slots + ' cửa sổ)' : ''}
          .
        </p>
        <div className="ev-scroll">
          <table>
            <thead>
              <tr>
                {['Mô hình', 'CCC ↑', 'MAE ↓', 'Cuộc dưới ngưỡng', 'Recall @20% ↑'].map((t) => (
                  <th key={t}>{t}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {keys.map((k) => {
                const s = d[k]!
                return (
                  <tr key={k}>
                    <th>{titles[k]}</th>
                    <td>{dec(s.ccc)}</td>
                    <td>{dec(s.mae)}</td>
                    <td>
                      {s.lowCalls}/{d.test}
                    </td>
                    <td>{pct(s.recall20)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        <p>
          Ngưỡng thấp {dec(d.threshold)} lấy từ train. Recall lấy trung bình trên {d.constant.lowCalls} cuộc
          có đoạn thấp. Nhãn hài lòng liên tục của AlloSat chỉ dùng cho phép đo này.
        </p>
      </section>
      <section className="ev-section">
        <h2>Cuộc đầu tiên trong tập {d.split}</h2>
        <div className="ev-options">
          {keys
            .filter((k) => k !== 'constant')
            .map((k) => (
              <button key={k} aria-pressed={method === k} onClick={() => set(k)}>
                {titles[k]}
              </button>
            ))}
        </div>
        <div className="fr-legend">
          <span>Gán nhãn</span>
          <span>Dự đoán</span>
          {w && <span>Đề xuất nghe</span>}
        </div>
        <svg
          className="fr-plot"
          viewBox="0 0 900 236"
          role="img"
          aria-label="Mức hài lòng từ 0 đến 1 theo thời gian. Khoảng trống không có cửa sổ đủ điều kiện."
        >
          {[0, 0.25, 0.5, 0.75, 1].map((n) => (
            <path key={n} d={'M0 ' + y(n) + 'H900'} stroke="#2b4d63" />
          ))}
          {d.trace.map(([s], i) =>
            w?.[i] ? (
              <rect key={s} x={x(s)} y={8} width={x(2)} height={218} fill="#ffd69c" opacity={0.35 * w[i]} />
            ) : null,
          )}
          <path d={'M0 ' + y(d.threshold) + 'H900'} stroke="#f0b272" strokeDasharray="4 5" />
          <path d={path(1)} fill="none" stroke="#a7c4ff" strokeWidth={2.6} />
          <path d={path(col)} fill="none" stroke="#65f2cd" strokeWidth={2.6} />
          <path d={'M' + x(point[0] + 1) + ' 4V232'} stroke="white" />
        </svg>
        <input
          className="fr-slider"
          type="range"
          aria-label="Chọn cửa sổ thời gian"
          min={0}
          max={d.trace.length - 1}
          value={at}
          onChange={(e) => jump(Number(e.target.value))}
        />
        <div className="ev-cards">
          <div>
            Mốc nghe
            <strong>
              {clock(point[0])}–{clock(point[0] + 2)}
            </strong>
          </div>
          <div>
            Nhãn / dự đoán
            <strong>
              {dec(point[1])} / {dec(value(point))}
            </strong>
          </div>
          <div>
            Xác suất được chọn<strong>{pct(w?.[at] ?? null)}</strong>
          </div>
        </div>
        <p>
          Trục dọc từ 0 đến 1. Nét đứt là ngưỡng thấp. Khoảng trống giữ nguyên thời gian. Khi bằng điểm ở
          biên, phần ngân sách còn lại được chia đều.
        </p>
        {ci ? (
          <p className="ev-warn">
            Chênh lệch recall so với {method === 'acoustic' ? 'trung bình train' : 'âm học'} trên {ci.n} cuộc
            · {ci.delta === null ? 'chưa có mẫu' : (100 * ci.delta).toFixed(2) + ' điểm %'}.{' '}
            {ci.ci95
              ? 'Khoảng 95% ghép cặp theo cuộc [' +
                ci.ci95.map((n) => (100 * n).toFixed(2)).join(', ') +
                '] điểm %.'
              : 'Chưa đủ cuộc để ước lượng khoảng.'}
          </p>
        ) : (
          <p>Bản v1 chưa lưu khoảng tin cậy và vùng nghe. Dùng kết quả v2 để xem thêm.</p>
        )}
        <small>Nguồn {d.fingerprint.slice(0, 16)}</small>
      </section>
    </>
  )
}
function Funnel({ data: d }: { data: z.infer<typeof diagnostics> }) {
  return (
    <section className="ev-section">
      <small>
        ONEVOICE · {d.n} CUỘC TỔNG HỢP · {d.source.slice(0, 12)}
      </small>
      <h2>Vì sao cảm xúc chưa tạo thêm gợi ý?</h2>
      <div className="ev-scroll">
        <table>
          <thead>
            <tr>
              {[
                'Nguồn vai',
                'Đã gán / tổng',
                'Khách',
                'Tự chốt KH',
                'Tiêu cực',
                'Sự kiện',
                'Mốc SER',
                'Trong đó chỉ nhắc nghe',
                'Cuộc có mốc',
                'Đúng thêm',
                'Sai thêm',
                'Vai đúng / đối chiếu',
              ].map((t) => (
                <th key={t}>{t}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {d.methods.map((m) => (
              <tr key={m.method}>
                <th>{names[m.method]}</th>
                {[
                  m.assigned + '/' + m.turns,
                  m.customers,
                  m.usable,
                  m.negative,
                  m.events,
                  m.emotion,
                  m.prompts ?? '—',
                  m.cueCalls,
                  m.comparison.won,
                  m.comparison.lost,
                  m.roleCompared ? m.roleCorrect + '/' + m.roleCompared : '—',
                ].map((n, i) => (
                  <td key={i}>{n}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        Cùng lời ASR, chỉ thay nguồn vai trong phân tích ngoại tuyến. Ghép theo kịch bản có dùng tham chiếu.
        Các vai dự đoán cần được nghe lại.
      </p>
      {d.methods
        .filter((m) => m.method === (d.methods.some((x) => x.method === 'verified') ? 'verified' : 'worker'))
        .map((m) => (
          <p className="ev-warn" key={m.method}>
            {m.cueCalls
              ? 'Có khác biệt về gợi ý. Cần đo thời gian và bằng chứng bằng hai nhóm độc lập.'
              : 'C và D có cùng gợi ý. Chưa thể đo tác dụng của cảm xúc trên đợt này.'}
          </p>
        ))}
      <h2>Sai số theo nhãn độc lập</h2>
      {d.calibration.some((x) => x.n) ? (
        d.calibration.map((x) => (
          <p key={x.name}>
            {{ forced: 'Buộc dự đoán', auto: 'Tự chốt', abstain: 'Từ chối' }[x.name]} · {x.n} lượt · Sai{' '}
            {pct(x.risk)} · ECE {dec(x.ece)}
          </p>
        ))
      ) : (
        <p>Chưa có nhãn cảm xúc độc lập. Không thể suy ra độ chính xác từ tỷ lệ tự chốt.</p>
      )}
    </section>
  )
}
const shiftArm = z.object({
  found: count,
  missed: count,
  unmatched: count,
  criticalMissed: count,
  visited: count,
  unvisited: count,
  seconds: z.number().positive().max(1800),
  recall: unit.nullable(),
})
const shift = z
  .object({
    schema: z.literal('isemotalk.shift-result.v1'),
    budgetSeconds: z.literal(1800),
    study: digest,
    goldSha256: digest,
    roleSource: z.enum(['worker', 'verified']),
    calls: count.min(2).max(32),
    events: count,
    critical: count,
    arms: z.object({ C: shiftArm, D: shiftArm }),
    net: z.number().int(),
    added: count,
    lost: count,
    fullDuration: z.boolean(),
    differences: z
      .array(
        z.object({
          call: count.positive(),
          event: count.positive(),
          critical: z.boolean(),
          at: z.number().min(0).max(601),
          foundBy: z.enum(['C', 'D', 'neither']),
        }),
      )
      .max(5000),
  })
  .refine(
    (r) =>
      r.added - r.lost === r.net &&
      r.net === r.arms.D.found - r.arms.C.found &&
      r.fullDuration === Object.values(r.arms).every((a) => a.seconds === 1800) &&
      Object.values(r.arms).every(
        (a) =>
          a.found + a.missed === r.events &&
          a.visited + a.unvisited === r.calls &&
          a.criticalMissed <= a.missed &&
          a.criticalMissed <= r.critical &&
          (r.events
            ? a.recall !== null && Math.abs(a.recall - a.found / r.events) < 1e-7
            : a.recall === null),
      ) &&
      r.differences.every((x) => x.call <= r.calls) &&
      r.differences.filter((x) => x.foundBy === 'D').length === r.added &&
      r.differences.filter((x) => x.foundBy === 'C').length === r.lost &&
      r.differences.filter((x) => x.foundBy !== 'D').length === r.arms.D.missed,
  )
function ShiftResult({ data: d }: { data: z.infer<typeof shift> }) {
  return (
    <section className="ev-section">
      <small>
        {d.calls} CUỘC · {d.events} SỰ KIỆN · {d.critical} NGHIÊM TRỌNG ·{' '}
        {d.roleSource === 'verified' ? 'VAI ĐÃ DUYỆT' : 'VAI TỪ WORKER'}
      </small>
      <h2>
        D tìm thêm {d.added} và bỏ lỡ {d.lost} sự kiện mà C tìm được
      </h2>
      <p>
        Chênh lệch ròng {d.net > 0 ? '+' : ''}
        {d.net}. Mỗi phương pháp có một người duyệt. Kết quả còn phụ thuộc người nghe.
      </p>
      {!d.fullDuration && (
        <p className="ev-warn">
          Ít nhất một người duyệt đã hết cuộc trước 30 phút. Chỉ so sánh trong tập đã giao.
        </p>
      )}
      <div className="ev-scroll">
        <table>
          <thead>
            <tr>
              {[
                'Cách nghe',
                'Thời gian',
                'Đã mở',
                'Tìm thấy',
                'Bỏ sót',
                'Sót nghiêm trọng',
                'Mốc sai',
                'Recall',
              ].map((k) => (
                <th key={k}>{k}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Object.entries(d.arms).map(([name, a]) => (
              <tr key={name}>
                <th>{name === 'C' ? 'C · Từ khóa' : 'D · Thêm cảm xúc'}</th>
                <td>{clock(a.seconds)}</td>
                <td>{a.visited}</td>
                <td>{a.found}</td>
                <td>{a.missed}</td>
                <td>{a.criticalMissed}</td>
                <td>{a.unmatched}</td>
                <td>{pct(a.recall)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <details>
        <summary>Xem mốc bị bỏ sót ở ít nhất một phương pháp ({d.differences.length})</summary>
        {d.differences.map((v, i) => (
          <p key={i}>
            Cuộc {v.call} · {clock(v.at)} · sự kiện {v.event} {v.critical ? '· nghiêm trọng' : ''} ·{' '}
            {v.foundBy === 'neither' ? 'Cả hai bỏ sót' : 'Chỉ ' + v.foundBy + ' tìm thấy'}
          </p>
        ))}
      </details>
    </section>
  )
}
export function FieldLab() {
  const [data, set] = useState<z.infer<typeof fr> | z.infer<typeof diagnostics> | z.infer<typeof shift>>()
  const [err, warn] = useState('')
  async function read(file: File) {
    set(undefined)
    warn('')
    try {
      if (file.size > 3000000) throw Error()
      const r = JSON.parse(await file.text())
      set(
        r.schema === 'isemotalk.shift-result.v1'
          ? shift.parse(r)
          : r.schema === 'isemotalk.pilot.v1'
            ? diagnostics.parse(r)
            : fr.parse(r),
      )
    } catch {
      warn('Kiểm tra định dạng, mẫu số và trục thời gian. Chọn tệp kết quả tối đa 3 MB.')
    }
  }
  return (
    <div className="ev">
      <section className="ev-section ev-top">
        <div>
          <small>PHÒNG THỬ NGHIỆM</small>
          <h2>AlloSat và vai người nói</h2>
          <p>Chọn fr-dev.json, diagnostics.json hoặc shift-result.json. Dữ liệu chỉ đọc tại máy.</p>
        </div>
        <label className="lab-upload">
          <FileChartColumn size={17} /> Mở phép đo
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
      </section>
      {err && <p role="alert">{err}</p>}
      {data ? (
        data.schema === 'isemotalk.shift-result.v1' ? (
          <ShiftResult data={data} />
        ) : data.schema === 'isemotalk.pilot.v1' ? (
          <Funnel data={data} />
        ) : (
          <Trace key={data.fingerprint} data={data} />
        )
      ) : (
        <div className="ev-guide">
          <div>
            <h3>01 · Vai</h3>
            <p>Đối chiếu lượt xác định được khách, lượt tự chốt và gợi ý thực sự đến được QA.</p>
          </div>
          <div>
            <h3>02 · Hài lòng</h3>
            <p>So dự đoán với nhãn tiếng Pháp trên cùng các khoảng 2 giây của cuộc gọi.</p>
          </div>
          <div>
            <h3>03 · Thời gian</h3>
            <p>Đo phiên QA 30 phút bằng lịch riêng. Tính cả vấn đề mà người duyệt chưa kịp nghe.</p>
          </div>
        </div>
      )}
    </div>
  )
}
