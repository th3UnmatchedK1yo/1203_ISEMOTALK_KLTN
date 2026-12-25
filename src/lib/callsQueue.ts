import { ApiError, importCallResults, uploadCall, type ImportCallParams, type UploadCallParams } from '@/lib/api'
import type {
  CallListItem,
  CallListQuery,
  CallListResponse,
  OpStatus,
  EmoStatus,
  ProcessingStatus,
  CallSource,
  Priority,
  Provenance,
  ReviewStatus,
} from '@/types/api'

export type QueuePresetTab = 'all' | 'attention' | 'labels' | 'followUp' | 'abstain' | 'conflict' | 'unreviewed'
export type QueueSortKey = NonNullable<CallListQuery['sort']>

export interface CallsQueueUiState {
  tab: QueuePresetTab
  search: string
  priority: Priority | 'all'
  opStatus: OpStatus | 'all'
  emoStatus: EmoStatus | 'all'
  status: ProcessingStatus | 'all'
  source: CallSource | 'all'
  provenance: Provenance | 'all'
  review: ReviewStatus | 'all'
  sort: QueueSortKey
  dir: 'asc' | 'desc'
  page: number
  pageSize: number
}

export const DEFAULT_QUEUE_STATE: CallsQueueUiState = {
  tab: 'all',
  search: '',
  priority: 'all',
  opStatus: 'all',
  emoStatus: 'all',
  status: 'all',
  source: 'all',
  provenance: 'all',
  review: 'all',
  sort: 'date',
  dir: 'desc',
  page: 1,
  pageSize: 15,
}

function boundedInteger(value: number, fallback: number, max: number): number {
  return Number.isFinite(value) ? Math.min(max, Math.max(1, Math.trunc(value))) : fallback
}

export function buildCallsListQuery(state: CallsQueueUiState): CallListQuery {
  const query: CallListQuery = {
    search: state.search.trim() || undefined,
    priority: state.priority === 'all' ? undefined : state.priority,
    opStatus: state.opStatus === 'all' ? undefined : state.opStatus,
    emoStatus: state.emoStatus === 'all' ? undefined : state.emoStatus,
    status: state.status === 'all' ? undefined : state.status,
    source: state.source === 'all' ? undefined : state.source,
    provenance: state.provenance === 'all' ? undefined : state.provenance,
    review: state.review === 'all' ? undefined : state.review,
    sort: state.sort,
    dir: state.dir,
    page: boundedInteger(state.page, 1, 1_000_000),
    pageSize: boundedInteger(state.pageSize, 15, 100),
  }

  if (state.tab === 'attention') query.attention = true
  else if (state.tab === 'labels') query.labels = true
  else if (state.tab === 'followUp') query.followUp = true
  else if (state.tab === 'abstain') query.abstain = true
  else if (state.tab === 'conflict') query.conflict = true
  else if (state.tab === 'unreviewed') query.review = 'unreviewed'

  return query
}

export function hasActiveQueueFilters(state: CallsQueueUiState): boolean {
  return (
    state.tab !== 'all' ||
    state.search.trim() !== '' ||
    state.priority !== 'all' ||
    state.opStatus !== 'all' ||
    state.emoStatus !== 'all' ||
    state.status !== 'all' ||
    state.source !== 'all' ||
    state.provenance !== 'all' ||
    state.review !== 'all'
  )
}

/**
 * Poll GET /api/calls ONLY while at least one call is queued or processing.
 * Never polls inference worker readiness or wakes remote GPU when idle.
 */
export function getCallsPollingInterval(data: CallListResponse | undefined, isError = false): number | false {
  if (!data || isError) return false
  if (data.counts.processing > 0) return 2500
  if (data.items.some((item) => item.status === 'queued' || item.status === 'processing')) return 2500
  return false
}

export function isCallProcessing(status: CallListItem['status']): boolean {
  return status === 'queued' || status === 'processing'
}

export const ALLOWED_AUDIO_EXTENSIONS = ['.wav', '.mp3', '.m4a'] as const
export const ALLOWED_DATA_EXTENSIONS = ['.json', '.csv'] as const
// Phase 1 default audio limit. The configured server / proxy can enforce a lower limit.
export const MAX_CLIENT_UPLOAD_BYTES = 300 * 1024 * 1024
export const MAX_CLIENT_DATA_BYTES = 16 * 1024 * 1024

function getLowerExtension(fileName: string): string {
  const idx = fileName.lastIndexOf('.')
  return idx >= 0 ? fileName.slice(idx).toLowerCase() : ''
}

export function validateAudioFile(file: Pick<File, 'name' | 'size'> | null): string | null {
  if (!file) return 'Vui lòng chọn tệp âm thanh (.wav, .mp3 hoặc .m4a).'
  const ext = getLowerExtension(file.name)
  if (!(ALLOWED_AUDIO_EXTENSIONS as readonly string[]).includes(ext)) {
    return 'Chỉ hỗ trợ tệp âm thanh định dạng WAV, MP3 hoặc M4A.'
  }
  if (!Number.isSafeInteger(file.size) || file.size <= 0) return 'Tệp âm thanh rỗng (0 byte).'
  if (file.size > MAX_CLIENT_UPLOAD_BYTES) return 'Tệp âm thanh vượt quá giới hạn 300 MiB (giới hạn mặc định).'
  return null
}

export function validateDataFile(file: Pick<File, 'name' | 'size'> | null, required: boolean): string | null {
  if (!file) return required ? 'Vui lòng chọn tệp kết quả (.json hoặc .csv).' : null
  const ext = getLowerExtension(file.name)
  if (!(ALLOWED_DATA_EXTENSIONS as readonly string[]).includes(ext)) {
    return 'Chỉ hỗ trợ tệp dữ liệu định dạng .json hoặc .csv.'
  }
  if (!Number.isSafeInteger(file.size) || file.size <= 0) return 'Tệp dữ liệu rỗng hoặc kích thước không hợp lệ.'
  if (file.size > MAX_CLIENT_DATA_BYTES) return 'Tệp transcript/kết quả tối đa 16 MiB.'
  return null
}

export function formatIsoDateShort(iso: string | null | undefined): string {
  if (!iso) return 'N/A'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return 'N/A'
  return new Intl.DateTimeFormat('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d)
}

export function getStageLabelVi(stage: CallListItem['stage']): string {
  switch (stage) {
    case 'validate':
      return 'Kiểm tra âm thanh'
    case 'transcribe':
      return 'Nhận dạng ASR'
    case 'diarize':
      return 'Tách người nói'
    case 'emotion':
      return 'Phân tích cảm xúc'
    case 'finalize':
      return 'Tổng hợp kết quả'
    case null:
      return 'Chưa có bước xử lý'
    default:
      return 'Bước xử lý chưa xác định'
  }
}
// A single mutation has one argument. Never forward TanStack's mutation context as AbortSignal.

export type CallCreationRequest =
  | { kind: 'upload'; params: UploadCallParams }
  | { kind: 'import'; params: ImportCallParams }

export const CALL_CREATION_POLICY = { retry: false, networkMode: 'always' } as const

export async function submitCallCreation(request: CallCreationRequest): Promise<{ id: string }> {
  const result = request.kind === 'upload'
    ? await uploadCall(request.params)
    : await importCallResults(request.params)
  if (typeof result.id !== 'string' || !result.id.trim()) {
    throw new ApiError('Máy chủ không trả về mã cuộc gọi hợp lệ.', { status: 202, code: 'invalid_creation_response' })
  }
  return result
}

// HTTP/network failures can occur after the server commits a call; no idempotency key in Phase 1.
export function isUncertainCreationError(error: unknown): boolean {
  return !(error instanceof ApiError) || error.isNetworkError || error.status === 0 || error.status >= 500 ||
    (error.status >= 200 && error.status < 300) || error.status === 408
}

export function createSubmissionGuard() {
  let locked = false
  return {
    acquire(): boolean { if (locked) return false; locked = true; return true },
    release(): void { locked = false },
    isLocked(): boolean { return locked },
  }
}

export function validateCallMetadata(meta: { title: string; agentName: string; customerName: string }): string | null {
  if (meta.title.trim().length > 200) return 'Tiêu đề tối đa 200 ký tự.'
  if (meta.agentName.trim().length > 120 || meta.customerName.trim().length > 120) return 'Tên nhân viên/khách hàng tối đa 120 ký tự.'
  return null
}
