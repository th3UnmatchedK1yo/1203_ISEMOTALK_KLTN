import { assessmentBlock } from '../../shared/qaCompletion'
import { isUncertainCreationError } from '@/lib/callsQueue'
import { buildReviewRequestBody, type ReviewDraftState } from '@/lib/contract'
import type { AuditLogEntry, CallDetail, MomentDto, MomentReviewPatch } from '@/types/api'

const own = (obj: object, key: PropertyKey): boolean => Object.prototype.hasOwnProperty.call(obj, key)
export interface ResolvedMomentView { relevance: boolean | null; note: string; isDirty: boolean }

export function resolveMomentDraftView(moment: Pick<MomentDto, 'id' | 'relevance' | 'note'>, draftMoments: Record<string, MomentReviewPatch>): ResolvedMomentView {
  const patch = own(draftMoments, moment.id) ? draftMoments[moment.id] : undefined
  const relevance = patch?.relevance === undefined ? moment.relevance : patch.relevance
  const note = patch?.note ?? moment.note
  return { relevance, note, isDirty: relevance !== moment.relevance || note.trim() !== moment.note.trim() }
}

export function nextMomentRelevance(current: boolean | null, clicked: boolean): boolean | null {
  return current === clicked ? null : clicked
}

/** Conservative UI policy, not an additional server validation rule. Never attach an old moment review to a changed moment. */
export function getMomentDraftSafety(call: CallDetail, draft: ReviewDraftState) {
  const body = buildReviewRequestBody(call, draft)
  const patches = Object.values(body.utterances ?? {})
  const hasSpeakerDraftChanges = patches.some(p => p.speaker !== undefined)
  const hasTranscriptDraftChanges = patches.some(p => p.text !== undefined)
  const dirtyMomentIds = Object.keys(body.moments ?? {})
  return { hasSpeakerDraftChanges, hasTranscriptDraftChanges, dirtyMomentIds,
    mixedMomentRoleEdits: hasSpeakerDraftChanges && dirtyMomentIds.length > 0 }
}

export interface QaReviewGuardOptions {
  callStatus: CallDetail['status']
  opStatus: CallDetail['opStatus']
  emoStatus: CallDetail['emoStatus']
  hasFlaggedEvidence: boolean
  hasOpenInlineEdit: boolean
  isSaving: boolean
  disabled?: boolean
  versionConflict?: boolean
  reconciliationRequired?: boolean
  mixedMomentRoleEdits?: boolean
  alreadyReviewed?: boolean
  isDirty?: boolean
  invalidDraft?: boolean
}

function commonReviewBlock(opts: QaReviewGuardOptions): string | null {
  if (opts.isSaving) return 'Đang lưu kết quả thẩm định...'
  if (opts.versionConflict) return 'Phiên bản trên máy chủ đã thay đổi. Giữ nháp và đối chiếu trước khi lưu lại.'
  if (opts.reconciliationRequired) return 'Chưa xác nhận được kết quả lần lưu trước. Hãy kiểm tra phiên bản trên máy chủ trước khi gửi lại.'
  if (opts.invalidDraft) return 'Nháp không hợp lệ với snapshot. Giữ nháp và kiểm tra lại trước khi lưu.'
  if (opts.callStatus !== 'ready') return 'Chỉ có thể thẩm định khi cuộc gọi ở trạng thái Sẵn sàng.'
  if (opts.hasOpenInlineEdit) return 'Hãy áp dụng hoặc hủy trình sửa inline đang mở trước khi lưu.'
  if (opts.mixedMomentRoleEdits) return 'Không lưu đồng thời đổi vai và đánh giá điểm nóng cũ. Hãy hoàn tác một nhóm thay đổi có xác nhận, lưu nhóm còn lại, rồi đánh giá lại trên snapshot mới.'
  if (opts.disabled) return 'Thẩm định đang bị khóa.'
  return null
}

export function getQaSaveBlockReason(opts: QaReviewGuardOptions): string | null {
  return commonReviewBlock(opts) ?? (opts.isDirty === false ? 'Không có thay đổi thẩm định cần lưu.' : null)
}

export function getQaCompletionBlockReason(opts: QaReviewGuardOptions): string | null {
  return commonReviewBlock(opts) ??
    assessmentBlock(opts.opStatus, opts.emoStatus, opts.hasFlaggedEvidence)?.message ??
    (opts.alreadyReviewed && opts.isDirty === false ? 'Cuộc gọi đã được hoàn tất, chưa có thay đổi mới.' : null)
}

/** Same classification as a creation mutation, but the caller must use this only for an actual submitted request. */
export function isUncertainReviewOutcome(error: unknown): boolean {
  return isUncertainCreationError(error)
}

export const AUDIT_SERVER_MAX_LIMIT = 200
export const AUDIT_DEFAULT_LIMIT = 50
const ACTION_LABEL_VI: Record<string, string> = {
  REVIEW_UTTERANCE: 'Thẩm định / sửa lượt thoại', UPDATE_CALL_REVIEW: 'Cập nhật đánh giá cuộc gọi',
  COMPLETE_REVIEW: 'Hoàn tất thẩm định cuộc gọi', SWAP_SPEAKERS: 'Đảo vai Khách hàng ↔ Nhân viên',
  REVIEW_MOMENT: 'Đánh giá khoảnh khắc quan trọng', INVALIDATE_MOMENT_REVIEW: 'Hủy đánh giá khoảnh khắc cũ (do đổi vai)',
}
export function getAuditActionLabelVi(action: string): string {
  return own(ACTION_LABEL_VI, action) ? ACTION_LABEL_VI[action] : action
}
function boundedInteger(value: number, fallback: number, max: number): number {
  return Number.isFinite(value) ? Math.min(max, Math.max(1, Math.trunc(value))) : fallback
}
export function getAuditLimit(limit = AUDIT_DEFAULT_LIMIT): number {
  return Number.isSafeInteger(limit) ? boundedInteger(limit, AUDIT_DEFAULT_LIMIT, AUDIT_SERVER_MAX_LIMIT) : AUDIT_DEFAULT_LIMIT
}
export function paginateAuditLogs<T>(items: readonly T[], page: number, pageSize = 20) {
  const safeSize = boundedInteger(pageSize, 20, 50)
  const totalPages = Math.max(1, Math.ceil(items.length / safeSize))
  const safePage = boundedInteger(page, 1, totalPages)
  return { pageItems: items.slice((safePage - 1) * safeSize, safePage * safeSize), safePage, totalPages }
}

/** Validate scope/identity rather than accidentally render another call's audit entries. Does not fetch. */
export function validateStudioAuditLogs(value: unknown, callId: string, limit = AUDIT_DEFAULT_LIMIT): AuditLogEntry[] {
  if (!Array.isArray(value) || value.length > getAuditLimit(limit)) throw new Error('Phản hồi nhật ký không hợp lệ.')
  const ids = new Set<number>()
  for (const row of value) {
    if (!row || typeof row !== 'object' || row.callId !== callId || !Number.isSafeInteger(row.id) || row.id <= 0 || ids.has(row.id) ||
      typeof row.actor !== 'string' || typeof row.action !== 'string' || typeof row.createdAt !== 'string' ||
      (row.utteranceId !== null && typeof row.utteranceId !== 'string')) throw new Error('Nhật ký không đúng cuộc gọi hoặc cấu trúc dữ liệu.')
    ids.add(row.id)
  }
  return value as AuditLogEntry[]
}

/** Bounded JSON preview, not a lossless export. Stops walking large/deep payloads before stringifying. */
export function formatAuditPayloadSafe(payload: unknown, maxLength = 420): string | null {
  if (payload === undefined || payload === null) return null
  const limit = boundedInteger(maxLength, 420, 4000)
  const clip = (s: string): string => s.length > limit ? `${s.slice(0, limit)}…` : s
  if (typeof payload === 'string') return clip(payload === '' ? '""' : payload)
  const seen = new Set<object>()
  let budget = 160
  let omitted = false
  function walk(v: unknown, depth: number): unknown {
    if (--budget < 0 || depth > 6) { omitted = true; return '[…]' }
    if (typeof v === 'string') {
      if (v.length > limit) { omitted = true; return clip(v) }
      return v
    }
    if (v === null || typeof v === 'number' || typeof v === 'boolean') return v
    if (typeof v !== 'object') { omitted = true; return '[Không hỗ trợ]' }
    if (seen.has(v)) throw new Error('circular')
    seen.add(v)
    let result: unknown
    if (Array.isArray(v)) {
      const arr = []
      for (let i = 0; i < Math.min(v.length, 24) && budget > 0; i++) arr.push(walk(v[i], depth + 1))
      if (arr.length < v.length) { omitted = true; arr.push('[…]') }
      result = arr
    } else {
      const obj: Record<string, unknown> = Object.create(null)
      let count = 0
      for (const key in v) {
        if (!own(v, key)) continue
        if (count++ >= 24 || budget <= 0) { omitted = true; break }
        // Avoid invoking getters. API JSON rows are plain data objects.
        const desc = Object.getOwnPropertyDescriptor(v, key)
        if (!desc || !('value' in desc)) { omitted = true; continue }
        if (key.length > limit) omitted = true
        obj[clip(key)] = walk(desc.value, depth + 1)
      }
      result = obj
    }
    seen.delete(v)
    return result
  }
  try {
    const raw = JSON.stringify(walk(payload, 0), null, 2)
    return clip(raw + (omitted ? '\n[…] (rút gọn)' : ''))
  } catch { return '[Không thể hiển thị dữ liệu JSON]' }
}
