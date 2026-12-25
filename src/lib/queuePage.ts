import { ApiError, deleteCall, listCalls } from '@/lib/api'
import { requestCallRetry } from '@/lib/callPreview'
import { DEFAULT_QUEUE_STATE, isUncertainCreationError, type CallsQueueUiState } from '@/lib/callsQueue'
import { EMOTIONS, EMO_STATUSES, OP_STATUSES, type CallListItem, type CallListQuery, type CallListResponse } from '@/types/api'

export function readCreatedCallId(state: unknown): string | null {
  if (!state || typeof state !== 'object' || Array.isArray(state) || !('createdCallId' in state)) return null
  return typeof state.createdCallId === 'string' && state.createdCallId.trim() === state.createdCallId && state.createdCallId.length > 0
    ? state.createdCallId : null
}

/** Pure transition; the route replaces its history state after consuming a creation notice. */
export function consumeCreatedCall(state: unknown): { id: string; queue: CallsQueueUiState } | null {
  const id = readCreatedCallId(state)
  return id === null ? null : { id, queue: { ...DEFAULT_QUEUE_STATE } }
}

export function queuePageCount(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(total / pageSize))
}

export function correctedQueuePage(data: Pick<CallListResponse, 'total' | 'page' | 'pageSize'>): number {
  return Math.min(data.page, queuePageCount(data.total, data.pageSize))
}

export function canDeleteQueueCall(call: Pick<CallListItem, 'status'>): boolean {
  return call.status === 'ready' || call.status === 'failed'
}

export function canRetryQueueCall(call: Pick<CallListItem, 'status'>): boolean {
  return call.status === 'failed'
}

export type QueueCallAction = { kind: 'retry' | 'delete'; id: string; status: CallListItem['status'] }
export const QUEUE_ACTION_POLICY = { retry: false, networkMode: 'always' } as const

/** Client-side guard, not a substitute for the server's authoritative 409 check. */
export async function performQueueAction(action: QueueCallAction): Promise<void> {
  if (!action.id.trim() || !(action.kind === 'delete' ? canDeleteQueueCall(action) : canRetryQueueCall(action))) {
    throw new ApiError('Trạng thái cuộc gọi không cho phép thao tác này.', { status: 409, code: 'invalid_queue_action' })
  }
  if (action.kind === 'retry') {
    await requestCallRetry(action.id)
  } else {
    const response = await deleteCall(action.id)
    if (response !== undefined) throw new ApiError('Chưa xác nhận được yêu cầu xóa.', { status: 200, code: 'invalid_delete_response' })
  }
}

export function queueActionFailure(action: Pick<QueueCallAction, 'kind' | 'id'>, error: unknown): string {
  const verb = action.kind === 'retry' ? 'thử lại' : 'xóa'
  if (isUncertainCreationError(error)) {
    return `Chưa xác nhận kết quả ${verb} ${action.id}. Máy chủ có thể đã thực hiện thao tác. Hãy kiểm tra trạng thái mới trong hàng đợi trước khi xác nhận lại.`
  }
  return `Không thể ${verb} ${action.id}: ${error instanceof ApiError ? error.message : 'Lỗi không xác định.'}`
}

export function queueLoadFailure(error: unknown): string {
  if (error instanceof ApiError && error.code === 'invalid_json') {
    return `${error.message} Kiểm tra Express ở cổng 3001 và proxy /api của Vite, sau đó bấm Tải lại.`
  }
  return error instanceof ApiError ? error.message : 'Không thể tải hàng đợi từ API.'
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isNullableNumber = (v: unknown) => v === null || isFiniteNumber(v)
const isNullableString = (v: unknown) => v === null || typeof v === 'string'
const oneOf = (v: unknown, options: readonly string[]) => typeof v === 'string' && options.includes(v)

/** Validate the list shape actually consumed by the page; no synthetic defaults or mock fallback. */
function isQueueItem(v: unknown): v is CallListItem {
  if (!isObject(v)) return false
  return ['id', 'title', 'agentName', 'customerName', 'callDate', 'updatedAt'].every(k => typeof v[k] === 'string') &&
    typeof v.id === 'string' && v.id.length > 0 &&
    oneOf(v.status, ['queued', 'processing', 'ready', 'failed']) &&
    oneOf(v.source, ['upload', 'transcript_import', 'results_import']) &&
    (v.provenance === null || oneOf(v.provenance, ['mock', 'real', 'imported'])) &&
    oneOf(v.priority, ['low', 'medium', 'high', 'unscored']) &&
    oneOf(v.reviewStatus, ['unreviewed', 'in_progress', 'reviewed']) &&
    oneOf(v.opStatus, OP_STATUSES) && oneOf(v.emoStatus, EMO_STATUSES) &&
    (v.dominantEmotion === null || oneOf(v.dominantEmotion, EMOTIONS)) &&
    isNullableNumber(v.riskScore) && isNullableNumber(v.negativeRatio) &&
    isFiniteNumber(v.duration) && isFiniteNumber(v.progress) &&
    isNullableString(v.stage) && isNullableString(v.error) && typeof v.hasAudio === 'boolean' &&
    ['momentCount', 'disagreementCount', 'abstainCount', 'conflictCount', 'unreviewedAbstainCount', 'utteranceCount', 'reviewedCount'].every(k => isCount(v[k]))
}

export async function loadCallsQueue(query: CallListQuery, signal?: AbortSignal): Promise<CallListResponse> {
  const data = await listCalls(query, signal)
  if (!isObject(data) || !Array.isArray(data.items) || !data.items.every(isQueueItem) ||
      !isCount(data.total) || !isCount(data.page) || data.page < 1 ||
      !isCount(data.pageSize) || data.pageSize < 1 || data.pageSize > 100 ||
      data.items.length > data.pageSize || data.items.length > data.total ||
      new Set(data.items.map(item => item.id)).size !== data.items.length ||
      (query.page !== undefined && data.page !== query.page) ||
      (query.pageSize !== undefined && data.pageSize !== query.pageSize) ||
      !isObject(data.counts) || !['total', 'attention', 'processing', 'failed', 'needsUncertaintyReview'].every(k => isCount(data.counts[k as keyof CallListResponse['counts']]))) {
    throw new ApiError('Phản hồi danh sách cuộc gọi không đúng định dạng API.', { status: 200, code: 'invalid_call_list' })
  }
  return data
}
