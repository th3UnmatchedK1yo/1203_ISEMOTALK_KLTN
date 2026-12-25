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
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-700/80 bg-slate-800/60 p-3">
        <div>
          <h3 className="flex items-center gap-1.5 font-semibold text-slate-100">
            <History className="h-4 w-4 text-slate-300" />
            Nhật ký thẩm định đã lưu {isLoading || displayError ? '' : `(${checked.items.length} bản ghi đã tải)`}
          </h3>
          <p className="mt-0.5 text-xs text-slate-400">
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
            className="h-7 gap-1 bg-card px-2 text-xs"
          >
            <RefreshCw className={`h-3 w-3 ${isLoading ? 'animate-spin' : ''}`} />
            Làm mới
          </Button>
        )}
      </div>

      {hasUnsavedDraft && (
        <div className="rounded-lg border border-blue-500/30 bg-blue-500/10 px-3 py-2 text-xs text-blue-300">
          Bạn đang có thay đổi nháp chưa lưu — nhật ký audit chỉ cập nhật khi máy chủ commit thành công.
        </div>
      )}

      {isLoading ? (
        <div className="flex min-h-[180px] items-center justify-center rounded-xl border border-slate-700/80 bg-card text-slate-400">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          Đang tải nhật ký audit từ máy chủ...
        </div>
      ) : displayError ? (
        <div role="alert" className="space-y-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-rose-300">
          <div className="flex items-center gap-2 font-semibold">
            <AlertCircle className="h-4 w-4 text-rose-300" />
            <span>Không thể tải lịch sử audit</span>
          </div>
          <p className="text-xs text-rose-300">{displayError}</p>
          {onRefresh && (
            <Button type="button" size="sm" variant="outline" onClick={onRefresh} className="h-7 bg-card text-xs">
              Thử tải lại
            </Button>
          )}
        </div>
      ) : pageItems.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-700/80 bg-slate-800/60 px-4 py-8 text-center text-slate-400">
          Không có bản ghi audit trong phản hồi của cuộc gọi này.
        </div>
      ) : (
        <div className="space-y-2">
          {pageItems.map((entry) => {
            const beforeText = formatAuditPayloadSafe(entry.before)
            const afterText = formatAuditPayloadSafe(entry.after)
            return (
              <div key={entry.id} className="rounded-xl border border-slate-700/80 bg-card p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold text-slate-100">{getAuditActionLabelVi(entry.action)}</span>
                    {entry.utteranceId &&
                      (onSelectUtterance && validIds.has(entry.utteranceId) ? (
                        <button
                          type="button"
                          onClick={() => onSelectUtterance(entry.utteranceId!)}
                          className="studio-num rounded bg-slate-800/60 px-1.5 py-0.5 font-mono text-xs font-medium text-blue-300 hover:bg-blue-500/10"
                        >
                          {entry.utteranceId}
                        </button>
                      ) : (
                        <span className="studio-num rounded bg-slate-800/60 px-1.5 py-0.5 font-mono text-xs text-slate-300">
                          {entry.utteranceId}
                        </span>
                      ))}
                  </div>
                  <span className="studio-num font-mono text-xs text-slate-400">
                    {formatIsoDateShort(entry.createdAt)}
                  </span>
                </div>

                <div className="mt-1 text-xs text-slate-400">
                  Người thao tác (tên tự khai): <strong className="text-slate-200">{entry.actor}</strong> · #{entry.id}
                </div>

                {(beforeText || afterText) && (
                  <details className="mt-2 rounded-lg border border-slate-700/80 bg-slate-800/60 px-2.5 py-1.5">
                    <summary className="cursor-pointer text-xs font-medium text-slate-300 hover:text-slate-100">
                      Xem trước thay đổi (before / after, có thể rút gọn)
                    </summary>
                    <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {(beforeText !== null || afterText !== null) && (
                        <div>
                          <div className="mb-0.5 text-xs font-semibold uppercase text-slate-400">Trước</div>
                          <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded bg-card p-1.5 font-mono text-xs text-slate-200">
                            {beforeText ?? 'null (không có giá trị)'}
                          </pre>
                        </div>
                      )}
                      {(beforeText !== null || afterText !== null) && (
                        <div>
                          <div className="mb-0.5 text-xs font-semibold uppercase text-slate-400">Sau</div>
                          <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded bg-card p-1.5 font-mono text-xs text-slate-200">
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
            <div className="flex items-center justify-between pt-1 text-xs text-slate-300">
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