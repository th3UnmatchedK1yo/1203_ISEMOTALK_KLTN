import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Flame, Info, Play, Sparkles, ThumbsDown, ThumbsUp, TrendingDown, TrendingUp } from 'lucide-react'
import {
  EMOTION_LABEL_VI,
  formatDecimal,
  formatPercent01,
  formatRiskScore,
  formatSecondsClock,
  PRIORITY_LABEL_VI,
  PROVENANCE_LABEL_VI,
} from '@/lib/contract'
import type { CallDetail, MomentDto, MomentReviewPatch, MomentType } from '@/types/api'
import { nextMomentRelevance, resolveMomentDraftView, paginateAuditLogs } from '@/lib/studioReviewTabs'
export { nextMomentRelevance, resolveMomentDraftView } from '@/lib/studioReviewTabs'
export type { ResolvedMomentView } from '@/lib/studioReviewTabs'

export interface MomentsAndSummaryTabProps {
  /** Committed server call snapshot (summary & critical moments are stored model evidence). */
  call: CallDetail
  /** Unsaved per-moment draft overrides keyed by moment.id. */
  draftMoments: Record<string, MomentReviewPatch>
  /** True if the reviewer has uncommitted transcript or speaker edits in the draft. */
  hasTranscriptDraftChanges?: boolean
  hasSpeakerDraftChanges?: boolean
  onPatchMoment: (momentId: string, patch: MomentReviewPatch) => void
  onSeekMoment: (moment: MomentDto) => void
  /** Parent must explicitly confirm before discarding all unsaved moment patches. */
  onDiscardMomentDrafts?: () => void
  disabled?: boolean
}

const MOMENT_META: Record<MomentType, { label: string; badge: string }> = {
  escalation: { label: 'Leo thang cảm xúc', badge: 'border-rose-200 bg-rose-50 text-rose-700' },
  recovery: { label: 'Hồi phục tích cực', badge: 'border-emerald-200 bg-emerald-50 text-emerald-700' },
  sustained_negative: { label: 'Tiêu cực kéo dài', badge: 'border-orange-200 bg-orange-50 text-orange-800' },
  modality_disagreement: { label: 'Bất đồng âm thanh–văn bản', badge: 'border-violet-200 bg-violet-50 text-violet-700' },
  high_confidence_change: { label: 'Biến động độ tin cậy cao', badge: 'border-sky-200 bg-sky-50 text-sky-700' },
}

export function MomentsAndSummaryTab({
  call,
  draftMoments,
  hasTranscriptDraftChanges = false,
  hasSpeakerDraftChanges = false,
  onPatchMoment,
  onSeekMoment,
  onDiscardMomentDrafts,
  disabled = false,
}: MomentsAndSummaryTabProps) {
  const resolvedList = useMemo(
    () => call.moments.map((m) => ({ moment: m, view: resolveMomentDraftView(m, draftMoments) })),
    [call.moments, draftMoments],
  )

  const [page, setPage] = useState(1)
  const { pageItems, safePage, totalPages } = paginateAuditLogs(resolvedList, page, 20)
  useEffect(() => setPage(1), [call.id, call.version])
  const canEdit = !disabled && call.status === 'ready' && !hasSpeakerDraftChanges
  const canReset = !disabled && call.status === 'ready'
  const dirtyCount = resolvedList.filter(({ view }) => view.isDirty).length
  const hasPredictedCustomer = call.utterances.some(u => u.speaker === 'customer' && u.fused !== null)
  const summaryScope = hasPredictedCustomer ? 'Khách hàng' : 'Nhánh dự phòng: các người nói (không có dự đoán KH)'

  return (
    <div className="space-y-4 text-xs">
      {/* Draft Evidence Freshness Notice (no fabricated recomputed scores or moments) */}
      {(hasTranscriptDraftChanges || hasSpeakerDraftChanges) && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5 text-[11px] text-amber-950"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
          <div className="space-y-1">
            <div className="font-semibold">Đang có chỉnh sửa nháp chưa lưu trên lượt thoại</div>
            <p>
              Tóm tắt, điểm ưu tiên và điểm nóng bên dưới thuộc <strong>snapshot máy chủ đã lưu</strong>, dùng dự đoán mô hình và vai đã lưu. Không tính lại từ nháp hoặc thay đổi xác suất sau khi sửa chữ.
            </p>
            {hasSpeakerDraftChanges && (
              <p className="text-amber-800">
                Đổi vai có thể làm thay đổi hoặc mất ID điểm nóng, kể cả khi ID cũ còn nhưng nội dung đã khác. Tạm khóa đánh giá điểm nóng. Hãy lưu đổi vai trước rồi đánh giá lại trên snapshot mới. Không tự xóa các nháp điểm nóng đã nhập.
              </p>
            )}
          </div>
        </div>
      )}

      {hasSpeakerDraftChanges && dirtyCount > 0 && (
        <div role="alert" className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-900">
          <p>Còn {dirtyCount} đánh giá điểm nóng chưa lưu. Không gửi đồng thời với đổi vai; hoàn tác một nhóm thay đổi có xác nhận trước khi lưu.</p>
          {onDiscardMomentDrafts && <button type="button" disabled={!canReset} onClick={onDiscardMomentDrafts} className="underline disabled:opacity-40">Xem xét bỏ nháp điểm nóng</button>}
        </div>
      )}
      {/* Stored Model Summary Card */}
      <section className="rounded-xl border border-slate-200 bg-white p-3.5">
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold text-slate-900">Tóm tắt bằng chứng mô hình (đã lưu)</h3>
            <p className="text-[11px] text-slate-500">
              Dựa trên dự đoán mô hình và vai người nói đã lưu (không phải kết luận QA). {summaryScope}.
            </p>
          </div>
          {call.provenance ? (
            <span className="rounded bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600">
              {PROVENANCE_LABEL_VI[call.provenance]}
            </span>
          ) : <span className="text-slate-500">Nguồn kết quả: N/A</span>}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-lg bg-slate-50 p-2.5">
            <div className="text-[10px] text-slate-500">Cảm xúc chủ đạo (Model)</div>
            <div className="mt-0.5 text-sm font-semibold text-slate-900">
              {call.dominantEmotion ? EMOTION_LABEL_VI[call.dominantEmotion] : 'N/A'}
            </div>
            {call.dominantEmotion == null && (
              <div className="mt-0.5 text-[10px] text-slate-500">Không có dự đoán khả dụng để tổng hợp</div>
            )}
          </div>

          <div className="rounded-lg bg-slate-50 p-2.5">
            <div className="text-[10px] text-slate-500">Tỷ lệ tiêu cực (Model)</div>
            <div className="studio-num mt-0.5 font-mono text-sm font-semibold text-slate-900">
              {formatPercent01(call.negativeRatio, 1)}
            </div>
            <div className="mt-0.5 text-[10px] text-slate-500">
              {call.negativeRatio == null ? 'Không có mẫu khả dụng' : 'Theo thời lượng lượt khả dụng (có trọng số tối thiểu 0,5s)'}
            </div>
          </div>

          <div className="rounded-lg bg-slate-50 p-2.5">
            <div className="text-[10px] text-slate-500">Điểm rủi ro ưu tiên (Heuristic)</div>
            <div className="studio-num mt-0.5 font-mono text-sm font-semibold text-slate-900">
              {formatRiskScore(call.riskScore)}
            </div>
            <div className="mt-0.5 text-[10px] text-slate-500">
              {PRIORITY_LABEL_VI[call.priority]} · không phải xác suất lỗi SOP
            </div>
          </div>

          <div className="rounded-lg bg-slate-50 p-2.5">
            <div className="text-[10px] text-slate-500">Top-1 confidence trung bình</div>
            <div className="studio-num mt-0.5 font-mono text-sm font-semibold text-slate-900">
              {formatPercent01(call.avgConfidence, 1)}
            </div>
            <div className="mt-0.5 text-[10px] text-slate-500">
              Trên tất cả lượt có fused, kể cả ABSTAIN. {call.abstainCount} ABSTAIN · {call.conflictCount} bất đồng
            </div>
          </div>
        </div>

        <div className="studio-num mt-2.5 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-2 text-[11px] text-slate-600">
          <span className="inline-flex items-center gap-1">
            <TrendingDown className="h-3.5 w-3.5 text-rose-500" />
            Leo thang: <strong className="text-slate-900">{call.escalationCount}</strong>
          </span>
          <span className="inline-flex items-center gap-1">
            <TrendingUp className="h-3.5 w-3.5 text-emerald-500" />
            Hồi phục: <strong className="text-slate-900">{call.recoveryCount}</strong>
          </span>
          <span className="inline-flex items-center gap-1">
            <Flame className="h-3.5 w-3.5 text-amber-500" />
            Khoảnh khắc: <strong className="text-slate-900">{call.momentCount}</strong>
          </span>
          <span className="text-slate-500">· Snapshot v{call.version}</span>
        </div>
      </section>

      {/* Critical Moments List with Nullable Relevance Review */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
            <Sparkles className="h-3.5 w-3.5 text-amber-500" />
            Khoảnh khắc quan trọng ({call.moments.length})
          </h3>
          <span className="text-[11px] text-slate-500">{call.hasAudio ? 'Bấm mốc giờ để tua tới' : 'Bấm mốc giờ để xem thời điểm'}</span>
        </div>

        {resolvedList.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 px-4 py-6 text-center text-slate-500">
            <Info className="mx-auto mb-1.5 h-5 w-5 text-slate-400" />
            Không phát hiện khoảnh khắc quan trọng nào trên dữ liệu mô hình đã lưu.
          </div>
        ) : (
          pageItems.map(({ moment, view }) => {
            const meta = MOMENT_META[moment.type]
            return (
              <div
                key={moment.id}
                className={`space-y-2 rounded-xl border bg-white p-3 ${
                  view.isDirty ? 'border-blue-300 ring-1 ring-blue-200' : 'border-slate-200'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onSeekMoment(moment)}
                      title={`${call.hasAudio ? 'Tua tới' : 'Xem mốc'} ${formatSecondsClock(moment.start)}`}
                      className="studio-num inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-700 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700"
                    >
                      {call.hasAudio && <Play className="h-2.5 w-2.5 fill-current" />}
                      {formatSecondsClock(moment.start)}–{formatSecondsClock(moment.end)}
                    </button>
                    <span className={`rounded border px-1.5 py-0.5 text-[11px] font-medium ${meta.badge}`}>{meta.label}</span>
                    {view.isDirty && (
                      <span className="rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-medium text-blue-700">Nháp</span>
                    )}
                  </div>
                  {moment.emotion && (
                    <span className="text-[11px] text-slate-500">
                      {moment.fromEmotion ? `${EMOTION_LABEL_VI[moment.fromEmotion]} → ` : ''}
                      <strong className="text-slate-800">{EMOTION_LABEL_VI[moment.emotion]}</strong>
                    </span>
                  )}
                </div>

                <p className="text-xs leading-relaxed text-slate-700">{moment.description}</p>

                {/* Nullable relevance selector: true / false / null */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2">
                  <span className="text-[11px] text-slate-500">
                    Đánh giá QA:{' '}
                    <strong className="text-slate-800">
                      {view.relevance === true
                        ? 'Liên quan'
                        : view.relevance === false
                          ? 'Không liên quan'
                          : 'Chưa đánh giá'}
                    </strong>
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={!canEdit}
                      aria-pressed={view.relevance === true}
                      onClick={() =>
                        onPatchMoment(moment.id, {
                          relevance: nextMomentRelevance(view.relevance, true),
                          note: view.note,
                        })
                      }
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-40 ${
                        view.relevance === true
                          ? 'border-emerald-600 bg-emerald-600 text-white'
                          : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      <ThumbsUp className="h-3 w-3" /> Liên quan
                    </button>
                    <button
                      type="button"
                      disabled={!canEdit}
                      aria-pressed={view.relevance === false}
                      onClick={() =>
                        onPatchMoment(moment.id, {
                          relevance: nextMomentRelevance(view.relevance, false),
                          note: view.note,
                        })
                      }
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-40 ${
                        view.relevance === false
                          ? 'border-rose-600 bg-rose-600 text-white'
                          : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      <ThumbsDown className="h-3 w-3" /> Không
                    </button>
                    {view.relevance !== null && (
                      <button
                        type="button"
                        disabled={!canEdit}
                        onClick={() => onPatchMoment(moment.id, { relevance: null, note: view.note })}
                        className="rounded-md px-1.5 py-1 text-[10px] text-slate-500 underline hover:text-slate-800 disabled:opacity-40"
                      >
                        Đặt lại
                      </button>
                    )}
                  </div>
                </div>

                {view.isDirty && <button type="button" disabled={!canReset} onClick={() => onPatchMoment(moment.id, { relevance: moment.relevance, note: moment.note })} className="text-[11px] text-blue-700 underline disabled:opacity-40">Hoàn tác nháp điểm nóng này</button>}
                {/* Raw moment note (preserves whitespace while typing; trimmed on submit) */}
                <div>
                  <label htmlFor={`moment-note-${moment.id}`} className="sr-only">
                    Ghi chú khoảnh khắc {moment.id}
                  </label>
                  <input
                    id={`moment-note-${moment.id}`}
                    type="text"
                    maxLength={2000}
                    disabled={!canEdit}
                    value={view.note}
                    onChange={(e) => onPatchMoment(moment.id, { relevance: view.relevance, note: e.target.value })}
                    placeholder="Ghi chú thêm về khoảnh khắc này (tùy chọn)..."
                    className="w-full rounded-md border border-slate-200 px-2.5 py-1.5 text-[11px] text-slate-800 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 disabled:bg-slate-50"
                  />
                </div>

                {moment.utteranceIds.length > 0 && (
                  <div className="studio-num text-[10px] text-slate-400">
                    Lượt liên quan: {moment.utteranceIds.slice(0, 12).join(', ')}{moment.utteranceIds.length > 12 ? ` (+${moment.utteranceIds.length - 12} lượt)` : ''} · {formatDecimal(moment.end - moment.start, 1)}s
                  </div>
                )}
              </div>
            )
          })
        )}
        {totalPages > 1 && <div className="flex items-center justify-between gap-2 text-slate-600" aria-label="Phân trang điểm nóng">
          <span>Trang {safePage}/{totalPages}</span><div className="flex gap-2">
          <button type="button" disabled={safePage <= 1} onClick={() => setPage(safePage - 1)} className="rounded border px-3 py-1 disabled:opacity-40">Trước</button>
          <button type="button" disabled={safePage >= totalPages} onClick={() => setPage(safePage + 1)} className="rounded border px-3 py-1 disabled:opacity-40">Sau</button>
          </div></div>}
      </section>
    </div>
  )
}