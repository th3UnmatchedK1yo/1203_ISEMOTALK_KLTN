import { ApiError, getCallDetail, retryCall } from '@/lib/api'
import { isCallProcessing } from '@/lib/callsQueue'
import { hasModalConflict, isPendingResolution, resolveFinalEmotion } from '@/lib/contract'
import type { CallDetail, UtteranceDto } from '@/types/api'

export const CALL_DETAIL_POLL_MS = 2500
export function getCallDetailPollingInterval(data: CallDetail | undefined, isError = false): number | false {
  return data && !isError && isCallProcessing(data.status) ? CALL_DETAIL_POLL_MS : false
}

/** Validate identity and the core shape before showing a call. No mock fallback. */
export async function loadPreviewCall(id: string, signal?: AbortSignal): Promise<CallDetail> {
  const call = await getCallDetail(id, signal)
  if (!call || call.id !== id || !Array.isArray(call.utterances) || !Array.isArray(call.stageLog) ||
      !['queued', 'processing', 'ready', 'failed'].includes(call.status)) {
    throw new ApiError('Phản hồi chi tiết cuộc gọi không hợp lệ hoặc không đúng mã yêu cầu.', { status: 200, code: 'invalid_call_detail' })
  }
  return call
}

export async function requestCallRetry(id: string): Promise<{ id: string }> {
  const result = await retryCall(id)
  if (!result || result.id !== id) {
    throw new ApiError('Chưa xác nhận được kết quả yêu cầu thử lại.', { status: 202, code: 'invalid_retry_response' })
  }
  return result
}

export function canExportCall(call: Pick<CallDetail, 'status'>): boolean {
  return call.status === 'ready'
}

export function getPreviewProgress(value: number): number | null {
  return Number.isFinite(value) && value >= 0 && value <= 100 ? value : null
}

export function getPreviewConflictKind(u: UtteranceDto): 'jsd' | 'flag' | 'legacy' | null {
  if (!hasModalConflict(u)) return null
  if (u.jsdCrossModal != null) return 'jsd'
  return u.conflictAlert === true ? 'flag' : 'legacy'
}

export function getPreviewVerdict(u: UtteranceDto) {
  return {
    pending: isPendingResolution(u),
    humanEmotion: u.review.decision ? resolveFinalEmotion(u) : null,
    finalEmotion: resolveFinalEmotion(u),
    modelEmotion: u.fused?.emotion ?? null,
  }
}
