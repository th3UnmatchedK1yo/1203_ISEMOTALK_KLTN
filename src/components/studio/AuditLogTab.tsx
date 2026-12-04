import { useEffect, useMemo, useState } from 'react'
import { AlertCircle, ChevronLeft, ChevronRight, History, Loader2, RefreshCw } from 'lucide-react'
import { formatIsoDateShort } from '@/lib/callsQueue'
import type { AuditLogEntry } from '@/types/api'
import { Button } from '@/components/ui/button'
import { formatAuditPayloadSafe, getAuditActionLabelVi, paginateAuditLogs, getAuditLimit, validateStudioAuditLogs } from '@/lib/studioReviewTabs'
export { formatAuditPayloadSafe, getAuditActionLabelVi, paginateAuditLogs } from '@/lib/studioReviewTabs'

export interface AuditLogTabProps {
  /** Committed server audit entries ONLY — never includes unsaved draft mutations. */
  callId: string
  auditLogs: AuditLogEntry[]
  /** Exact limit requested from the server; default call detail includes up to 50. */
  requestedLimit?: number
  /** IDs in the pinned snapshot; old/deleted IDs remain read-only. */
  validUtteranceIds?: readonly string[]
  isLoading?: boolean
  errorMessage?: string | null
  hasUnsavedDraft?: boolean
  onRefresh?: () => void
  onSelectUtterance?: (utteranceId: string) => void
  pageSize?: number
}

export function AuditLogTab({
  callId,
  auditLogs,
  requestedLimit = 50,
  validUtteranceIds,
  isLoading = false,
  errorMessage = null,
  hasUnsavedDraft = false,
  onRefresh,
  onSelectUtterance,
  pageSize = 20,
}: AuditLogTabProps) {
  const [page, setPage] = useState(1)
  const limit = getAuditLimit(requestedLimit)
  const checked = useMemo(() => {
    try { return { items: validateStudioAuditLogs(auditLogs, callId, limit), error: null } }
    catch { return { items: [] as AuditLogEntry[], error: 'Nhật ký không đúng cuộc gọi hoặc dữ liệu không hợp lệ.' } }
  }, [auditLogs, callId, limit])
  const displayError = errorMessage ?? checked.error
  const validIds = useMemo(() => new Set(validUtteranceIds ?? []), [validUtteranceIds])
  const { pageItems, safePage, totalPages } = paginateAuditLogs(checked.items, page, pageSize)
  useEffect(() => setPage(1), [callId])

  return (
    <div className="space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/90 p-3">
        <div>
          <h3 className="flex items-center gap-1.5 font-semibold text-slate-900">
            <History className="h-4 w-4 text-slate-600" />
            Nhật ký thẩm định đã lưu {isLoading || displayError ? '' : `(${checked.items.length} bản ghi đã tải)`}
          </h3>
          <p className="mt-0.5 text-[11px] text-slate-500">
            Chỉ đọc thay đổi đã commit. Tối đa {limit} bản ghi mới nhất cho lần tải này; API giới hạn 200, không có tổng toàn bộ lịch sử. {checked.items.length === limit && 'Có thể còn bản ghi cũ hơn.'}
          </p>
        </div>
        {onRefresh && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isLoading}
            onClick={onRefresh}
            className="h-7 gap-1 bg-white px-2 text-[11px]"
          >
            <RefreshCw className={`h-3 w-3 ${isLoading ? 'animate-spin' : ''}`} />
            Làm mới
          </Button>
        )}
      </div>

      {hasUnsavedDraft && (
        <div className="rounded-lg border border-blue-200 bg-blue-50/70 px-3 py-2 text-[11px] text-blue-900">
          Bạn đang có thay đổi nháp chưa lưu — nhật ký audit chỉ cập nhật khi máy chủ commit thành công.
        </div>
      )}

      {isLoading ? (
        <div className="flex min-h-[180px] items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-500">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          Đang tải nhật ký audit từ máy chủ...
        </div>
      ) : displayError ? (
        <div role="alert" className="space-y-2 rounded-xl border border-rose-200 bg-rose-50 p-4 text-rose-900">
          <div className="flex items-center gap-2 font-semibold">
            <AlertCircle className="h-4 w-4 text-rose-600" />
            <span>Không thể tải lịch sử audit</span>
          </div>
          <p className="text-[11px] text-rose-800">{displayError}</p>
          {onRefresh && (
            <Button type="button" size="sm" variant="outline" onClick={onRefresh} className="h-7 bg-white text-xs">
              Thử tải lại
            </Button>
          )}
        </div>
      ) : pageItems.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 px-4 py-8 text-center text-slate-500">
          Không có bản ghi audit trong phản hồi của cuộc gọi này.
        </div>
      ) : (
        <div className="space-y-2">
          {pageItems.map((entry) => {
            const beforeText = formatAuditPayloadSafe(entry.before)
            const afterText = formatAuditPayloadSafe(entry.after)
            return (
              <div key={entry.id} className="rounded-xl border border-slate-200 bg-white p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold text-slate-900">{getAuditActionLabelVi(entry.action)}</span>
                    {entry.utteranceId &&
                      (onSelectUtterance && validIds.has(entry.utteranceId) ? (
                        <button
                          type="button"
                          onClick={() => onSelectUtterance(entry.utteranceId!)}
                          className="studio-num rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-medium text-blue-700 hover:bg-blue-50"
                        >
                          {entry.utteranceId}
                        </button>
                      ) : (
                        <span className="studio-num rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
                          {entry.utteranceId}
                        </span>
                      ))}
                  </div>
                  <span className="studio-num font-mono text-[10px] text-slate-500">
                    {formatIsoDateShort(entry.createdAt)}
                  </span>
                </div>

                <div className="mt-1 text-[11px] text-slate-500">
                  Người thao tác (tên tự khai): <strong className="text-slate-700">{entry.actor}</strong> · #{entry.id}
                </div>

                {(beforeText || afterText) && (
                  <details className="mt-2 rounded-lg border border-slate-100 bg-slate-50/80 px-2.5 py-1.5">
                    <summary className="cursor-pointer text-[11px] font-medium text-slate-600 hover:text-slate-900">
                      Xem trước thay đổi (before / after, có thể rút gọn)
                    </summary>
                    <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {(beforeText !== null || afterText !== null) && (
                        <div>
                          <div className="mb-0.5 text-[10px] font-semibold uppercase text-slate-500">Trước</div>
                          <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded bg-white p-1.5 font-mono text-[10px] text-slate-700">
                            {beforeText ?? 'null (không có giá trị)'}
                          </pre>
                        </div>
                      )}
                      {(beforeText !== null || afterText !== null) && (
                        <div>
                          <div className="mb-0.5 text-[10px] font-semibold uppercase text-slate-500">Sau</div>
                          <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded bg-white p-1.5 font-mono text-[10px] text-slate-700">
                            {afterText ?? 'null (không có giá trị)'}
                          </pre>
                        </div>
                      )}
                    </div>
                  </details>
                )}
              </div>
            )
          })}

          {totalPages > 1 && (
            <div className="flex items-center justify-between pt-1 text-[11px] text-slate-600">
              <span className="studio-num">
                Trang {safePage}/{totalPages}
              </span>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={safePage <= 1}
                  onClick={() => setPage(safePage - 1)}
                  className="h-7 px-2 text-xs"
                >
                  <ChevronLeft className="h-3.5 w-3.5" /> Trước
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage(safePage + 1)}
                  className="h-7 px-2 text-xs"
                >
                  Sau <ChevronRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}