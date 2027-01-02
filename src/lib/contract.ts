import { decisionPolicy } from '../../shared/decisionPolicy'
import { blankSheet, cleanSheet, type Sheet } from '../../shared/workflow'
import { normalizeFollowUp, type FollowUp } from '../../shared/qaCompletion'
import type {
  CallDetail,
  EmoStatus,
  Emotion,
  MomentReviewPatch,
  OpStatus,
  Priority,
  ProcessingStatus,
  Provenance,
  ReviewRequestBody,
  ReviewStatus,
  Speaker,
  SystemStatusResponse,
  UtteranceDto,
  UtteranceReviewPatch,
} from '@/types/api'

/** UI/mock heuristic threshold for low ASR confidence alert (not a calibrated research threshold). */
export const UI_LOW_ASR_HEURISTIC_THRESHOLD = 0.55

export const EMOTION_LABEL_VI: Record<Emotion, string> = {
  neutral: 'Bình thường',
  happy: 'Vui',
  sad: 'Buồn',
  angry: 'Tức giận',
}

export const SPEAKER_LABEL_VI: Record<Speaker, string> = {
  agent: 'Nhân viên',
  customer: 'Khách hàng',
  unknown: 'Chưa gán vai',
}

export const PRIORITY_LABEL_VI: Record<Priority, string> = {
  high: 'Ưu tiên cao',
  medium: 'Trung bình',
  low: 'Thấp',
  unscored: 'Chưa đủ dữ liệu',
}

export const REVIEW_STATUS_LABEL_VI: Record<ReviewStatus, string> = {
  unreviewed: 'Chưa thẩm định',
  in_progress: 'Đang thẩm định',
  reviewed: 'Đã hoàn tất',
}

export const PROCESSING_STATUS_LABEL_VI: Record<ProcessingStatus, string> = {
  queued: 'Đang chờ',
  processing: 'Đang phân tích',
  ready: 'Sẵn sàng',
  failed: 'Lỗi xử lý',
}

export const PROVENANCE_LABEL_VI: Record<Provenance, string> = {
  real: 'Mô hình thật',
  mock: 'Mô phỏng',
  imported: 'Đã nhập',
}

export const OP_STATUS_LABEL_VI: Record<OpStatus, string> = {
  unassessed: 'Chưa đánh giá',
  inconclusive: 'Chưa đủ căn cứ',
  compliant: 'Đạt chuẩn SOP',
  minor_issue: 'Cần nhắc nhở',
  violation: 'Vi phạm SOP',
}

export const EMO_STATUS_LABEL_VI: Record<EmoStatus, string> = {
  unassessed: 'Chưa đánh giá',
  inconclusive: 'Chưa đủ căn cứ',
  confirmed_calm: 'Ổn định',
  customer_frustrated: 'Khách bức xúc',
  escalated_risk: 'Rủi ro leo thang',
}

const ABSTAIN_REASON_VI: Record<string, string> = {
  CONFORMAL_EMPTY: 'Không nhãn nào đạt tiêu chí tập dự đoán Conformal',
  MODEL_METADATA_UNAVAILABLE: 'Thiếu metadata hoặc hiệu chuẩn mô hình — cần QA thẩm định',
  MODAL_CONFLICT: 'Có cảnh báo bất đồng âm thanh–văn bản',
  MODEL_ABSTAIN: 'Mô hình không tự động chốt nhãn',
  CONFORMAL_AMBIGUOUS: 'Tập Conformal có nhiều ứng viên — cần QA xác nhận',
  CONFORMAL_AMBIGUOUS_AND_MODAL_CONFLICT: 'Bất đồng âm thanh–văn bản và tập Conformal mơ hồ',
  LOW_ASR_CONFIDENCE: 'Độ tin cậy nhận dạng giọng nói (ASR) thấp',
}

export function getAbstainReasonLabelVi(reason: string | null | undefined): string {
  if (!reason) return 'Mô hình từ chối tự động chốt (ABSTAIN)'
  return ABSTAIN_REASON_VI[reason] ?? reason
}

export function isLowAsrHeuristic(asrConf: number | null | undefined): boolean {
  return typeof asrConf === 'number' && Number.isFinite(asrConf) && asrConf < UI_LOW_ASR_HEURISTIC_THRESHOLD
}

// ---- Nullable-safe formatters (preserve 0, false, [], null distinctly) ----
export function formatPercent01(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value < 0 || value > 1) return 'N/A'
  return `${(value * 100).toFixed(digits)}%`
}

export function formatDecimal(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'N/A'
  return value.toFixed(digits)
}

export function formatRiskScore(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'N/A'
  return `${Math.round(value)}/85`
}

export function formatSecondsClock(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '--:--'
  const total = Math.floor(seconds)
  const mins = Math.floor(total / 60)
  const secs = total % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

export function formatConformalSetVi(set: Emotion[] | null | undefined): string {
  if (set === null || set === undefined) return 'N/A (chưa có tập Conformal)'
  if (set.length === 0) return 'Tập rỗng [] (Cần QA quyết định)'
  return set.map((e) => EMOTION_LABEL_VI[e]).join(', ')
}

export type MetadataKind = 'complete' | 'mock' | 'incomplete' | 'legacy' | 'unavailable'

/** Strictly separates full v2, mock, incomplete v2 metadata, and legacy records. */
export function classifyMetadataKind(u: Pick<UtteranceDto,
  'acoustic' | 'lexical' | 'fused' | 'metadataStatus' | 'decision' | 'conformalSet' | 'gateBeta' | 'reliabilityScore' | 'jsdCrossModal' | 'jsdBasis' | 'conflictAlert' | 'abstainReason'
>): MetadataKind {
  if (u.metadataStatus === 'mock') return 'mock'
  if (u.metadataStatus === 'incomplete') return 'incomplete'
  const complete = !!u.fused?.probs && u.decision != null && u.conformalSet != null && u.gateBeta != null && u.reliabilityScore != null
  if (u.metadataStatus === 'complete') return complete ? 'complete' : 'incomplete'
  const hasAnyV2 = !!(u.acoustic?.probs || u.lexical?.probs || u.fused?.probs) ||
    [u.decision, u.conformalSet, u.gateBeta, u.reliabilityScore, u.jsdCrossModal, u.jsdBasis, u.conflictAlert, u.abstainReason].some((v) => v != null)
  if (hasAnyV2) return 'incomplete' // never infer verified metadata from an unmarked import
  return u.fused || u.acoustic || u.lexical ? 'legacy' : 'unavailable'
}

/** Same alert semantics as backend hasModalConflict, including legacy heuristic. */
export function hasModalConflict(u: UtteranceDto): boolean {
  if (!u.acoustic || !u.lexical) return false
  if (u.conflictAlert != null) return u.conflictAlert
  if (u.jsdCrossModal != null) return u.jsdCrossModal > 0.25
  return u.metadataStatus == null && u.decision == null && u.agreement === 'conflict' &&
    Math.max(u.acoustic.confidence, u.lexical.confidence) >= 0.6
}

// ---- Pending resolution & verdict logic (matches audited Phase 1B-2A backend) ----
export function isUnresolvedAbstain(u: Pick<UtteranceDto, 'decision' | 'review'>): boolean {
  return u.decision === 'ABSTAIN' && u.review.decision === null
}

/** An edited transcript needs an explicit verdict to count toward final label metrics. */
export function isUnreviewedEdited(u: Pick<UtteranceDto, 'textEdited' | 'fused' | 'review'>): boolean {
  return u.textEdited && u.fused !== null && u.review.decision === null
}

export function isPendingResolution(u: Pick<UtteranceDto, 'decision' | 'textEdited' | 'fused' | 'review'> & Partial<Pick<UtteranceDto,'jsdCrossModal'|'conflictAlert'|'conformalSet'>>): boolean {
  return (isUnresolvedAbstain(u) && decisionPolicy(u).action!=='quiet') || isUnreviewedEdited(u)
}

export function getPendingResolutionIds(
  utterances: Array<Pick<UtteranceDto, 'id' | 'decision' | 'textEdited' | 'fused' | 'review'>>,
): string[] {
  return utterances.filter(isPendingResolution).map((u) => u.id)
}

/** Hybrid final emotion (null if pending resolution or no model prediction). Separate from raw model prediction. */
export function resolveFinalEmotion(u: Pick<UtteranceDto, 'fused' | 'decision' | 'textEdited' | 'review'>): Emotion | null {
  if (u.review.decision && u.review.emotion) return u.review.emotion
  if (u.review.decision === 'confirmed') return u.fused?.emotion ?? null
  if (u.decision === 'ABSTAIN' || u.textEdited) return null
  return u.fused?.emotion ?? null
}

// ---- System status classifier (reachable !== ready) ----
export type SystemBadgeTone = 'unchecked' | 'checking' | 'real' | 'mock' | 'mixed' | 'degraded' | 'offline'

export interface SystemStatusSummary {
  tone: SystemBadgeTone
  ready: boolean
  label: string
  detail: string
}

export function summarizeSystemStatus(data: SystemStatusResponse | undefined, isError: boolean, isFetching = false): SystemStatusSummary {
  // A manual re-check must not display stale ready/offline as the current result.
  if (isFetching) return { tone: 'checking', ready: false, label: 'Đang kiểm tra', detail: 'Đang chờ phản hồi dịch vụ' }
  if (isError) {
    return { tone: 'offline', ready: false, label: 'API ngoại tuyến', detail: 'Không kết nối hoặc không nhận được phản hồi hợp lệ từ Express API' }
  }
  if (!data) return { tone: 'unchecked', ready: false, label: 'Chưa kiểm tra', detail: 'Kiểm tra theo nhu cầu; chưa gọi worker' }
  const inf = data.inference
  if (!inf || typeof inf.reachable !== 'boolean') return { tone: 'degraded', ready: false, label: 'Phản hồi không hợp lệ', detail: 'Thiếu trạng thái inference' }
  if (!inf.reachable) {
    return { tone: 'offline', ready: false, label: 'Inference ngoại tuyến', detail: inf.error || 'Worker không phản hồi' }
  }
  if (!inf.components?.asr || !inf.components?.diarization || !inf.components?.ser || !['real', 'mock', 'mixed'].includes(inf.mode) || !['ok', 'degraded'].includes(inf.status))
    return { tone: 'degraded', ready: false, label: 'Phản hồi không hợp lệ', detail: 'Thiếu trạng thái thành phần inference' }
  const allComponentsReady =
    inf.components.asr.ready === true && inf.components.diarization.ready === true && inf.components.ser.ready === true && inf.ffmpeg === true
  if (inf.status === 'degraded' || !allComponentsReady) {
    return {
      tone: 'degraded',
      ready: false,
      label: 'Chưa sẵn sàng (Degraded)',
      detail: `${inf.components.asr.adapter} · ${inf.components.ser.adapter} · ${inf.device}`,
    }
  }
  if (inf.mode === 'real') {
    return {
      tone: 'real',
      ready: true,
      label: 'Chế độ mô hình thật (Real)',
      detail: `${inf.components.asr.adapter} · ${inf.components.ser.adapter} · ${inf.device}`,
    }
  }
  if (inf.mode === 'mixed') {
    return {
      tone: 'mixed',
      ready: true,
      label: 'Chế độ hỗn hợp (Mixed)',
      detail: `${inf.components.asr.adapter} · ${inf.components.ser.adapter}`,
    }
  }
  return {
    tone: 'mock',
    ready: true,
    label: 'Chế độ mô phỏng (Mock)',
    detail: `${inf.contractVersion ?? 'Contract chưa xác định'} · ${inf.device}`,
  }
}

// ---- Review draft builder (preserves baseVersion, never resends unchanged verdicts on text edit) ----
export interface ReviewDraftState {
  sheet: Sheet
  followUp: FollowUp
  callId: string
  baseVersion: number
  /** Explicit verdict action on the current draft text (not inherited from saved state). */
  freshVerdicts: Record<string, true>
  freshAssessments: Partial<Record<'opStatus' | 'emoStatus', true>>
  actor: string
  opStatus: OpStatus
  emoStatus: EmoStatus
  overallNote: string
  utterances: Record<string, UtteranceReviewPatch>
  moments: Record<string, MomentReviewPatch>
}

export function createInitialReviewDraft(call: CallDetail, actor = 'qa_reviewer'): ReviewDraftState {
  return {
    callId: call.id,
    baseVersion: call.version,
    freshVerdicts: {},
    freshAssessments: {},
    actor,
    opStatus: call.opStatus,
    emoStatus: call.emoStatus,
    overallNote: call.overallNote,
    sheet:call.sheet?cleanSheet(call.sheet):blankSheet(),
    followUp: { owner:'', action:'', due:'', outcome:'', ...call.followUp },
    utterances: {},
    moments: {},
  }
}

export class ReviewDraftConflict extends Error {
  constructor() { super('Bản nháp không khớp snapshot cuộc gọi ban đầu. Giữ bản nháp và tải lại có xác nhận.'); this.name = 'ReviewDraftConflict' }
}

function assertDraftSnapshot(call: CallDetail, draft: ReviewDraftState): void {
  if (call.id !== draft.callId || call.version !== draft.baseVersion) throw new ReviewDraftConflict()
}

/** Update only from explicit UI actions against the pinned original snapshot. */
export function patchDraftUtterance(call: CallDetail, draft: ReviewDraftState, uid: string, patch: UtteranceReviewPatch): ReviewDraftState {
  assertDraftSnapshot(call, draft)
  const orig = call.utterances.find((u) => u.id === uid)
  if (!orig) throw new Error(`Không có câu nói ${uid} trong snapshot.`)
  if (patch.decision === 'corrected' && !patch.emotion) throw new Error('Cần chọn nhãn cảm xúc khi sửa.')
  const previous = draft.utterances[uid] ?? {}
  const next = { ...previous, ...patch }
  const freshVerdicts = { ...draft.freshVerdicts }
  const changedText = patch.text !== undefined && patch.text.trim() !== (previous.text ?? orig.text).trim()
  const changedSpeaker = patch.speaker !== undefined && patch.speaker !== (previous.speaker ?? orig.speaker)
  if (changedText) {
    delete freshVerdicts[uid]
    // A previous draft verdict cannot carry across a new text edit.
    if (patch.decision === undefined) { delete next.decision; delete next.emotion }
  }
  if (patch.decision !== undefined) {
    freshVerdicts[uid] = true
    if (patch.decision !== 'corrected') delete next.emotion
  }
  return {
    ...draft,
    ...(changedText || changedSpeaker ? { opStatus: 'unassessed' as const, emoStatus: 'unassessed' as const, freshAssessments: {} } : {}),
    freshVerdicts,
    utterances: { ...draft.utterances, [uid]: next },
  }
}

/** Reassessment can deliberately select the same old OP/EMO value after an evidence edit. */
export function patchDraftAssessments(draft: ReviewDraftState, patch: { opStatus?: OpStatus; emoStatus?: EmoStatus }): ReviewDraftState {
  const next = { ...draft, freshAssessments: { ...draft.freshAssessments } }
  if (patch.opStatus !== undefined) { next.opStatus = patch.opStatus; next.freshAssessments.opStatus = true }
  if (patch.emoStatus !== undefined) { next.emoStatus = patch.emoStatus; next.freshAssessments.emoStatus = true }
  return next
}

export function hasDirtyDraft(call: CallDetail, draft: ReviewDraftState): boolean {
  if (call.id !== draft.callId || call.version !== draft.baseVersion) return true
  const body = buildReviewRequestBody(call, draft)
  return !!(body.sheet || body.followUp !== undefined || body.utterances || body.moments || body.opStatus !== undefined || body.emoStatus !== undefined || body.overallNote !== undefined)
}

/**
 * Produces a minimal ReviewRequestBody using the draft's locked baseVersion.
 * After a transcript change, only a fresh verdict recorded through patchDraftUtterance may be sent.
 */
export function buildReviewRequestBody(
  call: CallDetail,
  draft: ReviewDraftState,
  complete?: boolean,
): ReviewRequestBody {
  assertDraftSnapshot(call, draft)
  const byId = new Map(call.utterances.map((u) => [u.id, u]))
  const utterances: Record<string, UtteranceReviewPatch> = {}

  for (const [uid, rawPatch] of Object.entries(draft.utterances)) {
    const orig = byId.get(uid)
    if (!orig) throw new Error(`Không có câu nói ${uid} trong snapshot.`)
    const clean: UtteranceReviewPatch = {}
    const textChanged = rawPatch.text !== undefined && rawPatch.text.trim() !== orig.text.trim()
    if (textChanged) clean.text = rawPatch.text!.trim()
    if (rawPatch.speaker !== undefined && rawPatch.speaker !== orig.speaker) clean.speaker = rawPatch.speaker
    if (rawPatch.flagged !== undefined && rawPatch.flagged !== orig.flagged) clean.flagged = rawPatch.flagged
    if (rawPatch.note !== undefined && rawPatch.note.trim() !== orig.review.note.trim()) clean.note = rawPatch.note.trim()

    if (rawPatch.decision !== undefined) {
      const verdictChanged =
        rawPatch.decision !== orig.review.decision ||
        (rawPatch.decision === 'corrected' && (rawPatch.emotion ?? null) !== orig.review.emotion)
      if (textChanged ? draft.freshVerdicts[uid] === true : verdictChanged) {
        clean.decision = rawPatch.decision
        if (rawPatch.decision === 'corrected') clean.emotion = rawPatch.emotion ?? null
      }
    } else if (rawPatch.emotion !== undefined && orig.review.decision === 'corrected' && !textChanged && rawPatch.emotion !== orig.review.emotion) {
      clean.emotion = rawPatch.emotion
    }

    if (Object.keys(clean).length > 0) utterances[uid] = clean
  }

  const momentById = new Map(call.moments.map((m) => [m.id, m]))
  const moments: Record<string, MomentReviewPatch> = {}
  for (const [mid, mp] of Object.entries(draft.moments)) {
    const orig = momentById.get(mid)
    if (!orig) throw new Error(`Không có khoảnh khắc ${mid} trong snapshot.`)
    const noteTrim = (mp.note ?? orig.note).trim()
    if (mp.relevance !== orig.relevance || noteTrim !== orig.note.trim()) {
      moments[mid] = { relevance: mp.relevance, ...(mp.note !== undefined ? { note: noteTrim } : {}) }
    }
  }

  const body: ReviewRequestBody = {
    baseVersion: draft.baseVersion,
    actor: draft.actor.trim() || undefined,
  }
  if (Object.keys(utterances).length > 0) body.utterances = utterances
  if (Object.keys(moments).length > 0) body.moments = moments
  const evidenceChanged = Object.values(utterances).some((p) => p.text !== undefined || p.speaker !== undefined)
  if (draft.opStatus !== call.opStatus || (evidenceChanged && draft.freshAssessments.opStatus)) body.opStatus = draft.opStatus
  if (draft.emoStatus !== call.emoStatus || (evidenceChanged && draft.freshAssessments.emoStatus)) body.emoStatus = draft.emoStatus
  if (draft.overallNote.trim() !== call.overallNote.trim()) body.overallNote = draft.overallNote.trim()
  const sheet = cleanSheet(draft.sheet)
  if(JSON.stringify(sheet)!==JSON.stringify(call.sheet??blankSheet()))body.sheet=sheet
  const followUp = normalizeFollowUp(draft.followUp)
  if (JSON.stringify(followUp) !== JSON.stringify(normalizeFollowUp(call.followUp))) body.followUp = followUp
  // A standalone follow-up update leaves the previous OP and EMO decision in force.
  const labelsOnly=!!call.sheet && (body.utterances||body.moments) && !evidenceChanged && !Object.values(utterances).some(p=>p.flagged!==undefined)
  const trackOnly = call.reviewStatus === 'reviewed' && !body.sheet &&
    (labelsOnly || (body.followUp !== undefined && !body.utterances && !body.moments)) && body.opStatus === undefined &&
    body.emoStatus === undefined && body.overallNote === undefined
  if (complete !== undefined && !(trackOnly && !complete)) body.complete = complete
  return body
}
/** Project the exact review request onto the pinned snapshot for pending banners.
 * Does not simulate server-side moment invalidation or recalculate model summaries.
 */
export function previewDraftUtterances(call: CallDetail, draft: ReviewDraftState): UtteranceDto[] {
  const body = buildReviewRequestBody(call, draft)
  return call.utterances.map((u) => {
    const p = body.utterances?.[u.id]
    if (!p) return u
    const text = p.text ?? u.text
    const speaker = p.speaker ?? u.speaker
    const changed = text !== u.text
    const decision = p.decision !== undefined ? p.decision : changed ? null : u.review.decision
    const emotion = decision === 'corrected' ? p.emotion !== undefined ? p.emotion : changed ? null : u.review.emotion : null
    return { ...u, text, speaker, textEdited: u.originalText !== null && text !== u.originalText,
      speakerEdited: u.originalSpeaker !== null && speaker !== u.originalSpeaker,
      flagged: p.flagged ?? u.flagged, review: { decision, emotion, note: p.note ?? u.review.note } }
  })
}

export function getDraftPendingResolutionIds(call: CallDetail, draft: ReviewDraftState): string[] {
  return getPendingResolutionIds(previewDraftUtterances(call, draft))
}
