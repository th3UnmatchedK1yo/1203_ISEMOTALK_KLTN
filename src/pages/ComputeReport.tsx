import { useRef, useState } from 'react'
import { Cpu, Upload } from 'lucide-react'
import { benchmarkSchema, compareCost, type Benchmark } from '@/lib/benchmark'

const groups = [
  ['asr', 'ASR và tách người nói'],
  ['shared', 'Thêm SER · dùng lại đặc trưng'],
  ['reencode', 'Thêm SER · mã hóa lại'],
] as const
const numeric = (x: number | null, digits = 1) =>
  x == null ? '—' : x.toLocaleString('vi-VN', { maximumFractionDigits: digits })
const signed = (x: number | null, digits = 1) => (x == null ? '—' : (x > 0 ? '+' : '') + numeric(x, digits))
function Measured({ r }: { r: Benchmark }) {
  const [price, setPrice] = useState('')
  const costs = compareCost(r, price.trim() ? Number(price) : null)
  const max = Math.max(...Object.values(r.profiles).map((p) => p.rtf))
  return (
    <>
      <div className="lab-block">
        <div className="lab-row">
          <h2>Thời gian xử lý một giờ ghi âm</h2>
          <span className="lab-tag">
            {r.mode === 'mock'
              ? 'Mô phỏng · Không dùng làm kết quả nghiên cứu'
              : r.hardware + ' · ' + r.device.toUpperCase()}
          </span>
        </div>
        <p>
          {r.recordings} bản ghi · {numeric(r.audio_seconds)} giây mỗi vòng · {r.repeats} vòng sau lần đầu ·{' '}
          {r.recordings * r.repeats} mẫu mỗi cấu hình.
        </p>
        {r.order && <p>Thứ tự chạy {r.order.join(' → ')}</p>}
        {groups.map(([key, label]) => (
          <div className="lab-bar compute-bar" key={key}>
            <span>{label}</span>
            <div>
              <i className={key} style={{ width: (r.profiles[key].rtf / max) * 100 + '%' }} />
            </div>
            <b>{numeric(r.profiles[key].rtf * 60, 2)} phút</b>
          </div>
        ))}
        <p>
          Hệ số thời gian thực (RTF) bằng tổng thời gian xử lý chia tổng thời lượng ghi âm. Thanh ngắn hơn
          nghĩa là xử lý nhanh hơn. Không tính thời gian xếp hàng, truyền tệp hoặc lần đầu nạp mô hình.
        </p>
        {!r.same_outputs && (
          <p role="alert">
            Nhãn cảm xúc hoặc quyết định tự nhận khác nhau giữa hai cách chạy SER. Chưa thể kết luận tốc độ
            cải thiện với cùng đầu ra.
          </p>
        )}
        {costs && (
          <>
            <label className="lab-price">
              Đơn giá máy (đồng/giờ)
              <input
                type="number"
                min="0"
                step="any"
                value={price}
                onChange={(e) => setPrice(e.currentTarget.value)}
                placeholder="Chưa nhập"
              />
            </label>
            <div className="lab-cols">
              <div>
                <small>Thêm SER dùng lại đặc trưng</small>
                <strong>{signed(costs.seconds)} s</strong>
                <p>Chênh lệch so với ASR trên một giờ ghi âm</p>
              </div>
              <div>
                <small>Chênh lệch chi phí ước tính</small>
                <strong>{costs.extra == null ? '—' : signed(costs.extra, 0) + ' ₫'}</strong>
                <p>Đơn giá máy nhân chênh lệch RTF</p>
              </div>
              <div>
                <small>Mức giảm thời gian</small>
                <strong>{costs.reduction == null ? '—' : signed(costs.reduction) + '%'}</strong>
                <p>Dùng lại đặc trưng so với mã hóa lại cho SER. Số âm nghĩa là chậm hơn.</p>
              </div>
            </div>
            <p>
              Chi phí giả định tính tiền theo giây máy bận. Máy thuê theo tháng hoặc dùng chung có thể khác.
              Đây là thời gian chạy worker, không phải số giây GPU thực sự bận.
            </p>
            {r.paired_95 ? (
              <div className="lab-block">
                <h2>Khoảng tin cậy 95% theo bản ghi</h2>
                <p>
                  Chi phí thời gian thêm SER trên một giờ âm thanh ·{' '}
                  {r.paired_95.extra_seconds.map((x) => signed(x, 2)).join(' đến ')} giây
                </p>
                {costs.extra != null && (
                  <p>
                    Chi phí máy tăng thêm ·{' '}
                    {r.paired_95.extra_seconds
                      .map((x) => signed((x * Number(price)) / 3600, 0))
                      .join(' đến ')}{' '}
                    ₫
                  </p>
                )}
                {r.paired_95.saving_pct && (
                  <p>
                    Giảm thời gian so với mã hóa lại ·{' '}
                    {r.paired_95.saving_pct.map((x) => signed(x, 2)).join(' đến ')}%
                  </p>
                )}
                <p>
                  Lấy mẫu lại 2.000 lần theo bản ghi, giữ chung các lần lặp. Khoảng chứa 0 chưa cho thấy chiều
                  thay đổi rõ. Chưa tính biến thiên do tải máy hoặc thứ tự chạy.
                </p>
              </div>
            ) : (
              <p>Cần bản đo mới với ít nhất 5 bản ghi riêng biệt để hiển thị khoảng tin cậy.</p>
            )}
          </>
        )}
      </div>
      <div className="lab-block">
        <h2>Độ trễ và bộ nhớ</h2>
        <div className="lab-table">
          <table>
            <thead>
              <tr>
                <th>Cấu hình</th>
                <th>Lần đầu (ms)</th>
                <th>P50 (ms)</th>
                <th>P95 (ms)</th>
                <th>ASR (ms)</th>
                <th>SER (ms)</th>
                <th>RTF</th>
                <th>Đã cấp (MiB)</th>
                <th>Đã giữ (MiB)</th>
              </tr>
            </thead>
            <tbody>
              {groups.map(([key, label]) => {
                const p = r.profiles[key]
                return (
                  <tr key={key}>
                    <th>{label}</th>
                    <td>{numeric(p.first_ms)}</td>
                    <td>{numeric(p.median_ms)}</td>
                    <td>{numeric(p.p95_ms)}</td>
                    <td>{numeric(p.asr_ms, 2)}</td>
                    <td>{numeric(p.ser_ms, 2)}</td>
                    <td>{numeric(p.rtf, 5)}</td>
                    <td>{numeric(p.peak_mib)}</td>
                    <td>{numeric(p.reserved_mib ?? null)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        <p>
          Lần đầu dùng bản ghi thứ nhất trong tiến trình mới. Các cột còn lại tính trên các lần sau. ASR và
          SER là trung vị theo bước. Hai cột VRAM là bộ nhớ đỉnh PyTorch cấp cho tensor và tổng bộ nhớ bộ cấp
          phát giữ trong tiến trình đo. Dấu gạch ngang chỉ dữ liệu chưa có.
        </p>
        {r.mode === 'real' && (
          <p>
            Tệp đầu vào {r.input_sha256.slice(0, 12)} · Mô hình {r.bundle_sha256?.slice(0, 12)} · Tách người
            nói {r.diarization === 'none' ? 'theo kênh nếu đủ điều kiện' : 'có Pyannote khi cần'} · Kênh nhân
            viên {r.agent_channel + 1} khi tách kênh.
          </p>
        )}
      </div>
    </>
  )
}

export function ComputeReport() {
  const [data, setData] = useState<Benchmark | null>(null)
  const [err, warn] = useState(false)
  const current = useRef(0)
  async function open(file?: File) {
    if (!file) return
    const id = ++current.current
    warn(false)
    setData(null)
    try {
      if (file.size > 100000) throw Error()
      const value = benchmarkSchema.parse(JSON.parse(await file.text()))
      if (current.current === id) setData(value)
    } catch {
      if (current.current === id) warn(true)
    }
  }
  return (
    <>
      <div className="lab-block">
        <div className="lab-row">
          <h2>
            <Cpu size={19} /> Chi phí xử lý bản ghi
          </h2>
          <label className="lab-upload">
            <Upload size={16} /> Mở benchmark.json
            <input
              type="file"
              className="sr-only"
              accept=".json"
              onChange={(e) => {
                void open(e.currentTarget.files?.[0])
                e.currentTarget.value = ''
              }}
            />
          </label>
        </div>
        <p>
          A/B/C/D đo công việc của người duyệt. Ba cấu hình ở đây đo thời gian của máy trên cùng bản ghi. Tệp
          được đọc ngay trên trình duyệt. Mở báo cáo không gửi dữ liệu lên máy chủ hay chạy GPU.
        </p>
        {!data && (
          <>
            <p>Để thử quy trình bằng dữ liệu mô phỏng trên CPU, chạy từ thư mục dự án.</p>
            <code>
              cd inference &amp;&amp; python3 -m app.benchmark --demo --out ../outputs/benchmark-demo
            </code>
          </>
        )}
        {err && (
          <p role="alert">
            Chọn benchmark.json do công cụ đo xuất, tối đa 100 KB. Tệp thiếu số liệu hoặc cấu hình không khớp.
          </p>
        )}
      </div>
      {data && <Measured r={data} />}
    </>
  )
}
