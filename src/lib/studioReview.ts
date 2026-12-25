import { ApiError } from '@/lib/api'
import { buildReviewRequestBody, hasDirtyDraft, previewDraftUtterances, type ReviewDraftState } from '@/lib/contract'
import { getMomentDraftSafety, getQaCompletionBlockReason, getQaSaveBlockReason } from '@/lib/studioReviewTabs'
import type { CallDetail } from '@/types/api'

export function validateStudioSnapshot(c: CallDetail, id: string, expectedVersion?: number): CallDetail {
  if (!c || c.id !== id || !Number.isSafeInteger(c.version) || c.version < 1 ||
      (expectedVersion !== undefined && c.version !== expectedVersion) ||
      !['ready','queued','processing','failed'].includes(c.status) || !Array.isArray(c.utterances) ||
      !Array.isArray(c.moments) || !Array.isArray(c.stageLog) || !Array.isArray(c.auditLogs) ||
      typeof c.overallNote !== 'string' || c.utterances.some(u => !u || typeof u.id !== 'string' || typeof u.text !== 'string' || !u.review) ||
      new Set(c.utterances.map(u=>u.id)).size !== c.utterances.length) {
    throw new ApiError('Không xác nhận được snapshot cuộc gọi.', { status: 200, code: 'invalid_call_detail' })
  }
  return c
}
export function prepareStudioReview(call: CallDetail, draft: ReviewDraftState, complete: boolean, opts: {hasOpenInlineEdit:boolean; isSaving:boolean; versionConflict:boolean; reconciliationRequired:boolean; disabled?:boolean}) {
  const safety = getMomentDraftSafety(call,draft)
  const guard = { ...opts, callStatus: call.status, opStatus: draft.opStatus, emoStatus: draft.emoStatus,
    hasFlaggedEvidence: previewDraftUtterances(call,draft).some(u => u.flagged), isDirty:hasDirtyDraft(call,draft), alreadyReviewed:call.reviewStatus==='reviewed', mixedMomentRoleEdits:safety.mixedMomentRoleEdits }
  const blocked = complete ? getQaCompletionBlockReason(guard) : getQaSaveBlockReason(guard)
  if (blocked) throw new Error(blocked)
  return buildReviewRequestBody(call,draft,complete)
}
export function canSwapStudio(call: CallDetail, draft: ReviewDraftState, inlineOpen: boolean, blocked: boolean): boolean {
  return call.status==='ready' && !inlineOpen && !blocked && !hasDirtyDraft(call,draft)
}
