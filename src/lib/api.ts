import type {
  AnalyticsFilter,
  AnalyticsResponse,
  AuditLogEntry,
  CallDetail,
  CallListQuery,
  CallListResponse,
  Provenance,
  InferenceReachableHealth,
  ReviewRequestBody,
  SwapSpeakersRequestBody,
  SystemStatusResponse,
} from '@/types/api'

export class ApiError extends Error {
  readonly status: number
  readonly code?: string
  readonly details?: string[]
  readonly currentVersion?: number
  readonly utteranceIds?: string[]
  readonly isNetworkError: boolean

  constructor(
    message: string,
    opts: {
      status: number
      code?: string
      details?: string[]
      currentVersion?: number
      utteranceIds?: string[]
      isNetworkError?: boolean
    },
  ) {
    super(message)
    this.name = 'ApiError'
    this.status = opts.status
    this.code = opts.code
    this.details = opts.details
    this.currentVersion = opts.currentVersion
    this.utteranceIds = opts.utteranceIds
    this.isNetworkError = opts.isNetworkError ?? false
  }
}

export function isAbortError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'name' in err && err.name === 'AbortError'
}

function propagateCancellation(err: unknown, signal?: AbortSignal | null): void {
  if (signal?.aborted) throw signal.reason ?? err
  if (isAbortError(err)) throw err
}

function networkError(): ApiError {
  return new ApiError('Không thể kết nối tới máy chủ API hoặc kết nối đã bị gián đoạn.', {
    status: 0, code: 'network_error', isNetworkError: true,
  })
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function strings(v: unknown): string[] | undefined {
  return Array.isArray(v) && v.every((x) => typeof x === 'string') ? v : undefined
}

function buildQuery(params: Record<string, string | number | boolean | undefined | null>): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '' || v === false) continue
    sp.set(k, v === true ? '1' : String(v))
  }
  const qs = sp.toString()
  return qs ? `?${qs}` : ''
}

async function parseErrorResponse(res: Response, signal?: AbortSignal | null): Promise<ApiError> {
  const fallback = `Yêu cầu thất bại (HTTP ${res.status}).`
  let body: unknown
  try {
    body = await res.json()
  } catch (err) {
    propagateCancellation(err, signal)
    // Do not surface raw HTML / reverse proxy stack traces in the UI.
    return new ApiError(fallback, { status: res.status })
  }
  if (!isRecord(body)) return new ApiError(fallback, { status: res.status })
  return new ApiError(
    (typeof body.error === 'string' && body.error.trim()) ||
    (typeof body.message === 'string' && body.message.trim()) || fallback,
    {
      status: res.status,
      code: typeof body.code === 'string' ? body.code : undefined,
      details: strings(body.details),
      currentVersion: typeof body.currentVersion === 'number' && Number.isSafeInteger(body.currentVersion) ? body.currentVersion : undefined,
      utteranceIds: strings(body.utteranceIds),
    },
  )
}

/** All current JSON endpoints return an object. Only DELETE may return 204. */
export async function requestJson<T>(url: string, init: RequestInit = {}, allowNoContent = false): Promise<T> {
  let res: Response
  try {
    res = await fetch(url, { ...init, credentials: 'same-origin' })
  } catch (err) {
    propagateCancellation(err, init.signal)
    throw networkError()
  }
  if (!res.ok) {
    if (res.status === 401 && !url.startsWith('/api/auth/') && typeof window !== 'undefined') window.dispatchEvent(new Event('isemo:unauthenticated'))
    throw await parseErrorResponse(res, init.signal)
  }
  if (res.status === 204 && allowNoContent) return undefined as T
  let raw: string
  try {
    raw = await res.text()
  } catch (err) {
    propagateCancellation(err, init.signal)
    throw networkError()
  }
  let body: unknown
  try { body = JSON.parse(raw) } catch { body = null }
  if (!isRecord(body)) throw new ApiError('Máy chủ trả về phản hồi JSON không hợp lệ hoặc rỗng.', {
    status: res.status, code: 'invalid_json',
  })
  // DTO declarations are checked against Phase 1, not a complete runtime schema validator.
  return body as T
}

const enc = (id: string) => encodeURIComponent(id)

// ---- System ----
export function getSystemStatus(signal?: AbortSignal): Promise<SystemStatusResponse> {
  return requestJson<SystemStatusResponse>('/api/system/status', { signal })
}

/** Shared query policy for the manual worker check. Constructing these options does not fetch.
 * networkMode=always prevents an offline click from being queued until reconnect.
 * The shell uses refetch({ cancelRefetch: false }) to coalesce repeated clicks.
 */
export const manualSystemStatusQueryOptions = {
  queryKey: ['system-status'] as const,
  queryFn: ({ signal }: { signal: AbortSignal }) => getSystemStatus(signal),
  enabled: false,
  retry: false as const,
  refetchOnWindowFocus: false as const,
  refetchOnReconnect: false as const,
  refetchOnMount: false as const,
  refetchInterval: false as const,
  networkMode: 'always' as const,
  staleTime: Infinity,
}

/** Explicit manual readiness check only; never invoke in background polling. */
export function checkInferenceReadiness(signal?: AbortSignal): Promise<InferenceReachableHealth> {
  return requestJson('/api/inference/warmup', { signal })
}

// ---- Calls ----
export function listCalls(query: CallListQuery = {}, signal?: AbortSignal): Promise<CallListResponse> {
  const qs = buildQuery({
    search: query.search?.trim() || undefined,
    priority: query.priority,
    review: query.review,
    status: query.status,
    provenance: query.provenance,
    source: query.source,
    opStatus: query.opStatus,
    emoStatus: query.emoStatus,
    attention: query.attention ? true : undefined,
    labels: query.labels ? true : undefined,
    followUp: query.followUp ? true : undefined,
    abstain: query.abstain ? true : undefined,
    conflict: query.conflict ? true : undefined,
    sort: query.sort,
    dir: query.dir,
    page: query.page,
    pageSize: query.pageSize,
  })
  return requestJson<CallListResponse>(`/api/calls${qs}`, { signal })
}

export function getCallDetail(callId: string, signal?: AbortSignal): Promise<CallDetail> {
  return requestJson<CallDetail>(`/api/calls/${enc(callId)}`, { signal })
}

export function getCallAuditLogs(callId: string, limit = 50, signal?: AbortSignal): Promise<{ items: AuditLogEntry[] }> {
  return requestJson<{ items: AuditLogEntry[] }>(`/api/calls/${enc(callId)}/audit-logs${buildQuery({ limit })}`, { signal })
}

export function getAuditLogs(limit = 50, signal?: AbortSignal): Promise<{ items: AuditLogEntry[] }> {
  return requestJson<{ items: AuditLogEntry[] }>(`/api/audit-logs${buildQuery({ limit })}`, { signal })
}

export interface UploadCallParams {
  audio: File
  transcript?: File | null
  title?: string
  agentName?: string
  customerName?: string
  callDate?: string
  agentChannel?: 0 | 1
}

/** FormData upload without manual Content-Type so browser generates multipart boundary. No auto-retry. */
export function uploadCall(params: UploadCallParams, signal?: AbortSignal): Promise<{ id: string }> {
  const form = new FormData()
  form.append('audio', params.audio)
  if (params.transcript) form.append('transcript', params.transcript)
  if (params.title?.trim()) form.append('title', params.title.trim())
  if (params.agentName?.trim()) form.append('agentName', params.agentName.trim())
  if (params.customerName?.trim()) form.append('customerName', params.customerName.trim())
  if (params.callDate?.trim()) form.append('callDate', params.callDate.trim())
  if (params.agentChannel !== undefined) form.append('agentChannel', String(params.agentChannel))
  return requestJson<{ id: string }>('/api/calls/upload', { method: 'POST', body: form, signal })
}

export interface ImportCallParams {
  results: File
  audio?: File | null
  title?: string
  agentName?: string
  customerName?: string
  callDate?: string
  agentChannel?: 0 | 1
}

export function importCallResults(params: ImportCallParams, signal?: AbortSignal): Promise<{ id: string }> {
  const form = new FormData()
  form.append('results', params.results)
  if (params.audio) form.append('audio', params.audio)
  if (params.title?.trim()) form.append('title', params.title.trim())
  if (params.agentName?.trim()) form.append('agentName', params.agentName.trim())
  if (params.customerName?.trim()) form.append('customerName', params.customerName.trim())
  if (params.callDate?.trim()) form.append('callDate', params.callDate.trim())
  if (params.agentChannel !== undefined) form.append('agentChannel', String(params.agentChannel))
  return requestJson<{ id: string }>('/api/calls/import', { method: 'POST', body: form, signal })
}

export function submitCallReview(callId: string, body: ReviewRequestBody, signal?: AbortSignal): Promise<CallDetail> {
  return requestJson<CallDetail>(`/api/calls/${enc(callId)}/review`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  })
}

export function swapCallSpeakers(callId: string, body: SwapSpeakersRequestBody, signal?: AbortSignal): Promise<CallDetail> {
  return requestJson<CallDetail>(`/api/calls/${enc(callId)}/swap-speakers`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  })
}

export function retryCall(callId: string, signal?: AbortSignal): Promise<{ id: string }> {
  return requestJson<{ id: string }>(`/api/calls/${enc(callId)}/retry`, { method: 'POST', signal })
}

export function deleteCall(callId: string, signal?: AbortSignal): Promise<void> {
  return requestJson<void>(`/api/calls/${enc(callId)}`, { method: 'DELETE', signal }, true)
}

// ---- Analytics ----
export function getAnalytics(filter: AnalyticsFilter = {}, signal?: AbortSignal): Promise<AnalyticsResponse> {
  const qs = buildQuery({
    provenance: filter.provenance,
    from: filter.from,
    to: filter.to,
  })
  return requestJson<AnalyticsResponse>(`/api/analytics${qs}`, { signal })
}

// ---- Media & Export URL builders (strictly aligned with supported backend query params) ----
export const callAudioUrl = (callId: string) => `/api/calls/${enc(callId)}/audio`
export const callExportCsvUrl = (callId: string) => `/api/calls/${enc(callId)}/export.csv`
export const callExportJsonUrl = (callId: string) => `/api/calls/${enc(callId)}/export.json`

export function analyticsCsvUrl(filter: AnalyticsFilter = {}): string {
  return `/api/export/analytics.csv${buildQuery({ provenance: filter.provenance, from: filter.from, to: filter.to })}`
}

export function reviewsCsvUrl(opts: { ids?: string[]; provenance?: Provenance } = {}): string {
  if (opts.ids && opts.ids.length === 0) throw new Error('Chưa chọn cuộc gọi để xuất.')
  return `/api/export/reviews.csv${buildQuery({
    ids: opts.ids?.length ? opts.ids.join(',') : undefined,
    provenance: opts.provenance,
  })}`
}

export function feedbackJsonlUrl(opts: { provenance?: Provenance } = {}): string {
  return `/api/export/feedback.jsonl${buildQuery({ provenance: opts.provenance })}`
}