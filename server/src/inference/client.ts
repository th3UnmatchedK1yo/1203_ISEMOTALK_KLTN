import { openAsBlob } from 'node:fs'
import path from 'node:path'
import { EMOTIONS, type Decision, type Emotion, type Prediction, type Speaker } from '../domain'

export interface ComponentHealth {
  adapter: string
  ready: boolean
  mock: boolean
  verified?: boolean
  detail: string
}

export interface HealthInfo {
  status: 'ok' | 'degraded'
  mode: 'mock' | 'real' | 'mixed'
  device: string
  ffmpeg: boolean
  contractVersion?: string
  components: { asr: ComponentHealth; diarization: ComponentHealth; ser: ComponentHealth }
}

export interface ProbeResult {
  duration: number
  channels: number
  sampleRate: number
  peaks: number[]
}

export interface TranscribeSegment {
  start: number
  end: number
  text: string
  speaker?: Speaker
  asrConf?: number | null
}

export interface TranscribeResult {
  segments: TranscribeSegment[]
  speakerSource: 'channel' | 'mock' | 'none'
  provenance: 'mock' | 'real'
}

export interface DiarizeResult {
  speakers: Speaker[]
  method: 'model' | 'mock' | 'none'
  detail?: string
}

export interface EmotionRequestItem {
  id: string
  start: number
  end: number
  text: string
  speaker: Speaker
  asrConf?: number | null
}

export interface EmotionPredictionItem {
  id: string
  acoustic: Prediction | null
  lexical: Prediction | null
  fused: Prediction
  gateBeta?: number | null
  jsdCrossModal?: number | null
  asrConf?: number | null
  reliabilityScore?: number | null
  conformalSet?: Emotion[] | null
  decision?: Decision | null
  abstainReason?: string | null
  conflictAlert?: boolean | null
  metadataStatus?: 'mock' | 'complete' | 'incomplete' | null
  jsdBasis?: string | null
}

export interface EmotionResult {
  provenance: 'mock' | 'real'
  predictions: EmotionPredictionItem[]
}

export interface AnalyzeRequest {
  jobId?: string
  filePath: string
  fileName?: string
  mimeType?: string
  agentChannel: number
  utterances?: Array<{ id?: string; start: number; end: number; text: string; speaker?: Speaker; asrConf?: number | null }>
}

export interface AnalyzeResult {
  stageDurationsMs?: Partial<Record<'validate' | 'transcribe' | 'diarize' | 'emotion', number>>
  contractVersion?: string
  asrProvenance?: string
  serProvenance?: string
  diarizationProvenance?: string
  probe: ProbeResult
  speakerSource: 'channel' | 'model' | 'provided' | 'mock' | 'none' | 'unassigned'
  provenance: 'mock' | 'real'
  utterances: Array<{ id: string; start: number; end: number; text: string; speaker: Speaker; asrConf?: number | null }>
  predictions: EmotionPredictionItem[]
}

export type InferenceErrorCode = 'unavailable' | 'not_ready' | 'bad_input' | 'failed'

export class InferenceError extends Error {
  constructor(public code: InferenceErrorCode, message: string, public readonly audioRejected = false) {
    super(message)
  }
}

export interface InferenceClient {
  health(): Promise<HealthInfo>
  warmup?(): Promise<HealthInfo>
  probe(req: { path: string }): Promise<ProbeResult>
  transcribe(req: { path: string; agentChannel: number }): Promise<TranscribeResult>
  diarize(req: { path: string; segments: TranscribeSegment[] }): Promise<DiarizeResult>
  emotion(req: { path: string; utterances: EmotionRequestItem[]; agentChannel?: number }): Promise<EmotionResult>
  analyze?(req: AnalyzeRequest): Promise<AnalyzeResult>
}

const RETRYABLE_STATUS = new Set([502, 503, 504])
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export class HttpInferenceClient implements InferenceClient {
  private baseUrl: string

  constructor(baseUrl: string, private apiKey = '') {
    this.baseUrl = baseUrl.replace(/\/+$/, '')
  }

  private authHeaders(extra: Record<string, string> = {}): Record<string, string> {
    return this.apiKey ? { ...extra, 'X-API-Key': this.apiKey } : extra
  }

  private async request<T>(
    method: 'GET' | 'POST',
    route: string,
    makeInit: () => { headers?: Record<string, string>; body?: RequestInit['body'] },
    timeoutMs: number,
    retries = 0,
  ): Promise<T> {
    let attempt = 0
    while (true) {
      let res: Response
      try {
        const init = makeInit()
        res = await fetch(`${this.baseUrl}${route}`, {
          method,
          headers: init.headers,
          body: init.body,
          signal: AbortSignal.timeout(timeoutMs),
          redirect: 'error',
        })
      } catch (e) {
        const timeout = (e as Error).name === 'TimeoutError'
        throw new InferenceError(
          'unavailable',
          timeout
            ? 'Dịch vụ suy luận phản hồi quá chậm (hết thời gian chờ).'
            : `Không kết nối được dịch vụ suy luận tại ${this.baseUrl}.`,
        )
      }

      if (!res.ok) {
        let code: InferenceErrorCode =
          res.status === 503 ? 'not_ready' : res.status >= 400 && res.status < 500 ? 'bad_input' : 'failed'
        let message = `Dịch vụ suy luận lỗi (${res.status}).`
        let explicitNotReady = false
        let audioRejected = false
        try {
          const j = (await res.json()) as { detail?: string | { code?: string; message?: string } }
          if (typeof j.detail === 'string') message = j.detail
          else if (j.detail?.message) {
            message = j.detail.message
            audioRejected = res.status === 400 && j.detail.code === 'bad_audio'
            if (j.detail.code === 'model_not_ready') { code = 'not_ready'; explicitNotReady = true }
          }
        } catch {
          /* keep default */
        }
        // Retry once on transient cold-start 502/503/504 (except explicit model_not_ready)
        if (RETRYABLE_STATUS.has(res.status) && !explicitNotReady && attempt < retries) {
          attempt++
          await sleep(2_500)
          continue
        }
        throw new InferenceError(code, message, audioRejected)
      }
      try { return (await res.json()) as T } catch { throw new InferenceError('failed', 'Invalid JSON from inference worker.') }
    }
  }

  private callJson<T>(method: 'GET' | 'POST', route: string, body: unknown, timeoutMs: number, retries = 0): Promise<T> {
    return this.request<T>(
      method,
      route,
      () => ({
        headers: this.authHeaders(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      timeoutMs,
      retries,
    )
  }

  health() {
    return this.callJson<HealthInfo>('GET', '/v1/health', undefined, 6_000)
  }

  warmup() {
    return this.callJson<HealthInfo>('GET', '/v1/health', undefined, 60_000, 1)
  }

  probe(req: { path: string }) {
    return this.callJson<ProbeResult>('POST', '/v1/audio/probe', req, 120_000)
  }

  transcribe(req: { path: string; agentChannel: number }) {
    return this.callJson<TranscribeResult>(
      'POST',
      '/v1/transcribe',
      { path: req.path, agent_channel: req.agentChannel },
      60 * 60_000,
    )
  }

  diarize(req: { path: string; segments: TranscribeSegment[] }) {
    return this.callJson<DiarizeResult>('POST', '/v1/diarize', req, 30 * 60_000)
  }

  emotion(req: { path: string; utterances: EmotionRequestItem[]; agentChannel?: number }) {
    return this.callJson<EmotionResult>(
      'POST',
      '/v1/emotion',
      { path: req.path, utterances: req.utterances, agent_channel: req.agentChannel ?? 0 },
      30 * 60_000,
    )
  }

  async analyze(req: AnalyzeRequest): Promise<AnalyzeResult> {
    const fileName = req.fileName ?? path.basename(req.filePath)
    const mimeType = req.mimeType ?? 'application/octet-stream'
    const blob = await openAsBlob(req.filePath, { type: mimeType })
    return this.request<AnalyzeResult>(
      'POST',
      '/v1/analyze',
      () => {
        const form = new FormData()
        form.append('file', blob, fileName)
        form.append('agent_channel', String(req.agentChannel))
        if (req.utterances !== undefined) {
          form.append('utterances_json', JSON.stringify(req.utterances))
        }
        return { headers: this.authHeaders(req.jobId ? { 'X-Job-ID': req.jobId } : {}), body: form }
      },
      180_000,
      // A gateway failure is ambiguous. Never repeat an expensive POST automatically.
      0,
    )
  }
}

const isUnit = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1
const isEmotion = (v: unknown): v is Emotion => typeof v === 'string' && EMOTIONS.some((e) => e === v)
const invalid = (message: string): never => { throw new InferenceError('failed', `Invalid inference response: ${message}`) }

function validatePrediction(p: Prediction | null, required: boolean, strict: boolean): void {
  if (p === null && !required) return
  if (!p || !isEmotion(p.emotion) || !isUnit(p.confidence)) invalid('prediction')
  const probs = p!.probs
  if (probs == null) { if (strict) invalid('missing probability vector'); return }
  if (Object.keys(probs).length !== 4 || EMOTIONS.some((e) => !isUnit(probs[e]))) invalid('probability vector')
  const sum = EMOTIONS.reduce((n, e) => n + probs[e], 0)
  if (Math.abs(sum - 1) > 0.001 || Math.abs(probs[p!.emotion] - p!.confidence) > 0.001 ||
      probs[p!.emotion] + 1e-8 < Math.max(...EMOTIONS.map((e) => probs[e]))) invalid('probability consistency')
}

/** Verify exact ID coverage and contract data before any database write. */
export function validatePredictions(predictions: EmotionPredictionItem[], expectedIds: string[], strictV2 = false): Map<string, EmotionPredictionItem> {
  if (!Array.isArray(predictions) || new Set(expectedIds).size !== expectedIds.length || predictions.length !== expectedIds.length)
    invalid('prediction count or IDs')
  const expected = new Set(expectedIds)
  const out = new Map<string, EmotionPredictionItem>()
  for (const p of predictions) {
    if (!p || !expected.has(p.id) || out.has(p.id)) invalid('duplicate or unexpected prediction ID')
    const v2 = strictV2 || p.decision != null || p.metadataStatus != null
    validatePrediction(p.acoustic, false, v2)
    validatePrediction(p.lexical, false, v2)
    validatePrediction(p.fused, true, v2)
    for (const key of ['gateBeta', 'jsdCrossModal', 'asrConf', 'reliabilityScore'] as const) {
      if (p[key] != null && !isUnit(p[key])) invalid(key)
      if (v2 && !(key in p)) invalid(`missing ${key}`)
    }
    if (v2) {
      if (!['AUTO_ACCEPT', 'ABSTAIN'].includes(p.decision ?? '') || typeof p.conflictAlert !== 'boolean' || !('conformalSet' in p)) invalid('selective decision fields')
      if (p.conformalSet !== null && (!Array.isArray(p.conformalSet) || p.conformalSet.some((e) => !isEmotion(e)) || new Set(p.conformalSet).size !== p.conformalSet.length)) invalid('conformal set')
      if (p.decision === 'AUTO_ACCEPT' && (p.conformalSet?.length !== 1 || p.conformalSet[0] !== p.fused.emotion || p.gateBeta == null || p.reliabilityScore == null || p.metadataStatus === 'incomplete')) invalid('AUTO_ACCEPT without valid singleton or metadata')
      if (p.decision === 'ABSTAIN' && (typeof p.abstainReason !== 'string' || !p.abstainReason.trim())) invalid('missing abstain reason')
      if (!p.lexical && (p.jsdCrossModal != null || p.conflictAlert)) invalid('textless modal conflict')
      if (p.metadataStatus != null && !['mock', 'complete', 'incomplete'].includes(p.metadataStatus)) invalid('metadata status')
    }
    out.set(p.id, p)
  }
  return out
}

export function validateAnalyzeResult(result: AnalyzeResult, expectedIds?: string[]): Map<string, EmotionPredictionItem> {
  if (!result || result.contractVersion !== 'ra_alser_v2' || !['real', 'mock'].includes(result.provenance) ||
      !['channel', 'model', 'provided', 'mock', 'none', 'unassigned'].includes(result.speakerSource)) invalid('analyze contract/version/provenance')
  const timings = result.stageDurationsMs
  if (timings !== undefined && (!timings || typeof timings !== 'object' || Array.isArray(timings) ||
      Object.entries(timings).some(([k,v]) => !['validate','transcribe','diarize','emotion'].includes(k) ||
        !Number.isFinite(v) || v < 0))) invalid('inference stage duration')
  const p = result.probe
  if (!p || !Number.isFinite(p.duration) || p.duration <= 0 || !Number.isInteger(p.channels) || p.channels < 1 ||
      !Number.isInteger(p.sampleRate) || p.sampleRate < 1 || !Array.isArray(p.peaks) || p.peaks.some((v) => !isUnit(v))) invalid('audio probe')
  if (!Array.isArray(result.utterances) || result.utterances.length === 0 || result.utterances.length > 5000) invalid('utterance count')
  const ids = result.utterances.map((u) => {
    if (!u || typeof u.id !== 'string' || !u.id || typeof u.text !== 'string' || !['agent', 'customer', 'unknown'].includes(u.speaker) ||
        !Number.isFinite(u.start) || !Number.isFinite(u.end) || u.start < 0 || u.end <= u.start || u.end > p.duration + 0.02 ||
        (u.asrConf != null && !isUnit(u.asrConf))) invalid('utterance fields')
    return u.id
  })
  if (expectedIds && (ids.length !== expectedIds.length || new Set(ids).size !== ids.length || ids.some((id) => !expectedIds.includes(id)))) invalid('transcript override ID coverage')
  return validatePredictions(result.predictions, ids, true)
}
