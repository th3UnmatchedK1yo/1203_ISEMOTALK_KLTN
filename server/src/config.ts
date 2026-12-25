import path from 'node:path'

export type InferenceTransport = 'auto' | 'multipart' | 'legacy'

export interface Config {
  authDisabled?: boolean
  publicOrigin?: string
  trustProxy?: boolean
  host: string
  port: number
  corsOrigin: string
  dataDir: string
  uploadsDir: string
  dbFile: string
  inferenceUrl: string
  inferenceApiKey: string
  inferenceTransport: InferenceTransport
  audioMinutes24h?: number
  maxActiveJobs?: number
  maxUploadBytes: number
  minDurationSec: number
  maxDurationSec: number
}

function parseTransport(raw: string | undefined): InferenceTransport {
  const v = (raw ?? 'auto').trim().toLowerCase()
  if (v === 'multipart' || v === 'legacy' || v === 'auto') return v
  throw new Error(`Invalid INFERENCE_TRANSPORT: ${v}`)
}

export function isLocalInferenceUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl)
    return u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]' || u.hostname === '::1'
  } catch {
    return false
  }
}

export function useMultipartTransport(config: Pick<Config, 'inferenceTransport' | 'inferenceUrl'>): boolean {
  if (config.inferenceTransport === 'multipart') return true
  if (config.inferenceTransport === 'legacy') return false
  return !isLocalInferenceUrl(config.inferenceUrl)
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const dataDir = overrides.dataDir ?? path.resolve(process.env.ISEMO_DATA_DIR ?? 'server/data')
  const inferenceUrl = (process.env.INFERENCE_BASE_URL ?? process.env.INFERENCE_URL ?? 'http://127.0.0.1:8001').replace(/\/+$/, '')
  const cfg: Config = {
    authDisabled: process.env.NODE_ENV === 'test',
    publicOrigin: process.env.ISEMO_PUBLIC_ORIGIN || undefined,
    trustProxy: process.env.TRUST_PROXY === '1',
    host: process.env.HOST ?? '127.0.0.1',
    port: Number(process.env.PORT ?? 3001),
    corsOrigin: process.env.CORS_ORIGIN ?? '*',
    dataDir,
    uploadsDir: path.join(dataDir, 'uploads'),
    dbFile: path.join(dataDir, 'isemotalk.db'),
    inferenceUrl,
    inferenceApiKey: (process.env.INFERENCE_API_KEY ?? process.env.ISEMO_API_KEY ?? '').trim(),
    inferenceTransport: parseTransport(process.env.INFERENCE_TRANSPORT),
    audioMinutes24h: Number(process.env.ISEMO_AUDIO_MINUTES_24H ?? 0),
    maxActiveJobs: Number(process.env.ISEMO_MAX_ACTIVE_JOBS ?? 0),
    maxUploadBytes: Number(process.env.MAX_UPLOAD_MB ?? 300) * 1024 * 1024,
    minDurationSec: 1,
    maxDurationSec: 3 * 60 * 60,
    ...overrides,
  }
  for(const n of [cfg.audioMinutes24h,cfg.maxActiveJobs])
    if(n!==undefined&&(!Number.isSafeInteger(n)||n<0||!Number.isSafeInteger(60*n)))throw new Error('Invalid ISEmoTalk admission limit')
  if (!Number.isInteger(cfg.port) || cfg.port < 1 || cfg.port > 65535) throw new Error('Invalid web port')
  if (cfg.publicOrigin) {
    const u = new URL(cfg.publicOrigin)
    if (u.protocol !== 'https:' || u.origin !== cfg.publicOrigin || u.username || u.password) throw new Error('ISEMO_PUBLIC_ORIGIN must be a canonical HTTPS origin without path')
  }
  if (cfg.trustProxy && !['127.0.0.1', '::1'].includes(cfg.host)) throw new Error('Trusted proxy requires loopback binding')
  cfg.inferenceTransport = parseTransport(cfg.inferenceTransport)
  const url = new URL(cfg.inferenceUrl)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new Error('Invalid inference base URL')
  cfg.inferenceUrl = cfg.inferenceUrl.replace(/\/+$/, '')
  if (!Number.isSafeInteger(cfg.maxUploadBytes) || cfg.maxUploadBytes <= 0 ||
      !Number.isFinite(cfg.minDurationSec) || !Number.isFinite(cfg.maxDurationSec) ||
      cfg.minDurationSec <= 0 || cfg.maxDurationSec < cfg.minDurationSec)
    throw new Error('Invalid audio limits')
  return cfg
}