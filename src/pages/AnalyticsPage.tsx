import { STEPS, outcomes } from '../../shared/workflow'
import { useAuth } from '@/components/auth/AuthProvider'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts'
import { getAnalytics, analyticsCsvUrl, reviewsCsvUrl, feedbackJsonlUrl } from '@/lib/api'
import {
  EMOTION_LABEL_VI,
  OP_STATUS_LABEL_VI,
  EMO_STATUS_LABEL_VI,
  formatPercent01,
  formatRiskScore,
  PROVENANCE_LABEL_VI,
} from '@/lib/contract'
import {
  EMOTIONS,
  OP_STATUSES,
  EMO_STATUSES,
  type AnalyticsFilter,
  type AnalyticsResponse,
  type Provenance,
} from '@/types/api'
import { formatIsoDateShort } from '@/lib/callsQueue'
import { formatAuditPayloadSafe, getAuditActionLabelVi } from '@/lib/studioReviewTabs'
import { Button } from '@/components/ui/button'

const groups = [
  { key: 'modelCustomerEmotion', label: 'Mô hình gốc' },
  { key: 'customerEmotion', label: 'Kết hợp sau QA' },
  { key: 'humanCustomerEmotion', label: 'Chỉ lượt QA chấm' },
] as const
const tile = 'min-w-0 rounded-xl border bg-card p-4'
function Kpi({ label, value, detail }: { label: string; value: string | number; detail?: string }) {
  return (
    <div className={tile}>
      <p className="text-xs text-slate-400">{label}</p>
      <p className="text-2xl font-semibold tabular-nums">{value}</p>
      {detail && <p className="mt-1 text-xs text-slate-400">{detail}</p>}
    </div>
  )
}
export function AnalyticsPage() {
  const auth = useAuth()
  const [provenance, setProvenance] = useState<Provenance | ''>('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [filter, setFilter] = useState<AnalyticsFilter>({})
  const [formError, setFormError] = useState('')
  const [group, setGroup] = useState<(typeof groups)[number]['key']>('modelCustomerEmotion')
  const q = useQuery({
    queryKey: ['analytics', filter],
    queryFn: ({ signal }) => getAnalytics(filter, signal),
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  const apply = () => {
    if (from && to && from > to) {
      setFormError('Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.')
      return
    }
    setFormError('')
    setFilter({ ...(provenance ? { provenance } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}) })
  }
  return (
    <div className="space-y-4">
      <div className="analytics-heading">
        <span className="eyebrow">ISEmoTalk · Tổng quan</span>
        <h1 className="text-2xl font-semibold">Phân tích & độ tin cậy</h1>
        <p className="text-sm text-slate-400">
          Thống kê trên dữ liệu đã lưu. Độ chính xác cần được đo riêng trên tập kiểm thử.
        </p>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          apply()
        }}
        className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4"
      >
        <label className="text-xs">
          Nguồn dữ liệu
          <select
            value={provenance}
            onChange={(e) => setProvenance(e.target.value as Provenance | '')}
            className="block rounded border p-2"
          >
            <option value="">Tất cả</option>
            <option value="real">Mô hình thật</option>
            <option value="mock">Mô phỏng</option>
            <option value="imported">Đã nhập</option>
          </select>
        </label>
        <label className="text-xs">
          Từ ngày (UTC)
          <input
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            className="block rounded border p-2"
          />
        </label>
        <label className="text-xs">
          Đến ngày (UTC)
          <input
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            className="block rounded border p-2"
          />
        </label>
        <Button type="submit">Áp dụng</Button>
        <Button type="button" variant="outline" disabled={q.isFetching} onClick={() => void q.refetch()}>
          Làm mới
        </Button>
        {formError && <p role="alert">{formError}</p>}
      </form>
      <div className="flex flex-wrap gap-3 text-xs">
        <a className="underline" href={analyticsCsvUrl(filter)}>
          Analytics CSV (nguồn + ngày)
        </a>
        <a className="underline" href={reviewsCsvUrl({ provenance: filter.provenance })}>
          Reviews CSV (chỉ nguồn)
        </a>
        <a className="underline" href={feedbackJsonlUrl({ provenance: filter.provenance })}>
          Feedback JSONL (chỉ nguồn; không phải gold labels)
        </a>
      </div>
      {q.isPending ? (
        <p>Đang tải...</p>
      ) : q.isError ? (
        <p role="alert">{q.error.message}</p>
      ) : (
        <AnalyticsBody
          data={q.data}
          group={group}
          onGroup={setGroup}
          showGlobalAudit={auth.user?.role === 'admin'}
        />
      )}
    </div>
  )
}
function AnalyticsBody({
  data: d,
  group,
  onGroup,
  showGlobalAudit,
}: {
  data: AnalyticsResponse
  group: (typeof groups)[number]['key']
  showGlobalAudit: boolean
  onGroup: (g: (typeof groups)[number]['key']) => void
}) {
  const s = d.selective,
    m = d.modality,
    quality = d.modelQuality
  return (
    <>
      {d.workflow && (
        <section className="rounded-xl border bg-card p-4 space-y-3">
          <h2 className="font-semibold">Phiếu QA đã chốt · {d.workflow.complete}</h2>
          <p className="text-xs text-slate-400">
            Khung mẫu v1 · Tách riêng {d.workflow.legacy} cuộc đã chốt chưa có phiếu. Các con số dưới đây do
            người duyệt ghi nhận.
          </p>
          {!!d.workflow.complete && (
            <>
              <div className="flex flex-wrap gap-2">
                {Object.entries(outcomes).map(([key, label]) => (
                  <span className="rounded-lg bg-slate-800 p-2 text-xs" key={key}>
                    {label} <b>{d.workflow?.byOutcome[key]}</b>
                  </span>
                ))}
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[480px] text-left text-sm">
                  <thead>
                    <tr>
                      {['Tiêu chí', 'Đạt', 'Chưa đạt', 'Không áp dụng', 'Chưa đủ căn cứ'].map((v) => (
                        <th key={v} className="py-2 font-medium text-slate-400">
                          {v}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {d.workflow.items.map((a) => (
                      <tr key={a.key} className="border-t">
                        <td className="py-2">{STEPS.find((v) => v[0] === a.key)?.[1]}</td>
                        <td>{a.pass}</td>
                        <td>{a.miss}</td>
                        <td>{a.na}</td>
                        <td>{a.unclear}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      )}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Tổng cuộc gọi" value={d.totals.calls} detail={`${d.totals.utterances} lượt thoại`} />
        <Kpi
          label="Ưu tiên nghiệp vụ"
          value={d.attentionTotal}
          detail={`${d.labelQueueTotal} cuộc cần rà soát nhãn AI`}
        />
        <Kpi
          label="AUTO_ACCEPT"
          value={formatPercent01(s.autoAcceptRate, 1)}
          detail={`${s.autoAccept}/${s.decisionKnown} quyết định đã biết`}
        />
        <Kpi
          label="ABSTAIN"
          value={formatPercent01(s.abstainRate, 1)}
          detail={`${s.abstain}/${s.decisionKnown}; ${s.emptyConformal} tập rỗng`}
        />
      </div>
      <p className="text-xs text-slate-300">
        Nguồn: thật {d.provenance.real}, mock {d.provenance.mock}, nhập {d.provenance.imported}, chưa rõ{' '}
        {d.provenance.unknown}. {s.decisionUnknown} lượt chưa rõ quyết định; {s.unreviewedAbstain} ABSTAIN
        chưa xử lý. Mẫu số chọn lọc chỉ gồm quyết định đã biết.
      </p>
      {s.comparableAccepted !== undefined && (
        <section className={tile}>
          <h2 className="font-semibold">Đối chiếu các lượt AI tự nhận nhãn</h2>
          <p className="mt-1 text-sm">
            {s.comparableAccepted === 0 ? (
              'Chưa có lượt AUTO_ACCEPT đủ điều kiện đối chiếu.'
            ) : (
              <>
                <strong className="text-teal-200">
                  {formatPercent01(s.reviewedAcceptedMismatchRate, 1)}
                </strong>{' '}
                khác nhãn QA · {s.acceptedMismatches}/{s.comparableAccepted} lượt
              </>
            )}
          </p>
          <p className="mt-1 text-xs text-slate-400">
            Chỉ tính lượt đã được QA kiểm tra và giữ nguyên lời thoại. Mẫu do người duyệt chọn nên chưa thể
            suy ra tỷ lệ sai của toàn bộ cuộc gọi.
          </p>
        </section>
      )}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <section className={tile}>
          <h2 className="font-semibold">Cảm xúc khách hàng · số lượt</h2>
          <div className="my-3 flex flex-wrap gap-1">
            {groups.map((g) => (
              <button
                type="button"
                aria-pressed={group === g.key}
                className={`rounded px-2 py-1 text-xs ${group === g.key ? 'bg-blue-600 text-white' : 'bg-slate-800/60'}`}
                key={g.key}
                onClick={() => onGroup(g.key)}
              >
                {g.label}
              </button>
            ))}
          </div>
          {EMOTIONS.every((e) => !d[group][e]) ? (
            <div className="my-3 space-y-2 rounded-xl border p-4 text-sm">
              <strong>
                {group === 'humanCustomerEmotion'
                  ? 'Chưa có nhãn khách hàng do QA xác nhận.'
                  : 'Chưa đủ dữ liệu để vẽ phân bố cảm xúc của khách.'}
              </strong>
              {d.customerCoverage && (
                <>
                  <p>
                    Đầu vào có {d.customerCoverage.unknown} lượt chưa rõ vai. Trong{' '}
                    {d.customerCoverage.customer} lượt gán cho khách, mô hình từ chối chốt{' '}
                    {d.customerCoverage.abstained} lượt.
                  </p>
                  <p>Còn {d.customerCoverage.pending} lượt của khách cần kiểm tra sau khi cập nhật vai.</p>
                </>
              )}
              <Link className="inline-block text-teal-300 underline" to="/calls">
                Mở hàng đợi để kiểm tra vai và nghe lại
              </Link>
            </div>
          ) : (
            <div className="h-56">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={EMOTIONS.map((e) => ({ emotion: EMOTION_LABEL_VI[e], count: d[group][e] }))}>
                  <CartesianGrid stroke="#263449" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="emotion" tick={{ fontSize: 12, fill: '#94a3b8' }} />
                  <YAxis allowDecimals={false} tick={{ fill: '#94a3b8', fontSize: 12 }} />
                  <Tooltip
                    contentStyle={{
                      background: '#131e35',
                      border: '1px solid #334155',
                      borderRadius: 10,
                      color: '#f1f5f9',
                    }}
                    itemStyle={{ color: '#f1f5f9' }}
                    cursor={{ fill: 'rgba(148,163,184,0.08)' }}
                  />
                  <Bar dataKey="count" name="Lượt thoại" fill="#77d7c5" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
          <p className="text-xs text-slate-400">
            Mô hình gốc loại ABSTAIN. Sau QA ưu tiên nhãn người duyệt và loại các lượt chưa chốt. Tiêu cực KH
            sau QA theo số lượt{' '}
            {d.usableCustomerUtterances ? (
              <>
                {formatPercent01(d.finalCustomerNegativeRatio, 1)} (
                {d.customerEmotion.angry + d.customerEmotion.sad}/{d.usableCustomerUtterances} lượt có nhãn).
              </>
            ) : (
              'chưa xác định.'
            )}
          </p>
        </section>
        <section className={tile}>
          <h2 className="font-semibold">Ma trận OP × EMO</h2>
          <p className="mb-3 text-xs text-slate-400">
            Hai kết luận độc lập của QA. Không suy ra vi phạm từ cảm xúc.
          </p>
          <div className="overflow-auto">
            <table className="w-full text-xs">
              <thead>
                <tr>
                  <th>OP / EMO</th>
                  {EMO_STATUSES.map((e) => (
                    <th key={e} className="p-2">
                      {EMO_STATUS_LABEL_VI[e]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {OP_STATUSES.map((o) => (
                  <tr key={o}>
                    <th className="p-2 text-left">{OP_STATUS_LABEL_VI[o]}</th>
                    {EMO_STATUSES.map((e) => {
                      const cell = d.assessments.opVsEmoMatrix.find(
                        (c) => c.opStatus === o && c.emoStatus === e,
                      )
                      return (
                        <td
                          key={e}
                          className="border p-3 text-center"
                          style={{
                            backgroundColor:
                              cell && cell.count > 0
                                ? `rgba(37,99,235,${Math.min(0.22, (cell.count / Math.max(1, d.totals.calls)) * 0.3)})`
                                : undefined,
                          }}
                        >
                          {cell?.count ?? 0}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi
          label="Tỷ lệ xác nhận QA"
          value={formatPercent01(quality.confirmationRate, 1)}
          detail={`${quality.confirmed}/${quality.reviewed} lượt đã chấm`}
        />
        <Kpi
          label="Khớp nhãn mô hình"
          value={formatPercent01(quality.labelMatchRate, 1)}
          detail={`${quality.labelMatches}/${quality.comparableReviewed} lượt so sánh được`}
        />
        <Kpi
          label="Bất đồng JSD"
          value={formatPercent01(m.jsdConflictRate, 1)}
          detail={`${m.jsdConflicts}/${m.jsdAssessed} lượt đánh giá JSD`}
        />
        <Kpi
          label="Legacy / chưa rõ"
          value={`${m.legacyConflicts}/${m.legacyAssessed}`}
          detail={`${m.unknown} lượt chưa rõ; không gộp với JSD`}
        />
      </div>
      <p className="text-xs text-slate-400">
        Khớp nhãn loại trừ {quality.editedInputReviews} lượt đã sửa đầu vào; không phải unbiased accuracy. Tỷ
        lệ xác nhận khác tỷ lệ khớp nhãn.
      </p>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <section className={tile}>
          <h2 className="font-semibold">
            Ưu tiên nghiệp vụ ({d.attention.length}/{d.attentionTotal})
          </h2>
          <p className="mb-3 text-xs text-slate-400">
            Cuộc chưa hoàn tất có điểm ưu tiên cao hoặc QA ghi nhận vi phạm, rủi ro leo thang.
          </p>
          <div className="overflow-auto">
            <table className="w-full text-xs">
              <thead>
                <tr>
                  {['Cuộc gọi', 'Nguồn', 'Điểm KH', 'Tiêu cực KH (AI, theo giây)'].map((h) => (
                    <th key={h} className="p-2 text-left">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {d.attention.map((a) => (
                  <tr key={a.id} className="border-t">
                    <td className="p-2">
                      <Link
                        className="break-words text-blue-300 underline"
                        to={`/calls/${encodeURIComponent(a.id)}`}
                      >
                        {a.title}
                      </Link>
                    </td>
                    <td>{a.provenance ? PROVENANCE_LABEL_VI[a.provenance] : 'N/A'}</td>
                    <td>{formatRiskScore(a.riskScore)}</td>
                    <td>{formatPercent01(a.negativeRatio, 1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!d.attention.length && <p className="p-3 text-xs text-slate-400">Không có cuộc gọi ưu tiên.</p>}
        </section>
        <section className={tile}>
          <h2 className="font-semibold">
            Rà soát nhãn AI ({d.labelQueue.length}/{d.labelQueueTotal})
          </h2>
          <p className="mb-3 text-xs text-slate-400">
            Mỗi lượt ABSTAIN, bất đồng hoặc sửa lời chưa chốt chỉ tính một lần. Không cộng điểm ưu tiên.
          </p>
          <div className="overflow-auto">
            <table className="w-full text-xs">
              <thead>
                <tr>
                  {['Cuộc gọi', 'Lượt cần rà', 'ABSTAIN chưa chốt', 'Sửa lời chưa chốt'].map((h) => (
                    <th key={h} className="p-2 text-left">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {d.labelQueue.map((a) => (
                  <tr key={a.id} className="border-t">
                    <td className="p-2">
                      <Link
                        className="break-words text-blue-300 underline"
                        to={`/calls/${encodeURIComponent(a.id)}?mode=model`}
                      >
                        {a.title}
                      </Link>
                    </td>
                    <td>{a.pendingLabelCount}</td>
                    <td>{a.unreviewedAbstainCount}</td>
                    <td>{a.unreviewedEditedCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!d.labelQueue.length && <p className="p-3 text-xs text-slate-400">Không còn lượt cần rà nhãn.</p>}
        </section>
      </div>
      {showGlobalAudit && (
        <section className={tile}>
          <h2 className="font-semibold">Audit gần đây</h2>
          {d.recentAuditLogs.map((a) => (
            <details className="border-t py-2 text-xs" key={a.id}>
              <summary>
                {formatIsoDateShort(a.createdAt)} · {a.actor} · {getAuditActionLabelVi(a.action)} · {a.callId}
              </summary>
              <pre className="whitespace-pre-wrap break-all">{formatAuditPayloadSafe(a.after)}</pre>
            </details>
          ))}
          {!d.recentAuditLogs.length && <p>Chưa có lịch sử.</p>}
        </section>
      )}
    </>
  )
}
