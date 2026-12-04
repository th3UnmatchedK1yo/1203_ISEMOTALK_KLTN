import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertCircle, ArrowRight, CheckCircle2, ChevronLeft, ChevronRight, FileJson, Loader2, RefreshCw, Search, Trash2, Upload } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useUploadModal } from '@/components/calls/UploadModalContext'
import { buildCallsListQuery, DEFAULT_QUEUE_STATE, formatIsoDateShort, getCallsPollingInterval, getStageLabelVi, hasActiveQueueFilters, isCallProcessing, isUncertainCreationError, createSubmissionGuard, type CallsQueueUiState, type QueuePresetTab, type QueueSortKey } from '@/lib/callsQueue'
import { EMOTION_LABEL_VI, EMO_STATUS_LABEL_VI, formatPercent01, formatRiskScore, formatSecondsClock, OP_STATUS_LABEL_VI, PRIORITY_LABEL_VI, PROCESSING_STATUS_LABEL_VI, PROVENANCE_LABEL_VI, REVIEW_STATUS_LABEL_VI } from '@/lib/contract'
import { getPreviewProgress } from '@/lib/callPreview'
import { canDeleteQueueCall, canRetryQueueCall, consumeCreatedCall, correctedQueuePage, loadCallsQueue, performQueueAction, queueActionFailure, queueLoadFailure, queuePageCount, QUEUE_ACTION_POLICY, type QueueCallAction } from '@/lib/queuePage'
import type { CallListItem, CallSource, ProcessingStatus } from '@/types/api'

const TABS: ReadonlyArray<{ value: QueuePresetTab; label: string }> = [
  { value: 'all', label: 'Tất cả' }, { value: 'attention', label: 'Cần thẩm định' },
  { value: 'abstain', label: 'Có ABSTAIN' }, { value: 'conflict', label: 'Có bất đồng' }, { value: 'unreviewed', label: 'Chưa duyệt' },
]
const SOURCE_LABELS: Record<CallSource, string> = { upload: 'Ghi âm', transcript_import: 'Ghi âm + transcript', results_import: 'Nhập kết quả' }
const SORT_LABELS: Record<QueueSortKey, string> = {
  date: 'Ngày gọi', risk: 'Điểm rủi ro', abstain: 'Số lượt ABSTAIN', conflict: 'Số lượt bất đồng', priority: 'Ưu tiên',
  negative: 'Tỷ lệ tiêu cực (model)', review: 'Trạng thái duyệt', status: 'Trạng thái xử lý', title: 'Tiêu đề', duration: 'Thời lượng', moments: 'Số điểm nóng',
}
const STATUS_COLOR: Record<ProcessingStatus, string> = {
  ready: 'bg-emerald-50 text-emerald-800', queued: 'bg-slate-100 text-slate-700', processing: 'bg-blue-50 text-blue-800', failed: 'bg-rose-50 text-rose-800',
}
const EMOTION_COLOR = { neutral: 'bg-slate-100 text-slate-700', happy: 'bg-emerald-100 text-emerald-800', sad: 'bg-blue-100 text-blue-800', angry: 'bg-rose-100 text-rose-800' } as const
const pill = 'inline-flex max-w-full rounded-md px-2 py-0.5 text-[11px] font-medium'
const callPath = (id: string) => `/calls/${encodeURIComponent(id)}`

function FilterSelect<T extends string>({ label, value, options, onChange, disabled = false }: {
  label: string; value: T; options: ReadonlyArray<{ value: T; label: string }>; onChange: (v: T) => void; disabled?: boolean
}) {
  return <label className="flex min-w-0 flex-col gap-1.5 text-xs font-medium text-slate-600">
    {label}
    <select value={value} disabled={disabled} onChange={e => onChange(e.target.value as T)} className="h-9 w-full min-w-0 rounded-md border border-slate-200 bg-white px-2.5 text-xs font-normal text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:bg-slate-100 disabled:opacity-60">
      {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  </label>
}
function optionsOf<T extends string>(labels: Record<T, string>): Array<{ value: T; label: string }> {
  return (Object.keys(labels) as T[]).map(value => ({ value, label: labels[value] }))
}
function filterOptions<T extends string>(labels: Record<T, string>): Array<{ value: T | 'all'; label: string }> {
  return [{ value: 'all', label: 'Tất cả' }, ...optionsOf(labels)]
}

function ProcessingCell({ call }: { call: CallListItem }) {
  const progress = getPreviewProgress(call.progress)
  return <div className="min-w-[125px] space-y-1.5">
    <span className={`${pill} ${STATUS_COLOR[call.status]}`}>{PROCESSING_STATUS_LABEL_VI[call.status]}</span>
    {isCallProcessing(call.status) ? <>
      <div className="text-[11px] text-slate-500">{call.status === 'queued' ? 'Đang xếp hàng' : getStageLabelVi(call.stage)}</div>
      {progress === null ? <div className="text-xs text-slate-500">Tiến độ N/A</div> : <>
        <div role="progressbar" aria-label={`Tiến độ ${call.id}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress} className="h-1.5 overflow-hidden rounded-full bg-slate-100"><div className="h-full bg-blue-500" style={{ width: `${progress}%` }} /></div>
        <div className="studio-num text-[11px] text-slate-500">{Math.round(progress)}%</div>
      </>}
    </> : call.status === 'failed' ? <div title={call.error ?? undefined} className="max-w-[190px] break-words text-[11px] text-rose-700">{call.error || 'Chưa có chi tiết lỗi'}</div> : <div className="studio-num text-xs text-slate-700"><span className="font-medium">{formatRiskScore(call.riskScore)}</span> · {PRIORITY_LABEL_VI[call.priority]}</div>}
  </div>
}

type ActionTarget = { kind: QueueCallAction['kind']; id: string; title: string }
type Feedback = { kind: 'success' | 'error' | 'uncertain'; message: string }

export function CallsPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const client = useQueryClient()
  const { openUploadModal } = useUploadModal()
  const [queue, setQueue] = useState<CallsQueueUiState>(() => ({ ...DEFAULT_QUEUE_STATE }))
  const [searchInput, setSearchInput] = useState('')
  const [createdId, setCreatedId] = useState<string | null>(null)
  const [target, setTarget] = useState<ActionTarget | null>(null)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const consumedKey = useRef<string | null>(null)
  const submissionGuard = useRef(createSubmissionGuard())
  const actionTrigger = useRef<HTMLButtonElement | null>(null)
  const refreshButton = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    const transition = consumeCreatedCall(location.state)
    if (!transition || consumedKey.current === location.key) return
    consumedKey.current = location.key
    setQueue(transition.queue)
    setSearchInput('')
    setCreatedId(transition.id)
    setFeedback(null)
    void client.invalidateQueries({ queryKey: ['calls'] })
    navigate({ pathname: location.pathname, search: location.search, hash: location.hash }, { replace: true, state: null })
  }, [location, navigate, client])

  const params = buildCallsListQuery(queue)
  const callsQuery = useQuery({
    queryKey: ['calls', params], queryFn: ({ signal }) => loadCallsQueue(params, signal),
    refetchInterval: q => getCallsPollingInterval(q.state.data, q.state.status === 'error'),
    refetchIntervalInBackground: false, retry: false, networkMode: 'always',
    refetchOnWindowFocus: false, refetchOnReconnect: false, staleTime: 0,
  })
  const data = callsQuery.isError ? undefined : callsQuery.data
  // No previous-page placeholder rows. Clamp after filtering, deletion, or another client's changes.
  useEffect(() => {
    if (!data || callsQuery.isFetching || data.page !== queue.page || data.pageSize !== queue.pageSize) return
    const page = correctedQueuePage(data)
    if (page !== queue.page) setQueue(current => current.page === data.page ? { ...current, page } : current)
  }, [data, callsQuery.isFetching, queue.page, queue.pageSize])

  const actionMutation = useMutation({
    mutationFn: performQueueAction, ...QUEUE_ACTION_POLICY,
    onSuccess: (_result, action) => {
      setFeedback({ kind: 'success', message: action.kind === 'delete' ? `Đã xóa cuộc gọi ${action.id}.` : `Đã gửi yêu cầu xử lý lại ${action.id}.` })
      if (action.kind === 'delete') setCreatedId(id => id === action.id ? null : id)
    },
    onError: (error, action) => setFeedback({ kind: isUncertainCreationError(error) ? 'uncertain' : 'error', message: queueActionFailure(action, error) }),
    onSettled: async (_result, _error, action) => {
      try {
        await Promise.all([
          client.invalidateQueries({ queryKey: ['calls'] }),
          client.invalidateQueries({ queryKey: ['analytics'] }),
          client.invalidateQueries({ queryKey: ['call-detail', action.id], exact: true }),
        ])
      } finally {
        submissionGuard.current.release()
        setTarget(null)
      }
    },
  })
  const busy = actionMutation.isPending
  const activeCall = target ? data?.items.find(c => c.id === target.id) : undefined
  const canConfirm = Boolean(target && activeCall && !callsQuery.isFetching && !callsQuery.isError && !busy &&
    (target.kind === 'delete' ? canDeleteQueueCall(activeCall) : canRetryQueueCall(activeCall)))
  function confirmAction() {
    if (!canConfirm || !activeCall || !target || !submissionGuard.current.acquire()) return
    setFeedback(null)
    actionMutation.mutate({ kind: target.kind, id: activeCall.id, status: activeCall.status })
  }
  function change<K extends keyof CallsQueueUiState>(key: K, value: CallsQueueUiState[K]) {
    setQueue(current => ({ ...current, [key]: value, page: key === 'page' ? Number(value) : 1 }))
  }
  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); change('search', searchInput)
  }
  const reset = () => { setQueue({ ...DEFAULT_QUEUE_STATE }); setSearchInput('') }
  const refresh = () => { void callsQuery.refetch({ cancelRefetch: false }) }
  const counts = data?.counts
  const activeFilters = hasActiveQueueFilters(queue)
  const pageCount = data ? queuePageCount(data.total, data.pageSize) : 1
  const displayedPage = data?.page ?? queue.page
  const canReset = activeFilters || searchInput !== '' || queue.sort !== DEFAULT_QUEUE_STATE.sort || queue.dir !== DEFAULT_QUEUE_STATE.dir || queue.pageSize !== DEFAULT_QUEUE_STATE.pageSize || queue.page !== DEFAULT_QUEUE_STATE.page
  const kpis = [
    { label: 'Tổng cuộc gọi', value: counts?.total, tone: 'text-slate-900' },
    { label: 'Cần thẩm định', value: counts?.attention, tone: 'text-amber-700' },
    { label: 'Cần xem lại độ tin cậy', value: counts?.needsUncertaintyReview, tone: 'text-violet-700' },
    { label: 'Đang chờ / xử lý', value: counts?.processing, tone: 'text-blue-700' },
    { label: 'Lỗi', value: counts?.failed, tone: 'text-rose-700' },
  ]

  return <div className="space-y-4">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div><p className="text-xs font-medium uppercase tracking-wider text-slate-500">Operations / QA</p><h1 className="mt-1 text-2xl font-semibold tracking-tight text-slate-900">Hàng đợi thẩm định</h1><p className="mt-1 text-sm text-slate-500">Dữ liệu từ API và SQLite · Mở chi tiết để kiểm tra bằng chứng.</p></div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => openUploadModal('import')} className="gap-1.5"><FileJson className="h-4 w-4" />Nhập kết quả</Button>
        <Button type="button" size="sm" onClick={() => openUploadModal('upload')} className="gap-1.5 bg-blue-600 hover:bg-blue-700"><Upload className="h-4 w-4" />Tải ghi âm</Button>
      </div>
    </header>
    {createdId && <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900"><div className="flex items-center gap-2"><CheckCircle2 className="h-4 w-4 shrink-0" /><span>Đã tiếp nhận cuộc gọi <strong className="font-mono">{createdId}</strong>. Xem trạng thái thực tế trong chi tiết.</span></div><div className="flex items-center gap-3"><Link to={callPath(createdId)} className="inline-flex items-center gap-1 font-semibold underline underline-offset-2">Mở chi tiết <ArrowRight className="h-3.5 w-3.5" /></Link><button type="button" onClick={() => setCreatedId(null)} className="text-emerald-800 underline underline-offset-2">Ẩn</button></div></div>}
    {feedback && <div role={feedback.kind === 'success' ? 'status' : 'alert'} className={`flex flex-wrap items-start justify-between gap-2 rounded-lg border p-3 text-xs ${feedback.kind === 'success' ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : feedback.kind === 'uncertain' ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-rose-200 bg-rose-50 text-rose-900'}`}><span className="max-w-full break-words">{feedback.message}</span><button type="button" onClick={() => setFeedback(null)} className="underline underline-offset-2">Ẩn</button></div>}
    <section aria-label="Tổng quan toàn bộ dữ liệu" className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-xs font-semibold text-slate-600">Toàn bộ dữ liệu · Không phụ thuộc bộ lọc</h2><span className="text-[11px] text-slate-500">Cần xem lại độ tin cậy: ABSTAIN hoặc cờ bất đồng chưa duyệt</span></div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">{kpis.map(k => <div key={k.label} className="rounded-xl border border-slate-200 bg-white p-3.5"><p className="text-xs leading-snug text-slate-500">{k.label}</p><p className={`studio-num mt-1 text-2xl font-semibold ${k.tone}`}>{k.value ?? 'N/A'}</p></div>)}</div>
    </section>
    <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-3.5" aria-label="Bộ lọc cuộc gọi">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Bộ lọc nhanh">{TABS.map(t => <button key={t.value} type="button" aria-pressed={queue.tab === t.value} onClick={() => setQueue(current => ({ ...current, tab: t.value, review: t.value === 'unreviewed' ? 'all' : current.review, page: 1 }))} className={`rounded-md border px-3 py-1.5 text-xs font-medium ${queue.tab === t.value ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}>{t.label}</button>)}</div>
      <form onSubmit={submitSearch} className="flex flex-wrap items-end gap-2"><label className="flex min-w-[200px] flex-1 flex-col gap-1.5 text-xs font-medium text-slate-600">Tìm theo mã, tiêu đề, nhân viên, khách hàng<div className="relative"><Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" /><Input value={searchInput} onChange={e => setSearchInput(e.target.value)} placeholder="Ví dụ: CALL-0001" className="h-9 pl-9 text-sm" /></div></label><Button type="submit" size="sm" variant="outline" className="h-9">Tìm kiếm</Button><Button type="button" size="sm" variant="outline" className="h-9" disabled={!canReset} onClick={reset}>Đặt lại</Button></form>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
        <FilterSelect label="Ưu tiên" value={queue.priority} options={filterOptions(PRIORITY_LABEL_VI)} onChange={v => change('priority', v)} />
        <FilterSelect label="Xử lý" value={queue.status} options={filterOptions(PROCESSING_STATUS_LABEL_VI)} onChange={v => change('status', v)} />
        <FilterSelect label="Quy trình (OP)" value={queue.opStatus} options={filterOptions(OP_STATUS_LABEL_VI)} onChange={v => change('opStatus', v)} />
        <FilterSelect label="Cảm xúc QA (EMO)" value={queue.emoStatus} options={filterOptions(EMO_STATUS_LABEL_VI)} onChange={v => change('emoStatus', v)} />
        <FilterSelect label="Nguồn phân tích" value={queue.provenance} options={filterOptions(PROVENANCE_LABEL_VI)} onChange={v => change('provenance', v)} />
        <FilterSelect label="Nguồn nhập" value={queue.source} options={filterOptions(SOURCE_LABELS)} onChange={v => change('source', v)} />
        <FilterSelect label="Thẩm định" value={queue.tab === 'unreviewed' ? 'unreviewed' : queue.review} disabled={queue.tab === 'unreviewed'} options={filterOptions(REVIEW_STATUS_LABEL_VI)} onChange={v => change('review', v)} />
        <FilterSelect label="Sắp xếp" value={queue.sort} options={optionsOf(SORT_LABELS)} onChange={v => change('sort', v)} />
        <FilterSelect label="Thứ tự" value={queue.dir} options={[{ value: 'desc', label: 'Giảm dần' }, { value: 'asc', label: 'Tăng dần' }]} onChange={v => change('dir', v)} />
        <FilterSelect label="Số dòng / trang" value={String(queue.pageSize)} options={[15, 30, 50, 100].map(n => ({ value: String(n), label: String(n) }))} onChange={v => change('pageSize', Number(v))} />
      </div>
      <p className="text-[11px] text-slate-500">Tab ABSTAIN và Bất đồng gồm cả lượt đã duyệt. Điểm rủi ro chỉ là chỉ số ưu tiên xem xét, không phải xác suất vi phạm SOP. Tỷ lệ tiêu cực không có dữ liệu được hiển thị N/A; thứ tự sắp xếp do backend quyết định.</p>
    </section>
    <section className="overflow-hidden rounded-xl border border-slate-200 bg-white" aria-label="Danh sách cuộc gọi">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3"><div><h2 className="text-sm font-semibold text-slate-900">{data ? `${data.total} kết quả${activeFilters ? ' sau lọc' : ''}` : 'Danh sách cuộc gọi'}</h2><p className="text-[11px] text-slate-500">{callsQuery.isFetching ? 'Đang tải dữ liệu…' : data && getCallsPollingInterval(data) !== false ? 'Cập nhật khi có cuộc gọi đang xử lý' : 'Làm mới thủ công khi cần'}</p></div><Button ref={refreshButton} type="button" variant="outline" size="sm" disabled={callsQuery.isFetching} onClick={refresh} className="gap-1.5"><RefreshCw className={`h-3.5 w-3.5 ${callsQuery.isFetching ? 'animate-spin' : ''}`} />Tải lại</Button></div>
      {callsQuery.isError ? <div role="alert" className="m-4 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /><div><p className="font-medium">Không thể tải hàng đợi thật</p><p className="mt-1 text-xs">{queueLoadFailure(callsQuery.error)} Không sử dụng dữ liệu mẫu thay thế.</p></div></div> : !data ? <div role="status" className="flex min-h-40 items-center justify-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />Đang tải từ API...</div> : data.items.length === 0 ? <div className="flex min-h-40 flex-col items-center justify-center gap-2 p-5 text-center"><p className="text-sm font-medium text-slate-700">{data.total > 0 ? 'Đang điều chỉnh trang kết quả' : activeFilters ? 'Không có cuộc gọi khớp bộ lọc' : 'Chưa có cuộc gọi nào'}</p><p className="text-xs text-slate-500">{data.total > 0 ? 'Danh sách vừa thay đổi.' : activeFilters ? 'Thử đặt lại bộ lọc hoặc tìm kiếm khác.' : 'Tải ghi âm hoặc nhập kết quả để bắt đầu.'}</p>{data.total === 0 && <Button type="button" size="sm" variant="outline" onClick={activeFilters ? reset : () => openUploadModal('upload')}>{activeFilters ? 'Đặt lại bộ lọc' : 'Tải lên cuộc gọi'}</Button>}</div> : <div className="overflow-x-auto custom-scrollbar"><table className="w-full min-w-[910px] text-left text-xs"><thead className="bg-slate-50 text-[11px] font-semibold text-slate-600"><tr>{['Cuộc gọi', 'Xử lý / Rủi ro', 'Cảm xúc model', 'Độ tin cậy', 'Thẩm định QA', 'Hành động'].map(label => <th scope="col" key={label} className="px-3 py-3">{label}</th>)}</tr></thead><tbody className="divide-y divide-slate-100">{data.items.map(call => <tr key={call.id} className="align-top hover:bg-slate-50/70">
        <td className="min-w-[180px] max-w-[260px] px-3 py-3"><Link className="break-words text-sm font-semibold text-slate-900 hover:text-blue-700 hover:underline" to={callPath(call.id)}>{call.title || call.id}</Link><div className="studio-num mt-1 font-mono text-[11px] text-slate-500">{call.id}</div><div className="mt-1 break-words text-slate-600">NV: {call.agentName || 'N/A'} · KH: {call.customerName || 'N/A'}</div><div className="studio-num mt-1 text-[11px] text-slate-500">{formatIsoDateShort(call.callDate)} · {formatSecondsClock(call.duration)}</div><div className="mt-1.5 flex flex-wrap gap-1"><span className={`${pill} bg-slate-100 text-slate-700`}>{call.provenance === null ? 'Nguồn chưa rõ' : PROVENANCE_LABEL_VI[call.provenance]}</span><span className="text-[11px] text-slate-500">{SOURCE_LABELS[call.source]} · {call.hasAudio ? 'Có audio' : 'Không audio'}</span></div></td>
        <td className="px-3 py-3"><ProcessingCell call={call} /></td>
        <td className="min-w-[120px] px-3 py-3"><div>{call.status === 'ready' && call.dominantEmotion !== null ? <span className={`${pill} ${EMOTION_COLOR[call.dominantEmotion]}`}>{EMOTION_LABEL_VI[call.dominantEmotion]}</span> : <span className="text-slate-500">N/A</span>}</div><div className="studio-num mt-2 text-xs text-slate-600">Tiêu cực KH: <strong>{formatPercent01(call.status === 'ready' ? call.negativeRatio : null)}</strong></div>{call.status === 'ready' && call.dominantEmotion === null && <div className="mt-1 text-[11px] text-slate-500">Chưa đủ dữ liệu kết luận</div>}</td>
        <td className="min-w-[126px] px-3 py-3">{call.status === 'ready' ? <div className="studio-num space-y-1.5"><div><span className={`${pill} ${call.unreviewedAbstainCount > 0 ? 'badge-abstain' : 'bg-slate-100 text-slate-600'}`}>{call.unreviewedAbstainCount} / {call.abstainCount} ABSTAIN</span><p className="mt-0.5 text-[10px] text-slate-500">Chờ duyệt / tổng</p></div><span className={`${pill} ${call.conflictCount > 0 ? 'badge-conflict' : 'bg-slate-100 text-slate-600'}`}>{call.conflictCount} bất đồng</span><div className="text-[11px] text-slate-500">{call.momentCount} điểm nóng</div></div> : <span className="text-slate-500">N/A</span>}</td>
        <td className="min-w-[146px] px-3 py-3"><div className="space-y-1.5"><p className="font-medium text-slate-800">{REVIEW_STATUS_LABEL_VI[call.reviewStatus]}</p><p className="text-slate-600">OP: {OP_STATUS_LABEL_VI[call.opStatus]}</p><p className="text-slate-600">EMO: {EMO_STATUS_LABEL_VI[call.emoStatus]}</p><p className="studio-num text-[11px] text-slate-500">{call.reviewedCount}/{call.utteranceCount} lượt đã có verdict</p></div></td>
        <td className="min-w-[125px] px-3 py-3"><div className="flex flex-col items-start gap-1.5"><Link to={callPath(call.id)} className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1.5 font-medium text-slate-700 hover:border-blue-300 hover:text-blue-700">Xem chi tiết <ArrowRight className="h-3 w-3" /></Link>{canRetryQueueCall(call) && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={e => { actionTrigger.current = e.currentTarget; setTarget({ kind: 'retry', id: call.id, title: call.title }) }} className="h-7 gap-1 text-xs"><RefreshCw className="h-3 w-3" />Thử lại</Button>}<Button type="button" size="sm" variant="ghost" disabled={busy || !canDeleteQueueCall(call)} title={isCallProcessing(call.status) ? 'Không thể xóa khi đang xử lý' : undefined} onClick={e => { actionTrigger.current = e.currentTarget; setTarget({ kind: 'delete', id: call.id, title: call.title }) }} className="h-7 gap-1 text-xs text-rose-700 hover:text-rose-800"><Trash2 className="h-3 w-3" />Xóa</Button></div></td>
      </tr>)}</tbody></table></div>}
      {data && <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-4 py-3 text-xs text-slate-600"><span className="studio-num">{data.items.length ? `${(data.page - 1) * data.pageSize + 1}–${(data.page - 1) * data.pageSize + data.items.length} / ${data.total}` : `0 / ${data.total}`} kết quả</span><div className="flex items-center gap-2"><Button type="button" size="sm" variant="outline" aria-label="Trang trước" disabled={displayedPage <= 1 || callsQuery.isFetching} onClick={() => change('page', displayedPage - 1)}><ChevronLeft className="h-4 w-4" /></Button><span className="studio-num">Trang {displayedPage} / {pageCount}</span><Button type="button" size="sm" variant="outline" aria-label="Trang sau" disabled={displayedPage >= pageCount || callsQuery.isFetching} onClick={() => change('page', displayedPage + 1)}><ChevronRight className="h-4 w-4" /></Button></div></footer>}
    </section>
    <Dialog open={target !== null} onOpenChange={open => { if (!open && !submissionGuard.current.isLocked() && !busy) setTarget(null) }}>
      <DialogContent onEscapeKeyDown={e => { if (submissionGuard.current.isLocked() || busy) e.preventDefault() }} onPointerDownOutside={e => { if (submissionGuard.current.isLocked() || busy) e.preventDefault() }} onCloseAutoFocus={e => { e.preventDefault(); if (actionTrigger.current?.isConnected && !actionTrigger.current.disabled) actionTrigger.current.focus(); else refreshButton.current?.focus(); actionTrigger.current = null }}>
        <DialogHeader><DialogTitle>{target?.kind === 'delete' ? 'Xác nhận xóa cuộc gọi' : 'Xác nhận xử lý lại'}</DialogTitle><DialogDescription>{target?.kind === 'delete' ? 'Xóa bản ghi cuộc gọi và lịch sử thẩm định, đồng thời yêu cầu xóa tệp âm thanh đính kèm. Không thể hoàn tác.' : 'Gửi lại cuộc gọi lỗi vào hàng đợi xử lý. Kiểm tra trạng thái trước khi xác nhận.'}</DialogDescription></DialogHeader>
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm break-words"><strong>{target?.title || target?.id}</strong><div className="mt-1 font-mono text-xs text-slate-600">{target?.id}</div><div className="mt-1 text-xs text-slate-600">{activeCall ? PROCESSING_STATUS_LABEL_VI[activeCall.status] : 'Không còn trong trang kết quả hiện tại'}</div></div>
        {!busy && !canConfirm && <p role="status" className="text-xs text-amber-800">Chưa xác nhận được trạng thái phù hợp. Hãy đóng hộp thoại, tải lại danh sách và kiểm tra cuộc gọi.</p>}
        <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={() => { if (!submissionGuard.current.isLocked()) setTarget(null) }}>Hủy</Button><Button type="button" disabled={!canConfirm} onClick={confirmAction} className={target?.kind === 'delete' ? 'bg-rose-700 text-white hover:bg-rose-800' : 'bg-blue-600 hover:bg-blue-700'}>{busy ? 'Đang thực hiện…' : target?.kind === 'delete' ? 'Xóa cuộc gọi' : 'Thử lại'}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
}
