import { randomUUID } from 'node:crypto'
import path from 'node:path'
import fs from 'node:fs'
import { type Config, useMultipartTransport } from './config'
import type { DB } from './db'
import {
  STAGE_ORDER,
  type CallSource,
  type Provenance,
  type Speaker,
  type SpeakerSource,
  type StageEntry,
  type StageKey,
} from './domain'
import { InferenceError, validateAnalyzeResult, validatePredictions, type EmotionPredictionItem, type InferenceClient } from './inference/client'
import * as repo from './repo'
import { probeImportedAudio } from './local-probe'
import { resolveStoredAudio } from './storage'

export const STAGE_LABELS: Record<StageKey, string> = {
  validate: 'Kiểm tra âm thanh', transcribe: 'Nhận dạng giọng nói (ASR)',
  diarize: 'Xác định người nói', emotion: 'Phân tích cảm xúc', finalize: 'Tạo kết quả',
}

const WEIGHTS: Record<StageKey, number> = { validate: 10, transcribe: 40, diarize: 15, emotion: 30, finalize: 5 }

export function planStages(source: CallSource, hasAudio: boolean): StageEntry[] {
  const pend = (stage: StageKey): StageEntry => ({ stage, state: 'pending' })
  const skip = (stage: StageKey, detail: string): StageEntry => ({ stage, state: 'skipped', detail })
  if (source === 'upload') return STAGE_ORDER.map(pend)
  if (source === 'transcript_import')
    return [pend('validate'), skip('transcribe', 'Đã có transcript được nhập'), pend('diarize'), pend('emotion'), pend('finalize')]
  return [
    hasAudio ? pend('validate') : skip('validate', 'Không có tệp âm thanh'),
    skip('transcribe', 'Kết quả được nhập sẵn'),
    skip('diarize', 'Kết quả được nhập sẵn'),
    skip('emotion', 'Kết quả được nhập sẵn'),
    pend('finalize'),
  ]
}

const progressOf = (log: StageEntry[]): number =>
  Math.min(
    100,
    Math.round(
      log.reduce(
        (a, e) => a + (e.state === 'done' || e.state === 'skipped' ? WEIGHTS[e.stage] : e.state === 'running' ? WEIGHTS[e.stage] / 2 : 0),
        0,
      ),
    ),
  )

type Row = Record<string, any>

export class PipelineError extends Error {}

export class Pipeline {
  private queue: string[] = []
  private running = false
  private activeId: string | null = null
  private idleWaiters: Array<() => void> = []

  constructor(
    private db: DB,
    private config: Config,
    private client: InferenceClient,
    private log: (msg: string, err?: unknown) => void = () => {},
  ) {}

  resume(): void {
    const rows = this.db.prepare("SELECT id, stage_log FROM calls WHERE status IN ('queued','processing') ORDER BY created_at").all() as Row[]
    for (const r of rows) {
      const log = (JSON.parse(r.stage_log) as StageEntry[]).map((e) => (e.state === 'running' ? { ...e, state: 'pending' as const } : e))
      repo.updateCall(this.db, r.id, { stageLog: log, status: 'queued' })
      this.enqueue(r.id)
    }
  }

  enqueue(id: string): void {
    if (id === this.activeId) return
    if (!this.queue.includes(id)) this.queue.push(id)
    void this.pump()
  }

  onIdle(): Promise<void> {
    if (!this.running && this.queue.length === 0) return Promise.resolve()
    return new Promise((resolve) => this.idleWaiters.push(resolve))
  }

  private async pump(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      while (this.queue.length) {
        const id = this.queue.shift()!
        this.activeId = id
        try {
          await this.run(id)
        } catch (e) {
          this.log(`pipeline crashed for ${id}`, e)
        } finally {
          this.activeId = null
        }
      }
    } finally {
      this.running = false
      this.idleWaiters.splice(0).forEach((r) => r())
    }
  }

  private save(id: string, log: StageEntry[], extra: Record<string, unknown> = {}): void {
    repo.updateCall(this.db, id, { stageLog: log, progress: progressOf(log), ...extra })
  }

  private shouldUseMultipart(row: Row): boolean {
    return (
      Boolean(row.audio_file) &&
      (row.source === 'upload' || row.source === 'transcript_import') &&
      useMultipartTransport(this.config)
    )
  }

  private async run(id: string): Promise<void> {
    const row = repo.getCallRow(this.db, id)
    if (!row) return
    const log = JSON.parse(row.stage_log) as StageEntry[]
    this.save(id, log, { status: 'processing', error: null })

    if (this.shouldUseMultipart(row)) {
      const ok = await this.runMultipartAnalyze(id, row, log)
      if (!ok) return
    }

    for (const entry of log) {
      if (entry.state === 'done' || entry.state === 'skipped') continue
      entry.state = 'running'
      entry.startedAt = new Date().toISOString()
      entry.detail = undefined
      this.save(id, log, { stage: entry.stage })
      try {
        const outcome = await this.runStage(id, entry.stage)
        entry.state = outcome.skipped ? 'skipped' : 'done'
        entry.detail = outcome.detail
        entry.endedAt = new Date().toISOString()
        this.save(id, log)
      } catch (e) {
        this.failStage(id, log, entry, e)
        return
      }
    }
    this.save(id, log, { status: 'ready', stage: null, error: null, progress: 100 })
  }

  private failStage(id: string, log: StageEntry[], entry: StageEntry, e: unknown): void {
    const message = e instanceof InferenceError || e instanceof PipelineError ? e.message : `Lỗi nội bộ: ${(e as Error).message}`
    if (!(e instanceof InferenceError || e instanceof PipelineError)) this.log(`stage ${entry.stage} failed for ${id}`, e)
    entry.state = 'failed'
    entry.detail = message
    entry.endedAt = new Date().toISOString()
    this.save(id, log, { status: 'failed', error: message, stage: entry.stage })
  }

  /** Stateless single round-trip via POST /v1/analyze (for Modal GPU / remote worker). */
  private async runMultipartAnalyze(id: string, row: Row, log: StageEntry[]): Promise<boolean> {
    const preStages: StageKey[] = ['validate', 'transcribe', 'diarize', 'emotion']
    const pendingPre = log.filter((e) => preStages.includes(e.stage) && e.state !== 'done' && e.state !== 'skipped')
    if (pendingPre.length === 0) return true

    const now = new Date().toISOString()
    const firstStage = pendingPre[0]
    // Resume the same job after a restart. An explicit retry resets the failed stage.
    firstStage.workerJobId ??= randomUUID().replaceAll('-', '')
    firstStage.state = 'running'
    firstStage.startedAt = now
    this.save(id, log, { stage: firstStage.stage })

    try {
      if (!this.client.analyze) throw new PipelineError('Multipart transport requires an analyze-capable inference client.')
      const existing = row.source === 'transcript_import' ? repo.getUtterances(this.db, id) : []
      if (row.source === 'transcript_import' && !existing.length) throw new PipelineError('Transcript import has no utterances.')
      const res = await this.client.analyze({
        jobId: firstStage.workerJobId,
        filePath: this.audioPath(row),
        fileName: row.audio_name ?? undefined,
        mimeType: row.audio_mime ?? undefined,
        agentChannel: row.agent_channel,
        utterances: existing.length
          ? existing.map((u) => ({ id: u.id, start: u.start, end: u.end, text: u.text, speaker: u.speaker, asrConf: u.asrConf }))
          : undefined,
      })

      const byId = validateAnalyzeResult(res, row.source === 'transcript_import' ? existing.map((u) => u.id) : undefined)
      const p = res.probe
      if (p.duration < this.config.minDurationSec || p.duration > this.config.maxDurationSec)
        throw new PipelineError('Audio duration outside configured limits.')
      if (row.source === 'transcript_import') {
        const sourceById = new Map(existing.map((u) => [u.id, u]))
        for (const u of res.utterances) {
          const orig = sourceById.get(u.id)!
          if (Math.abs(orig.start - u.start) > 0.001 || Math.abs(orig.end - u.end) > 0.001 ||
              orig.text.trim() !== u.text.trim() || (orig.speaker !== 'unknown' && orig.speaker !== u.speaker))
            throw new PipelineError('Remote worker changed the provided transcript or speaker assignment.')
        }
      }
      // Include predictions, utterances, call metadata and completion log in one SQLite transaction.
      // Do not mutate the in-memory log until commit succeeds (retry/resume safety).
      const nextLog = log.map((e) => ({ ...e }))
      this.db.transaction(() => {
        if (row.source === 'upload') {
          repo.replaceUtterances(this.db, id, res.utterances.map((u) => ({
            speaker: u.speaker, text: u.text, start: u.start, end: u.end, asrConf: u.asrConf ?? null,
          })))
          const inserted = repo.getUtterances(this.db, id)
          if (inserted.length !== res.utterances.length) throw new PipelineError('Utterance insertion count mismatch.')
          const remapped: Record<string, EmotionPredictionItem> = Object.create(null)
          inserted.forEach((u, i) => {
            const orig = res.utterances[i]
            if (u.idx !== i || u.start !== orig.start || u.end !== orig.end || u.text !== orig.text || u.speaker !== orig.speaker)
              throw new PipelineError('Utterance insertion order mismatch.')
            remapped[u.id] = { ...byId.get(orig.id)!, id: u.id }
          })
          repo.setPredictions(this.db, id, remapped)
        } else {
          const spkMap: Record<string, Speaker> = Object.create(null)
          const unassigned = new Set(existing.filter((u) => u.speaker === 'unknown').map((u) => u.id))
          res.utterances.forEach((u) => { if (unassigned.has(u.id)) spkMap[u.id] = u.speaker })
          repo.setSpeakers(this.db, id, spkMap)
          repo.setPredictions(this.db, id, Object.fromEntries(byId))
        }
        const speakerSource: SpeakerSource =
          res.speakerSource === 'none' ? 'unassigned' : (res.speakerSource as SpeakerSource)
        const prov: Provenance = res.provenance === 'mock' || /^DEMO-\d{4}$/.test(id) ? 'mock' : 'real'
        repo.updateCall(this.db, id, {
          duration: p.duration,
          peaks: p.peaks,
          channels: p.channels,
          speakerSource,
          provenance: prov,
        })

        const ended = new Date().toISOString()
        for (const e of nextLog) {
          // endedAt marks receipt of the batch. Only the worker can time its own stages.
          if (e.stage !== 'finalize') delete e.inferenceMs
          if (e.stage === 'validate' && e.state !== 'skipped') {
            e.state = 'done'
            e.detail = `${p.duration.toFixed(1)} giây · ${p.channels === 1 ? 'mono' : p.channels + ' kênh'} · ${p.sampleRate} Hz`
            e.endedAt = ended
          } else if (e.stage === 'transcribe' && e.state !== 'skipped') {
            e.state = 'done'
            e.detail = `${res.utterances.length} câu${prov === 'mock' ? ' · mô phỏng' : ''}`
            e.endedAt = ended
          } else if (e.stage === 'diarize' && e.state !== 'skipped') {
            e.state = ['channel', 'provided', 'unassigned'].includes(speakerSource) ? 'skipped' : 'done'
            e.detail = speakerSource === 'channel' ? 'Tách theo kênh stereo' : speakerSource === 'model' ? 'Diarization (role assignment heuristic)' : speakerSource === 'provided' ? 'Đã có nhãn người nói' : speakerSource === 'mock' ? 'Mô phỏng' : 'Chưa gán tự động'
            e.endedAt = ended
          } else if (e.stage === 'emotion' && e.state !== 'skipped') {
            e.state = 'done'
            e.detail = `${res.predictions.length} câu (remote analyze)${prov === 'mock' ? ' · mô phỏng' : ''}`
            e.endedAt = ended
          }
          if (e.state === 'done' && e.stage !== 'finalize') {
            const ms = res.stageDurationsMs?.[e.stage]
            if (ms !== undefined) e.inferenceMs = ms
          }
        }
        this.save(id, nextLog)
      })()
      log.splice(0, log.length, ...nextLog)
      return true
    } catch (e) {
      this.failStage(id, log, firstStage, e)
      return false
    }
  }

  private audioPath(row: Row): string {
    if (!row.audio_file) throw new PipelineError('Cuộc gọi này không có tệp âm thanh. Hãy tạo lại bằng cách tải lên bản ghi âm.')
    const root = path.resolve(this.config.uploadsDir)
    const file = path.resolve(root, row.audio_file)
    const rel = path.relative(root, file)
    if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel))
      throw new PipelineError('Audio path outside uploads directory.')
    // Existing files must resolve inside the storage root. Missing files are reported by the selected adapter.
    if (!fs.existsSync(file)) return file
    const resolved = resolveStoredAudio(root, row.audio_file)
    if (!resolved) throw new PipelineError('Không tìm thấy tệp âm thanh hợp lệ trong thư mục uploads.')
    return resolved
  }

  private async runStage(id: string, stage: StageKey): Promise<{ detail?: string; skipped?: boolean }> {
    const row = repo.getCallRow(this.db, id)!
    const utts = () => repo.getUtterances(this.db, id)

    switch (stage) {
      case 'validate': {
        const file = this.audioPath(row)
        const p = row.source === 'results_import' && useMultipartTransport(this.config)
          ? await probeImportedAudio(file, this.config.minDurationSec, this.config.maxDurationSec)
          : await this.client.probe({ path: file })
        if (p.duration < this.config.minDurationSec) throw new PipelineError('Tệp âm thanh quá ngắn (dưới 1 giây).')
        if (p.duration > this.config.maxDurationSec) throw new PipelineError('Tệp âm thanh quá dài (tối đa 3 giờ).')
        const existing = utts()
        const lastEnd = existing.reduce((m, u) => Math.max(m, u.end), 0)
        if (existing.length && lastEnd > p.duration + 2)
          throw new PipelineError(
            `Transcript dài hơn âm thanh (${lastEnd.toFixed(1)}s so với ${p.duration.toFixed(1)}s). Kiểm tra lại tệp đã chọn.`,
          )
        repo.updateCall(this.db, id, { duration: p.duration, peaks: p.peaks, channels: p.channels })
        return { detail: `${p.duration.toFixed(1)} giây · ${p.channels === 1 ? 'mono' : p.channels + ' kênh'} · ${p.sampleRate} Hz` }
      }

      case 'transcribe': {
        const r = await this.client.transcribe({ path: this.audioPath(row), agentChannel: row.agent_channel })
        if (!r.segments.length) throw new PipelineError('Không phát hiện lời nói trong bản ghi âm.')
        repo.replaceUtterances(
          this.db,
          id,
          r.segments.map((s) => ({
            speaker: s.speaker ?? 'unknown',
            text: s.text,
            start: s.start,
            end: s.end,
            asrConf: s.asrConf ?? null,
          })),
        )
        const speakerSource: SpeakerSource = r.speakerSource === 'channel' ? 'channel' : r.speakerSource === 'mock' ? 'mock' : 'unassigned'
        repo.updateCall(this.db, id, { provenance: /^DEMO-\d{4}$/.test(id) ? 'mock' : r.provenance, speakerSource })
        return { detail: `${r.segments.length} câu${r.provenance === 'mock' ? ' · mô phỏng' : ''}` }
      }

      case 'diarize': {
        const current = utts()
        if (!current.some((u) => u.speaker === 'unknown')) {
          if (!row.speaker_source) repo.updateCall(this.db, id, { speakerSource: 'provided' satisfies SpeakerSource })
          return { skipped: true, detail: 'Đã có nhãn người nói' }
        }
        const r = await this.client.diarize({
          path: this.audioPath(row),
          segments: current.map((u) => ({ start: u.start, end: u.end, text: u.text })),
        })
        if (r.method === 'none') {
          repo.updateCall(this.db, id, { speakerSource: 'unassigned' satisfies SpeakerSource })
          return { skipped: true, detail: r.detail ?? 'Ghi âm mono, chưa có mô hình tách người nói — cần gán người nói thủ công khi xem xét.' }
        }
        if (r.speakers.length !== current.length || r.speakers.some((s) => !['agent','customer','unknown'].includes(s)))
          throw new PipelineError('Invalid diarization speaker coverage.')
        const map: Record<string, Speaker> = Object.create(null)
        current.forEach((u, i) => { if (u.speaker === 'unknown') map[u.id] = r.speakers[i] })
        repo.setSpeakers(this.db, id, map)
        repo.updateCall(this.db, id, { speakerSource: (r.method === 'mock' ? 'mock' : 'model') satisfies SpeakerSource, ...(r.method === 'mock' ? { provenance: 'mock' } : {}) })
        return { detail: r.method === 'mock' ? 'Mô phỏng' : 'Đã tách người nói bằng mô hình' }
      }

      case 'emotion': {
        const current = utts()
        const r = await this.client.emotion({
          path: this.audioPath(row),
          agentChannel: row.agent_channel, // Fixed stereo channel bug
          utterances: current.map((u) => ({
            id: u.id,
            start: u.start,
            end: u.end,
            text: u.text,
            speaker: u.speaker,
            asrConf: u.asrConf ?? null,
          })),
        })
        if (!['mock', 'real'].includes(r.provenance)) throw new PipelineError('Invalid emotion provenance.')
        const byId = validatePredictions(r.predictions, current.map((u) => u.id))
        repo.setPredictions(this.db, id, Object.fromEntries(byId))
        const prov: Provenance = r.provenance === 'mock' || row.provenance === 'mock' ? 'mock' : 'real'
        repo.updateCall(this.db, id, { provenance: prov })
        return { detail: `${current.length} câu${prov === 'mock' ? ' · mô phỏng' : ''}` }
      }

      case 'finalize': {
        const d = repo.refreshDerived(this.db, id)
        if (row.source === 'results_import' && !row.duration) {
          const end = utts().reduce((m, u) => Math.max(m, u.end), 0)
          repo.updateCall(this.db, id, { duration: end })
        }
        return { detail: `Ưu tiên KH ${d.riskScore == null ? 'N/A' : d.riskScore + '/85'} · ${d.abstainCount} Abstain · ${d.conflictCount} Bất đồng` }
      }
    }
  }
}
