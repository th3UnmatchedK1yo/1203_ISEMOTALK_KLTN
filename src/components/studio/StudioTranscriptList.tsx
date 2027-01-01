import {decisionPolicy} from '../../../shared/decisionPolicy'
import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  Check,
  Edit3,
  Flag,
  Play,
  RotateCcw,
  Volume2,
  X,
} from 'lucide-react'
import { getPreviewConflictKind, getPreviewVerdict } from '@/lib/callPreview'
import {
  classifyMetadataKind,
  EMOTION_LABEL_VI,
  formatConformalSetVi,
  formatDecimal,
  formatPercent01,
  formatSecondsClock,
  isLowAsrHeuristic,
  SPEAKER_LABEL_VI,
  UI_LOW_ASR_HEURISTIC_THRESHOLD,
} from '@/lib/contract'
import { filterStudioUtterances, type TranscriptFilterKey } from '@/lib/studioTimeline'
import type { Emotion, Speaker, UtteranceDto, UtteranceReviewPatch } from '@/types/api'
import { Button } from '@/components/ui/button'
import { beginInlineEdit, buildInlineEditPatch, getTranscriptWindow, transcriptPageForSelection, unitMetric, type StudioInlineEdit } from '@/lib/studioEvidence'

export interface StudioTranscriptListProps {
  /** Projected utterances from previewDraftUtterances(call, draft) — never independently derived. */
  utterances: UtteranceDto[]
  /** Original utterances from pinned call snapshot, used to show dirty/edited indicators cleanly. */
  originalUtterances: UtteranceDto[]
  hasAudio: boolean
  /** Manually selected utterance for the right-hand Evidence Inspector (independent of playback). */
  selectedUtteranceId: string | null
  /** Utterances active at the current audio playhead (may contain multiple overlapping turns). */
  activeUtteranceIds: string[]
  /** Utterance IDs returned by HTTP 409 unresolved_review or current draft pending list. */
  unresolvedIds?: string[]
  filter: TranscriptFilterKey
  /** Parent-owned staged edit. Keep it across playback, filter changes and version conflicts. */
  inlineEdit: StudioInlineEdit | null
  onInlineEditChange: (edit: StudioInlineEdit | null) => void
  onFilterChange: (next: TranscriptFilterKey) => void
  /** Selects utterance for inspection ONLY — must NOT trigger duplicate seek commands. */
  onSelectUtterance: (utteranceId: string) => void
  /** Explicit audio seek/play action triggered only by the Play/Timestamp button. */
  onSeekUtterance: (utterance: UtteranceDto) => void
  /** Applies an explicit draft mutation through parent's patchDraftUtterance(call, draft, uid, patch). */
  onPatchUtterance: (utteranceId: string, patch: UtteranceReviewPatch) => void
  /** Optional callback to remove this utterance's unsaved draft entry cleanly. */
  onResetUtteranceDraft?: (utteranceId: string) => void
  disabled?: boolean
}

const EMOTION_DOT: Record<Emotion, string> = {
  neutral: 'bg-slate-400',
  happy: 'bg-emerald-500',
  sad: 'bg-indigo-500',
  angry: 'bg-red-500',
}

const EMOTION_BADGE: Record<Emotion, string> = {
  neutral: 'border-slate-700/80 bg-slate-800/60 text-slate-200',
  happy: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
  sad: 'border-indigo-500/30 bg-indigo-500/10 text-indigo-300',
  angry: 'border-red-500/30 bg-red-500/10 text-red-300',
}

const SPEAKER_BADGE: Record<Speaker, string> = {
  customer: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30',
  agent: 'bg-slate-800/60 text-slate-200 border-slate-700/80',
  unknown: 'bg-amber-500/10 text-amber-300 border-amber-500/30',
}

const FILTER_OPTIONS: Array<{ key: TranscriptFilterKey; label: string }> = [
  { key: 'all', label: 'Tất cả' },
  { key: 'pending', label: 'Chờ QA' },
  { key: 'conflict', label: 'Bất đồng' },
  { key: 'customer', label: 'Khách hàng' },
  { key: 'agent', label: 'Nhân viên' },
  { key: 'unknown', label: 'Chưa gán vai' },
  { key: 'flagged', label: 'Gắn cờ' },
]

export function StudioTranscriptList({
  utterances,
  originalUtterances,
  hasAudio,
  selectedUtteranceId,
  activeUtteranceIds,
  unresolvedIds = [],
  filter,
  inlineEdit,
  onInlineEditChange,
  onFilterChange,
  onSelectUtterance,
  onSeekUtterance,
  onPatchUtterance,
  onResetUtteranceDraft,
  disabled = false,
}: StudioTranscriptListProps) {
  const editingId = inlineEdit?.utteranceId ?? null
  const [editError, setEditError] = useState<string | null>(null)
  const [page, setPage] = useState(0)

  const originalById = useMemo(
    () => new Map(originalUtterances.map((u) => [u.id, u])),
    [originalUtterances],
  )
  const activeSet = useMemo(() => new Set(activeUtteranceIds), [activeUtteranceIds])
  const unresolvedSet = useMemo(() => new Set(unresolvedIds), [unresolvedIds])
  const hasUnknownSpeaker = useMemo(() => utterances.some((u) => u.speaker === 'unknown'), [utterances])

  const filtered = useMemo(() => filterStudioUtterances(utterances, filter), [utterances, filter])

  const selectedPage = transcriptPageForSelection(filtered, selectedUtteranceId)
  const selectedHidden = selectedUtteranceId !== null && selectedPage === null && utterances.some(u => u.id === selectedUtteranceId)
  // Explicit selection can navigate pages; playback changes never drive selection or pagination.
  useEffect(() => {
    if (selectedPage !== null) setPage(selectedPage)
    else setPage(0)
  }, [selectedUtteranceId, selectedPage, filter])

  const transcriptWindow = useMemo(() => getTranscriptWindow(filtered, utterances, page, editingId), [filtered, utterances, page, editingId])
  useEffect(() => { if (page !== transcriptWindow.page) setPage(transcriptWindow.page) }, [page, transcriptWindow.page])
  useEffect(() => { setEditError(null) }, [editingId])
  const orphanedEditor = editingId !== null && !utterances.some(u => u.id === editingId)

  const countsByFilter = useMemo(() => {
    const map: Record<TranscriptFilterKey, number> = {
      all: utterances.length,
      customer: filterStudioUtterances(utterances, 'customer').length,
      agent: filterStudioUtterances(utterances, 'agent').length,
      unknown: filterStudioUtterances(utterances, 'unknown').length,
      pending: filterStudioUtterances(utterances, 'pending').length,
      conflict: filterStudioUtterances(utterances, 'conflict').length,
      flagged: filterStudioUtterances(utterances, 'flagged').length,
    }
    return map
  }, [utterances])

  const startEditing = (u: UtteranceDto) => {
    if (disabled || inlineEdit !== null) return
    onSelectUtterance(u.id)
    onInlineEditChange(beginInlineEdit(u))
    setEditError(null)
  }

  const cancelEditing = () => {
    if (disabled) return
    onInlineEditChange(null)
    setEditError(null)
  }

  const commitEditing = (u: UtteranceDto) => {
    if (disabled || !inlineEdit) return
    const result = buildInlineEditPatch(u, inlineEdit, hasAudio, originalById.get(u.id)?.text ?? u.text)
    if (!result.ok) { setEditError(result.message); return }
    try {
      if (Object.keys(result.patch).length > 0) onPatchUtterance(u.id, result.patch)
      onInlineEditChange(null)
      setEditError(null)
    } catch (error) {
      setEditError(error instanceof Error ? error.message : 'Không thể áp dụng chỉnh sửa vào nháp.')
    }
  }

  const visibleItems = transcriptWindow.pinnedEdit ? [transcriptWindow.pinnedEdit, ...transcriptWindow.items] : transcriptWindow.items

  return (
    <section
      aria-label="Bản ghi hội thoại tương tác"
      className="flex h-full min-h-[420px] flex-col rounded-xl border border-slate-700/80 bg-card"
    >
      {/* Header & Filter Chips */}
      <div className="space-y-2.5 border-b border-slate-700/80 px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-slate-100">Bản ghi hội thoại</h2>
            <span className="studio-num rounded-full bg-slate-800/60 px-2 py-0.5 text-xs font-medium text-slate-300">
              {filtered.length}/{utterances.length} lượt
            </span>
          </div>
          {countsByFilter.pending > 0 && (
            <span className="studio-num badge-abstain rounded-full px-2.5 py-0.5 text-xs font-medium">
              {countsByFilter.pending} lượt chờ QA xử lý
            </span>
          )}
        </div>

        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Lọc lượt thoại">
          {FILTER_OPTIONS.filter((f) => f.key !== 'unknown' || hasUnknownSpeaker || filter === 'unknown').map((opt) => {
            const active = filter === opt.key
            const count = countsByFilter[opt.key]
            return (
              <button
                key={opt.key}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  onFilterChange(opt.key)
                  setPage(0)
                }}
                className={`studio-num inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  active ? 'bg-blue-600 text-white' : 'bg-slate-800/60 text-slate-300 hover:bg-slate-700/80'
                }`}
              >
                <span>{opt.label}</span>
                <span className={`text-xs ${active ? 'text-slate-300' : 'text-slate-400'}`}>({count})</span>
              </button>
            )
          })}
        </div>
      </div>

      {selectedHidden && (
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-700/80 px-4 py-2 text-xs text-slate-300">
          Lượt đang chọn nằm ngoài bộ lọc hiện tại.
          <button type="button" className="font-medium text-blue-300 underline" onClick={() => onFilterChange('all')}>Hiện lượt đang chọn</button>
        </div>
      )}
      {transcriptWindow.pinnedEdit && <p className="border-b border-blue-500/30 bg-blue-500/10 px-4 py-2 text-xs text-blue-300">Lượt đang sửa được ghim để không mất nội dung khi đổi bộ lọc hoặc trang.</p>}
      {inlineEdit && <p role="status" className="border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-300">Đang sửa một lượt. Áp dụng vào nháp hoặc hủy trước khi lưu, hoàn tất hoặc đổi cuộc gọi.</p>}
      {orphanedEditor && inlineEdit && (
        <div role="alert" className="space-y-2 border-b border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
          <p>Lượt đang sửa không còn trong snapshot. Nội dung vẫn được giữ để sao chép; chưa thể áp dụng.</p>
          <textarea aria-label="Nội dung chỉnh sửa được giữ lại" readOnly rows={3} value={inlineEdit.text} className="w-full rounded border border-rose-500/30 bg-card p-2" />
          <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={cancelEditing}>Hủy chỉnh sửa này</Button>
        </div>
      )}
      {/* Bounded page of utterances plus at most one pinned editor. */}
      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3.5 custom-scrollbar">
        {visibleItems.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <p className="text-sm font-medium text-slate-300">Không có lượt thoại nào khớp bộ lọc</p>
            {filter !== 'all' && (
              <Button variant="outline" size="sm" onClick={() => onFilterChange('all')} className="mt-2.5 text-xs">
                Hiển thị tất cả lượt
              </Button>
            )}
          </div>
        ) : (
          visibleItems.map((u) => {
            const isSelected = u.id === selectedUtteranceId
            const isPlayingActive = activeSet.has(u.id)
            const edit = inlineEdit?.utteranceId === u.id ? inlineEdit : null
            const isEditing = edit !== null
            const verdict = getPreviewVerdict(u)
            const conflictKind = getPreviewConflictKind(u)
            const metaKind = classifyMetadataKind(u)
            const isHighlightedUnresolved = unresolvedSet.has(u.id)
            const origSnap = originalById.get(u.id)
            const textChangedInDraft = !!origSnap && origSnap.text !== u.text
            const speakerChangedInDraft = !!origSnap && origSnap.speaker !== u.speaker
            const draftModified =
              Boolean(origSnap) &&
              (origSnap!.text !== u.text ||
                origSnap!.speaker !== u.speaker ||
                origSnap!.flagged !== u.flagged ||
                origSnap!.review.decision !== u.review.decision ||
                origSnap!.review.emotion !== u.review.emotion ||
                origSnap!.review.note !== u.review.note)

            const cardBorder = isSelected
              ? 'border-blue-500 bg-blue-500/10 ring-1 ring-blue-500/30'
              : isHighlightedUnresolved || verdict.pending
                ? 'border-amber-500/30 bg-amber-500/10 hover:border-amber-400'
                : isPlayingActive
                  ? 'border-sky-500/30 bg-sky-500/10'
                  : 'border-slate-700/80 bg-card hover:border-slate-700/80'

            return (
              <article
                key={u.id}
                data-utterance-id={u.id}
                data-unresolved={isHighlightedUnresolved || verdict.pending ? "true" : undefined}
                onClick={() => { if (!isEditing) onSelectUtterance(u.id) }}
                className={`rounded-xl border p-3 transition-all ${!isEditing ? 'cursor-pointer' : ''} ${cardBorder}`}
              >
                {/* Row 1: Timestamp + Play + Speaker + Badges */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        onSeekUtterance(u)
                      }}
                      title={`${hasAudio ? 'Nghe riêng lượt từ' : 'Tới mốc'} ${formatSecondsClock(u.start)}`}
                      aria-label={`${hasAudio ? 'Phát lượt' : 'Tới mốc lượt'} ${u.id} từ ${formatSecondsClock(u.start)}`}
                      className={`studio-num inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono text-xs transition-colors ${
                        isPlayingActive
                          ? 'border-blue-400 bg-blue-600 text-white'
                          : 'border-slate-700/80 bg-slate-800/60 text-slate-200 hover:border-blue-500/30 hover:bg-blue-500/10 hover:text-blue-300'
                      }`}
                    >
                      {hasAudio && <Play className="h-2.5 w-2.5 fill-current" />}
                      {formatSecondsClock(u.start)}–{formatSecondsClock(u.end)}
                    </button>

                    <span className={`rounded border px-1.5 py-0.5 text-xs font-medium ${SPEAKER_BADGE[u.speaker]}`}>
                      {SPEAKER_LABEL_VI[u.speaker]}
                    </span>

                    {u.decision === 'ABSTAIN' && (
                      <span className="badge-abstain rounded px-1.5 py-0.5 text-xs font-medium">
                        ABSTAIN · {u.review.decision?'Đã có verdict QA':verdict.pending ? decisionPolicy(u).action==='risk_review'?'Xác minh rủi ro':'Chờ QA' : 'Ưu tiên thấp · chưa kết luận'} · {formatConformalSetVi(u.conformalSet)}
                      </span>
                    )}

                    {conflictKind && (
                      <span className="badge-conflict rounded px-1.5 py-0.5 text-xs font-medium">
                        {conflictKind === 'jsd'
                          ? `${u.conflictAlert === true ? 'Cờ bất đồng · JSD' : 'Bất đồng JSD'} ${formatDecimal(unitMetric(u.jsdCrossModal), 2)}`
                          : conflictKind === 'legacy'
                            ? 'Bất đồng (legacy)'
                            : 'Bất đồng (cờ mô hình)'}
                      </span>
                    )}

                    {isLowAsrHeuristic(unitMetric(u.asrConf)) && (
                      <span
                        className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-xs text-amber-300"
                        title={`Ngưỡng heuristic UI ${formatPercent01(UI_LOW_ASR_HEURISTIC_THRESHOLD, 0)}, không phải ngưỡng nghiên cứu đã hiệu chuẩn`}
                      >
                        ASR thấp ({formatPercent01(u.asrConf, 0)})
                      </span>
                    )}

                    {metaKind !== 'complete' && (
                      <span className="rounded bg-slate-800/60 px-1.5 py-0.5 text-xs text-slate-400">
                        {metaKind === 'mock' ? 'Metadata mô phỏng' : metaKind === 'legacy' ? 'Legacy' : metaKind === 'incomplete' ? 'Metadata chưa đủ' : 'Không có metadata'}
                      </span>
                    )}

                    {isPlayingActive && <span className="rounded bg-blue-500/10 px-1.5 py-0.5 text-xs text-blue-300">Đang phát / tại playhead</span>}
                    {isHighlightedUnresolved && <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-xs text-amber-300">Cần xử lý</span>}
                    {draftModified && (
                      <span className="rounded bg-blue-500/10 px-1.5 py-0.5 text-xs font-medium text-blue-300">
                        Nháp chưa lưu
                      </span>
                    )}
                  </div>

                  {/* Quick controls (stopPropagation to avoid unintended select/seek) */}
                  <div className="flex flex-wrap items-center gap-1" onClick={(e) => e.stopPropagation()}>
                    <button type="button" aria-pressed={isSelected} onClick={() => onSelectUtterance(u.id)} className="rounded px-1.5 py-1 text-xs font-medium text-blue-300 hover:bg-blue-500/10 focus-visible:outline focus-visible:outline-blue-500">
                      {isSelected ? 'Đang xem' : 'Xem bằng chứng'}
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => onPatchUtterance(u.id, { flagged: !u.flagged })}
                      title={u.flagged ? 'Bỏ gắn cờ lượt này' : 'Gắn cờ lượt này'}
                      aria-label={u.flagged ? 'Bỏ gắn cờ' : 'Gắn cờ'}
                      aria-pressed={u.flagged}
                      className={`rounded p-1 transition-colors disabled:opacity-40 ${
                        u.flagged ? 'bg-amber-500/10 text-amber-300' : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'
                      }`}
                    >
                      <Flag className="h-3.5 w-3.5" />
                    </button>

                    {!isEditing && (
                      <button
                        type="button"
                        disabled={disabled || inlineEdit !== null}
                        onClick={() => startEditing(u)}
                        title="Sửa transcript hoặc đổi vai lượt này"
                        aria-label={`Sửa lượt ${u.id}`}
                        className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-800/60 hover:text-slate-200 disabled:opacity-40"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Row 2: Transcript Content or Inline Editor */}
                {edit ? (
                  <div className="mt-2.5 space-y-2 rounded-lg border border-blue-500/30 bg-card p-2.5" onClick={(e) => e.stopPropagation()}>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <label htmlFor={`spk-${u.id}`} className="font-medium text-slate-300">
                        Vai người nói:
                      </label>
                      <select
                        id={`spk-${u.id}`}
                        value={edit.speaker}
                        disabled={disabled}
                        onChange={(e) => { onInlineEditChange({ ...edit, speaker: e.target.value as Speaker }); setEditError(null) }}
                        className="rounded-md border border-slate-700/80 bg-card px-2 py-1 text-xs text-slate-200 focus:border-blue-500 focus:outline-none"
                      >
                        <option value="customer">Khách hàng</option>
                        <option value="agent">Nhân viên</option>
                        <option value="unknown">Chưa gán vai</option>
                      </select>
                      <span className="text-xs text-amber-300">
                        Đổi nội dung sẽ bỏ verdict cũ và giữ bằng chứng mô hình gốc. Nếu có dự đoán hợp nhất, cần QA chốt lại.
                      </span>
                    </div>

                    <label className="sr-only" htmlFor={`text-${u.id}`}>Nội dung lượt thoại {u.id}</label>
                    <textarea
                      id={`text-${u.id}`}
                      disabled={disabled}
                      rows={3}
                      maxLength={4000}
                      value={edit.text}
                      onChange={(e) => {
                        onInlineEditChange({ ...edit, text: e.target.value })
                        setEditError(null)
                      }}
                      placeholder={hasAudio ? 'Nhập nội dung lời thoại (có thể để trống với lượt chỉ có âm thanh)...' : 'Nhập nội dung lời thoại...'}
                      className="w-full rounded-md border border-slate-700/80 px-2.5 py-1.5 text-sm text-slate-100 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                    />

                    {editError && <p role="alert" className="text-xs text-rose-300">{editError}</p>}

                    <div className="flex items-center justify-end gap-1.5">
                      <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={cancelEditing} className="h-7 gap-1 px-2 text-xs">
                        <X className="h-3.5 w-3.5" /> Hủy
                      </Button>
                      <Button type="button" size="sm" disabled={disabled} onClick={() => commitEditing(u)} className="h-7 gap-1 px-2.5 text-xs">
                        <Check className="h-3.5 w-3.5" /> Áp dụng vào nháp
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="mt-2">
                    <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-200">
                      {u.text.trim() ? (
                        u.text
                      ) : (
                        <span className="inline-flex items-center gap-1.5 italic text-slate-400">
                          <Volume2 className="h-3.5 w-3.5" />
                          [Không có transcript]
                        </span>
                      )}
                    </p>

                    {(u.textEdited || textChangedInDraft) && (
                      <div className="mt-1.5 flex items-start gap-1.5 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-300">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" />
                        <div className="space-y-0.5">
                          <div>
                            <span className="font-medium">Văn bản gốc (đầu vào mô hình):</span>{' '}
                            <span className="italic">
                              {u.originalText == null ? 'Không có dữ liệu gốc' : u.originalText === '' ? '[Trống]' : u.originalText}
                            </span>
                          </div>
                          <div className="text-amber-300">
                            Mô hình chưa chạy lại trên văn bản đã sửa — xác suất hiển thị là từ đầu vào gốc.
                          </div>
                        </div>
                      </div>
                    )}

                    {(u.speakerEdited || speakerChangedInDraft) && (
                      <div className="mt-1 text-xs text-slate-400">
                        Vai gốc: <span className="font-medium">{u.originalSpeaker ? SPEAKER_LABEL_VI[u.originalSpeaker] : 'N/A'}</span>
                      </div>
                    )}
                  </div>
                )}

                {/* Row 3: Separate Raw Model Evidence vs Human Verdict Footer */}
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-700/80 pt-2 text-xs">
                  <div className="studio-num flex flex-wrap items-center gap-2 text-slate-300">
                    {u.fused ? (
                      <span className="inline-flex items-center gap-1.5">
                        <span className={`h-2 w-2 rounded-full ${EMOTION_DOT[u.fused.emotion]}`} />
                        <span>
                          Top-1 mô hình:{' '}
                          <strong className="font-medium text-slate-200">{EMOTION_LABEL_VI[u.fused.emotion]}</strong> (
                          {formatPercent01(u.fused.confidence, 1)})
                        </span>
                      </span>
                    ) : (
                      <span className="text-slate-400">Chưa có dự đoán mô hình</span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {u.review.decision ? (
                      <span
                        className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-medium ${
                          verdict.humanEmotion ? EMOTION_BADGE[verdict.humanEmotion] : 'border-slate-700/80 bg-slate-800/60 text-slate-200'
                        }`}
                      >
                        <Check className="h-3 w-3" />
                        QA {u.review.decision === 'confirmed' ? 'xác nhận' : 'chốt'}:{' '}
                        {verdict.humanEmotion ? EMOTION_LABEL_VI[verdict.humanEmotion] : 'N/A'}
                      </span>
                    ) : verdict.pending ? (
                      <span className="inline-flex items-center gap-1 rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-medium text-amber-300">
                        Cần QA quyết định
                      </span>
                    ) : (
                      <span className="text-slate-400">Chưa có verdict QA</span>
                    )}

                    {draftModified && onResetUtteranceDraft && !isEditing && (
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={(e) => {
                          e.stopPropagation()
                          onResetUtteranceDraft(u.id)
                        }}
                        title="Hoàn tác chỉnh sửa nháp của lượt này về snapshot gốc"
                        className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-xs text-slate-400 hover:bg-slate-800/60 hover:text-slate-200 disabled:opacity-40"
                      >
                        <RotateCcw className="h-2.5 w-2.5" /> Hoàn tác
                      </button>
                    )}
                  </div>
                </div>
              </article>
            )
          })
        )}

        {transcriptWindow.pageCount > 1 && (
          <nav aria-label="Phân trang lượt thoại" className="flex flex-wrap items-center justify-center gap-2 pt-1 text-xs text-slate-300">
            <Button type="button" variant="outline" size="sm" disabled={transcriptWindow.page === 0} onClick={() => setPage(transcriptWindow.page - 1)}>Trang trước</Button>
            <span className="studio-num">{transcriptWindow.page + 1}/{transcriptWindow.pageCount} trang · {filtered.length} lượt</span>
            <Button type="button" variant="outline" size="sm" disabled={transcriptWindow.page + 1 >= transcriptWindow.pageCount} onClick={() => setPage(transcriptWindow.page + 1)}>Trang sau</Button>
          </nav>
        )}
      </div>
    </section>
  )
}