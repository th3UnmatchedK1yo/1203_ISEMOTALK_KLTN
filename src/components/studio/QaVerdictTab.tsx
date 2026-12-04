import { useState } from 'react'
import { AlertCircle, AlertTriangle, CheckCircle2, Info, Loader2, Save, ShieldCheck } from 'lucide-react'
import { ApiError } from '@/lib/api'
import { formatIsoDateShort } from '@/lib/callsQueue'
import {
  EMO_STATUS_LABEL_VI,
  OP_STATUS_LABEL_VI,
  REVIEW_STATUS_LABEL_VI,
  type ReviewDraftState,
} from '@/lib/contract'
import { EMO_STATUSES, OP_STATUSES, type CallDetail, type EmoStatus, type OpStatus, type UtteranceDto } from '@/types/api'
import { Button } from '@/components/ui/button'
import { getMomentDraftSafety, getQaCompletionBlockReason, getQaSaveBlockReason, paginateAuditLogs } from '@/lib/studioReviewTabs'
export { getQaCompletionBlockReason, getQaSaveBlockReason } from '@/lib/studioReviewTabs'

export interface QaVerdictTabProps {
  call: CallDetail
  draft: ReviewDraftState
  /** Projected utterances from previewDraftUtterances(call, draft). */
  projectedUtterances: UtteranceDto[]
  /** Exact pending utterance IDs from getDraftPendingResolutionIds(call, draft). */
  pendingResolutionIds: string[]
  isDirty: boolean
  hasOpenInlineEdit: boolean
  isSaving: boolean
  submitError: ApiError | Error | null
  onChangeAssessments: (patch: { opStatus?: OpStatus; emoStatus?: EmoStatus }) => void
  authenticatedActor?: string
  onChangeActor: (actor: string) => void
  onChangeOverallNote: (note: string) => void
  onJumpToUtterance: (utteranceId: string) => void
  onSaveDraft: () => void
  onCompleteReview: () => void
  onRequestReloadLatest?: () => void
  /** Parent can detect a newer server version before a write has been attempted. */
  versionConflict?: boolean
  /** Set for actual submitted mutations whose commit outcome could not be verified. */
  reconciliationRequired?: boolean
  onReconcileLatest?: () => void
  disabled?: boolean
}

const OP_STYLES: Record<OpStatus, string> = {
  unassessed: 'border-slate-300 bg-slate-100 text-slate-700',
  compliant: 'border-emerald-600 bg-emerald-600 text-white',
  minor_issue: 'border-amber-500 bg-amber-500 text-white',
  violation: 'border-rose-600 bg-rose-600 text-white',
}

const EMO_STYLES: Record<EmoStatus, string> = {
  unassessed: 'border-slate-300 bg-slate-100 text-slate-700',
  confirmed_calm: 'border-emerald-600 bg-emerald-600 text-white',
  customer_frustrated: 'border-amber-600 bg-amber-600 text-white',
  escalated_risk: 'border-rose-600 bg-rose-600 text-white',
}

function PendingLinks({ ids, onJump, label }: { ids: readonly string[]; onJump: (id: string) => void; label: string }) {
  const [page, setPage] = useState(1)
  const { pageItems, safePage, totalPages } = paginateAuditLogs(ids, page, 20)
  return <div className="space-y-2"><div className="flex flex-wrap gap-1.5">{pageItems.map(uid => <button key={uid} type="button" onClick={() => onJump(uid)} className="studio-num rounded border border-current/30 bg-white px-2 py-0.5 font-mono text-[11px] hover:underline">{label} {uid}</button>)}</div>
    {totalPages > 1 && <div className="flex items-center gap-2"><span>Trang {safePage}/{totalPages}</span><button type="button" disabled={safePage <= 1} onClick={() => setPage(safePage - 1)} className="rounded border px-2 py-0.5 disabled:opacity-40">Trước</button><button type="button" disabled={safePage >= totalPages} onClick={() => setPage(safePage + 1)} className="rounded border px-2 py-0.5 disabled:opacity-40">Sau</button></div>}
  </div>
}

export function QaVerdictTab({
  call,
  draft,
  projectedUtterances,
  pendingResolutionIds,
  isDirty,
  hasOpenInlineEdit,
  isSaving,
  submitError,
  onChangeAssessments,
  authenticatedActor,
  onChangeActor,
  onChangeOverallNote,
  onJumpToUtterance,
  onSaveDraft,
  onCompleteReview,
  onRequestReloadLatest,
  versionConflict = false,
  reconciliationRequired = false,
  onReconcileLatest,
  disabled = false,
}: QaVerdictTabProps) {
  const reviewedCount = projectedUtterances.filter((u) => u.review.decision !== null).length
  const apiErr = submitError instanceof ApiError ? submitError : null
  const isVersionConflict = versionConflict || call.id !== draft.callId || call.version !== draft.baseVersion || (apiErr?.status === 409 && apiErr.code === 'version_conflict')
  const isUnresolvedError = apiErr?.status === 409 && apiErr.code === 'unresolved_review'
  let mixedMomentRoleEdits = false
  let invalidDraft = false
  if (!isVersionConflict) {
    try { mixedMomentRoleEdits = getMomentDraftSafety(call, draft).mixedMomentRoleEdits }
    catch { invalidDraft = true }
  }
  const guard = { callStatus: call.status, pendingResolutionIds, hasOpenInlineEdit, isSaving, disabled,
    versionConflict: isVersionConflict, reconciliationRequired, mixedMomentRoleEdits, invalidDraft,
    alreadyReviewed: call.reviewStatus === 'reviewed', isDirty }
  const completeBlockReason = getQaCompletionBlockReason(guard)
  const saveBlockReason = getQaSaveBlockReason(guard)
  const canSaveDraft = saveBlockReason === null
  const canComplete = completeBlockReason === null
  const fieldsLocked = disabled || isSaving || call.status !== 'ready' || hasOpenInlineEdit || isVersionConflict || reconciliationRequired || invalidDraft

  return (
    <div className="space-y-4 text-xs">
      {/* Review Status & Draft Concurrency Header */}
      <div className="rounded-xl border border-slate-200 bg-slate-50/90 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-semibold text-slate-900">
            <ShieldCheck className="h-4 w-4 text-blue-600" />
            <span>Đã lưu: {REVIEW_STATUS_LABEL_VI[call.reviewStatus]}</span>
          </div>
          <span className="studio-num rounded bg-white px-2 py-0.5 font-mono text-[11px] text-slate-600">
            baseVersion v{draft.baseVersion}
          </span>
        </div>
        <div className="studio-num mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600">
          <span>
            Nhãn QA trong nháp: <strong className="text-slate-900">{reviewedCount}/{projectedUtterances.length}</strong> lượt
          </span>
          {call.reviewedAt && <span>Hoàn tất lúc: {formatIsoDateShort(call.reviewedAt)}</span>}
          {isDirty && <span className="font-medium text-blue-700">· Có thay đổi nháp chưa lưu</span>}
        </div>
      </div>

      {/* Independent Human Assessments Explanation */}
      <div className="flex items-start gap-2 rounded-lg border border-sky-200 bg-sky-50/70 px-3 py-2 text-[11px] text-sky-900">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-600" />
        <span>
          <strong>Quy trình Nhân viên (OP)</strong> và <strong>Cảm xúc Khách hàng (EMO)</strong> là hai đánh giá độc lập của QA, không tự
          động suy diễn từ đầu ra SER (khách bức xúc không đồng nghĩa nhân viên vi phạm SOP).
        </span>
      </div>

      {/* Block 1: OP Assessment */}
      <section className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
        <div>
          <h3 className="font-semibold text-slate-900">1. Đánh giá Quy trình Nhân viên (OP)</h3>
          <p className="text-[11px] text-slate-500">Đánh giá mức độ tuân thủ quy trình tổng đài (SOP) của nhân viên.</p>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          {OP_STATUSES.map((st) => {
            const active = draft.opStatus === st
            return (
              <button
                key={st}
                type="button"
                disabled={fieldsLocked}
                aria-pressed={active}
                onClick={() => onChangeAssessments({ opStatus: st })}
                className={`rounded-lg border px-2.5 py-2 text-left text-xs font-medium transition-colors disabled:opacity-40 ${
                  active ? OP_STYLES[st] : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                {OP_STATUS_LABEL_VI[st]}
              </button>
            )
          })}
        </div>
      </section>

      {/* Block 2: EMO Assessment */}
      <section className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
        <div>
          <h3 className="font-semibold text-slate-900">2. Kết luận Cảm xúc Khách hàng (EMO)</h3>
          <p className="text-[11px] text-slate-500">Đánh giá tổng thể của QA về trải nghiệm cảm xúc của khách trong cuộc gọi.</p>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          {EMO_STATUSES.map((st) => {
            const active = draft.emoStatus === st
            return (
              <button
                key={st}
                type="button"
                disabled={fieldsLocked}
                aria-pressed={active}
                onClick={() => onChangeAssessments({ emoStatus: st })}
                className={`rounded-lg border px-2.5 py-2 text-left text-xs font-medium transition-colors disabled:opacity-40 ${
                  active ? EMO_STYLES[st] : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                {EMO_STATUS_LABEL_VI[st]}
              </button>
            )
          })}
        </div>
      </section>

      {/* Block 3: Reviewer Name & Overall Note (raw whitespace preserved while typing) */}
      <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-3">
        <div className="space-y-1">
          <label htmlFor="qa-actor-input" className="font-medium text-slate-700">
            Người thẩm định
          </label>
          <input
            id="qa-actor-input"
            type="text"
            maxLength={120}
            disabled={fieldsLocked}
            value={authenticatedActor ?? draft.actor}
            readOnly={authenticatedActor !== undefined}
            onChange={(e) => onChangeActor(e.target.value)}
            placeholder="VD: qa_minh_huy"
            className="w-full rounded-md border border-slate-200 px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 disabled:bg-slate-50"
          />
          <p className="text-[10px] text-slate-400">
            {authenticatedActor !== undefined ? "Máy chủ ghi danh tính từ session đã xác thực, không tin actor do client gửi." : "Tên tự khai trong môi trường phát triển; không phải danh tính đã xác thực."}
          </p>
        </div>

        <div className="space-y-1">
          <label htmlFor="qa-overall-note" className="font-medium text-slate-700">
            Ghi chú thẩm định tổng thể
          </label>
          <textarea
            id="qa-overall-note"
            rows={3}
            maxLength={5000}
            disabled={fieldsLocked}
            value={draft.overallNote}
            onChange={(e) => onChangeOverallNote(e.target.value)}
            placeholder="Tóm tắt nguyên nhân khách bức xúc, đề xuất xử lý hoặc nhận xét chất lượng cuộc gọi..."
            className="w-full rounded-md border border-slate-200 px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 disabled:bg-slate-50"
          />
        </div>
      </section>

      {/* Pending Resolution Checklist */}
      {pendingResolutionIds.length > 0 && (
        <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-amber-950">
          <div className="flex items-start gap-2 font-semibold">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <span>Cần xử lý {pendingResolutionIds.length} lượt trước khi hoàn tất thẩm định</span>
          </div>
          <PendingLinks ids={pendingResolutionIds} onJump={onJumpToUtterance} label="Đi tới" />
        </div>
      )}

      {hasOpenInlineEdit && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
          <span>Bạn đang mở trình sửa inline trên một lượt thoại. Hãy bấm Áp dụng hoặc Hủy trước khi lưu.</span>
        </div>
      )}

      {/* Server Error Feedback (409 version_conflict / 409 unresolved_review / generic) */}
      {(submitError || isVersionConflict || reconciliationRequired) && (
        <div role="alert" className="space-y-2 rounded-xl border border-rose-300 bg-rose-50 p-3 text-rose-900">
          <div className="flex items-start gap-2 font-semibold">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
            <span>{submitError?.message ?? (isVersionConflict ? 'Snapshot đã cũ.' : 'Chưa xác nhận được kết quả lưu.')}</span>
          </div>

          {isVersionConflict && (
            <div className="space-y-2 text-[11px] text-rose-800">
              <p>
                Cuộc gọi trên máy chủ đã chuyển sang phiên bản{' '}
                <strong>{apiErr?.currentVersion != null ? `v${apiErr.currentVersion}` : 'mới hơn'}</strong>. Bản nháp hiện tại của bạn
                vẫn được giữ nguyên trên màn hình và không bị ghi đè tự động.
              </p>
              {onRequestReloadLatest && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={isSaving}
                  onClick={onRequestReloadLatest}
                  className="h-7 border-rose-300 bg-white text-xs text-rose-800 hover:bg-rose-100"
                >
                  Tải lại phiên bản mới nhất (xác nhận trước)
                </Button>
              )}
            </div>
          )}

          {reconciliationRequired && <div className="space-y-2 text-[11px]">
            <p>Lần ghi trước có thể đã commit dù mất phản hồi. Giữ nguyên nháp, kiểm tra phiên bản và nội dung trên máy chủ; không tự gửi lại.</p>
            {onReconcileLatest && <Button type="button" variant="outline" size="sm" disabled={isSaving} onClick={onReconcileLatest}>Đối chiếu máy chủ (giữ nháp)</Button>}
          </div>}
          {isUnresolvedError && apiErr?.utteranceIds && apiErr.utteranceIds.length > 0 && (
            <><p className="text-[11px]">Các ID máy chủ trả về ở lần lưu trước; cần đối chiếu với nháp hiện tại.</p><PendingLinks ids={apiErr.utteranceIds} onJump={onJumpToUtterance} label="Mở" /></>
          )}
        </div>
      )}

      {/* Save Draft & Complete Review Buttons (no auto-retry) */}
      <div className="space-y-2 pt-1">
        <div className="grid grid-cols-2 gap-2">
          <Button type="button" variant="outline" disabled={!canSaveDraft} onClick={onSaveDraft} className="gap-1.5 text-xs">
            {isSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            Lưu nháp
          </Button>
          <Button
            type="button"
            disabled={!canComplete}
            onClick={onCompleteReview}
            title={completeBlockReason ?? 'Hoàn tất thẩm định cuộc gọi này'}
            className="gap-1.5 bg-blue-600 text-xs text-white hover:bg-blue-500"
          >
            {isSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
            Hoàn tất thẩm định
          </Button>
        </div>
        <p className="text-[11px] text-slate-500">Lưu nháp sẽ ghi thay đổi lên máy chủ và chuyển trạng thái thẩm định sang đang thực hiện (không chỉ lưu cục bộ). Hoàn tất vẫn cần xử lý mọi lượt bị chặn theo hợp đồng backend.</p>
        {saveBlockReason && isDirty && saveBlockReason !== completeBlockReason && <p className="text-[11px] text-slate-500">Lưu: {saveBlockReason}</p>}
        {completeBlockReason && <p className="text-[11px] text-slate-500">{completeBlockReason}</p>}
      </div>
    </div>
  )
}