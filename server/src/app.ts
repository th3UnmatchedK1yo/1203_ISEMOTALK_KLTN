import { preview } from '../../shared/tone'
import { proposeRole } from './experiments/roles'
import { installLive } from './live'
import {studyPacket} from './studyPacket'
import {decisionRecord} from '../../shared/workflow'
import {billable, reserve, usage, checkQueue} from './admission'
import cors from 'cors'
import { installAuth, type AuthUser } from './auth'
import { randomUUID } from 'node:crypto'
import express, { type NextFunction, type Request, type Response } from 'express'
import fs from 'node:fs'
import path from 'node:path'
import multer from 'multer'
import { ZodError, z } from 'zod'
import type { Config } from './config'
import type { DB } from './db'
import type { StageEntry } from './domain'
import { ImportError, parseUtteranceFile } from './importers'
import { InferenceError, type InferenceClient } from './inference/client'
import { Pipeline, planStages } from './pipeline'
import { resolveStoredAudio, removeCallAudioDirectory } from './storage'
import * as repo from './repo'
import {
  buildAnalytics,
  exportAnalyticsCsv,
  exportCallEvidenceJson,
  exportFeedbackJsonl,
  exportReviewsCsv,
} from './reports'
import { HttpError, ReviewBody, SwapSpeakersBody, applyReview, swapCallSpeakers } from './review'

const AUDIO_EXT: Record<string, string> = { '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4' }
const DATA_EXT = new Set(['.json', '.csv'])

export interface AppDeps {
  db: DB
  config: Config
  client: InferenceClient
  pipeline: Pipeline
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined)

const MetaFields = z.object({
  title: z.string().max(200).optional(),
  agentName: z.string().max(120).optional(),
  customerName: z.string().max(120).optional(),
  callDate: z.string().optional(),
  agentChannel: z.enum(['0', '1']).optional(),
})

function parseCallDate(v: string | undefined): string {
  if (!v) return new Date().toISOString()
  const d = new Date(v)
  if (Number.isNaN(d.getTime())) throw new HttpError(400, 'Ngày gọi không hợp lệ.')
  return d.toISOString()
}

export function createApp({ db, config, client, pipeline }: AppDeps) {
  const app = express()
  if (config.trustProxy) {
    if (!['127.0.0.1', '::1'].includes(config.host)) throw new Error('Trusted proxy requires loopback binding')
    app.set('trust proxy', 1)
  }
  const tmpDir = path.join(config.uploadsDir, '.tmp')
  fs.mkdirSync(tmpDir, { recursive: true })

  const corsOrigin =
    config.corsOrigin === '*'
      ? true
      : config.corsOrigin
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
  app.disable('x-powered-by')
  if (config.authDisabled) app.use(cors({ origin: corsOrigin }))
  app.use(express.json({ limit: '5mb' }))
  installAuth(app, db, config)
  // Public, read-only. No anonymous inference, caller-supplied path or call data.
  app.get('/demo-tones-v1.json', async (_req,res)=>{
    res.setHeader('Cache-Control','no-store')
    try{
      const file=path.join(config.dataDir,'demo-tones-v1.json')
      const info=await fs.promises.lstat(file)
      if(info.isFile() && info.size<1024){
        const safe=preview(JSON.parse(await fs.promises.readFile(file,'utf8')))
        if(safe){res.json(safe);return}
      }
    }catch{ /* The operator may not have run the synthetic probe yet. */ }
    res.json(null)
  })
  // Server-side authorization, not just a hidden button in the UI.
  const requireAdmin = (_req: Request, res: Response, next: NextFunction) => {
    if (config.authDisabled || (res.locals.authUser as AuthUser | undefined)?.role === 'admin') return next()
    res.status(403).json({ error: 'Chỉ quản trị viên có quyền thực hiện thao tác này.', code: 'forbidden' })
  }

  installLive(app, { db, config, client }, requireAdmin)
  const account=(res:Response)=>(res.locals.authUser as AuthUser|undefined)?.id??0
  const capacity=(_req:Request,_res:Response,next:NextFunction)=>{checkQueue(db,config);next()}
  app.get('/api/usage',(_req,res)=>{res.json(usage(db,config,account(res)))})
  const upload = multer({
    storage: multer.diskStorage({
      destination: tmpDir,
      filename: (_req, file, cb) =>
        cb(null, `${randomUUID()}${path.extname(file.originalname).toLowerCase()}`),
    }),
    limits: { fileSize: config.maxUploadBytes, files: 2, fields: 10, parts: 12, fieldSize: 16 * 1024 },
    fileFilter: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase()
      const ok = file.fieldname === 'audio' ? ext in AUDIO_EXT : DATA_EXT.has(ext)
      if (ok) return cb(null, true)
      cb(new HttpError(400, file.fieldname === 'audio' ? 'Chỉ hỗ trợ âm thanh WAV, MP3 hoặc M4A.' : 'Chỉ hỗ trợ tệp .json hoặc .csv.'))
    },
  })
  const uploadFields = upload.fields([{ name: 'audio', maxCount: 1 }, { name: 'transcript', maxCount: 1 }])
  const importFields = upload.fields([{ name: 'audio', maxCount: 1 }, { name: 'results', maxCount: 1 }])
  const filesOf = (req: Request) => (req.files ?? {}) as Record<string, Express.Multer.File[]>
  const cleanupTmp = (req: Request) => {
    for (const f of Object.values(filesOf(req)).flat()) {
      try { fs.rmSync(f.path, { force: true }) } catch (e) { console.error('[upload cleanup]', e) }
    }
  }
  const readData = (file: Express.Multer.File) => {
    if (file.size > 16 * 1024 * 1024) throw new HttpError(413, 'Tệp transcript/kết quả tối đa 16 MB.')
    return fs.readFileSync(file.path)
  }

  function storeAudio(callId: string, file: Express.Multer.File) {
    const ext = path.extname(file.originalname).toLowerCase()
    const rel = path.join(callId, `audio${ext}`)
    const callDir = path.join(config.uploadsDir, callId)
    // Do not overwrite an orphan directory from an earlier crash or a different call.
    try { fs.mkdirSync(callDir) } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new HttpError(409, 'Thư mục audio đã tồn tại. Cần kiểm tra dữ liệu lưu trữ trước khi thử lại.')
      throw e
    }
    try { fs.renameSync(file.path, path.join(config.uploadsDir, rel)) } catch (e) {
      removeCallAudioDirectory(config.uploadsDir, callId, rel)
      throw e
    }
    return { rel, mime: AUDIO_EXT[ext], name: file.originalname }
  }

  // ---- System & Inference Readiness/Warmup -------------------------------
  app.get('/api/system/status', async (_req, res) => {
    try {
      res.json({ api: 'ok', inference: { reachable: true, ...(await client.health()) } })
    } catch (e) {
      res.json({ api: 'ok', inference: { reachable: false, error: (e as Error).message } })
    }
  })

  app.get('/api/inference/warmup', async (_req, res) => {
    try {
      const info = client.warmup ? await client.warmup() : await client.health()
      res.json({ reachable: true, ...info })
    } catch (e) {
      res.status(503).json({ reachable: false, error: (e as Error).message })
    }
  })

  // ---- Calls: list / detail / audit logs ---------------------------------
  app.get('/api/calls', (req, res) => {
    const q = req.query
    res.json(
      repo.listCalls(db, {
        search: str(q.search),
        priority: str(q.priority),
        review: str(q.review),
        status: str(q.status),
        provenance: str(q.provenance),
        source: str(q.source),
        opStatus: str(q.opStatus),
        emoStatus: str(q.emoStatus),
        attention: q.attention === '1',
        labels: q.labels === '1',
        followUp: q.followUp === '1',
        abstain: q.abstain === '1',
        conflict: q.conflict === '1',
        sort: str(q.sort),
        dir: q.dir === 'asc' ? 'asc' : 'desc',
        page: Number(q.page) || 1,
        pageSize: Number(q.pageSize) || 15,
      }),
    )
  })

  // Serve only the assigned representation. Never expose the previous QA answer in a trial.
  app.get('/api/study/:id',(req,res)=>{
    const arm=z.enum(['A','B','C','D']).parse(req.query.arm)
    // Stale v1 clients interpret C as the combined condition.
    const current=req.query.v==='3'
    if(!current && req.query.v!=='2') throw new HttpError(409,'Đã đổi thiết kế thử nghiệm. Tải lại trang để dùng A/B/C/D.')
    const c=repo.getCallDetail(db,req.params.id)
    if(!c)throw new HttpError(404,'Không tìm thấy cuộc gọi.')
    if(c.status!=='ready'||!c.audioUrl||!c.duration)throw new HttpError(409,'Cần cuộc gọi sẵn sàng, có tệp ghi âm và thời lượng.')
    const packet=studyPacket(c,arm,current)
    if(!packet) throw new HttpError(409,'Cần dữ liệu gốc để so sánh cùng điều kiện.')
    res.setHeader('Cache-Control','private, no-store')
    res.json(packet)
  })

  app.get('/api/calls/:id', (req, res) => {
    const call = repo.getCallDetail(db, req.params.id)
    if (!call) throw new HttpError(404, 'Không tìm thấy cuộc gọi.')
    // Keep hints out of storage, scoring, exports and the blinded study.
    res.json({...call, utterances: call.utterances.map(t => {
      if (t.speaker !== 'unknown') return t
      const hint = proposeRole(t.text)
      return hint === 'unknown' ? t : {...t, roleHint:hint}
    })})
  })

  app.get('/api/calls/:id/audit-logs', (req, res) => {
    if (!repo.getCallRow(db, req.params.id)) throw new HttpError(404, 'Không tìm thấy cuộc gọi.')
    res.json({ items: repo.listAuditLogs(db, req.params.id, Number(req.query.limit) || 50) })
  })

  app.get('/api/audit-logs', requireAdmin, (req, res) => {
    res.json({ items: repo.listAuditLogs(db, undefined, Number(req.query.limit) || 50) })
  })

  // ---- Calls: upload & import (atomic DB transaction + disk cleanup) -----
  app.post('/api/calls/upload', capacity, uploadFields, async (req, res) => {
    let stored: { id: string; rel: string } | null = null
    let committed = false
    try {
      const f = filesOf(req)
      const audio = f.audio?.[0]
      if (!audio) throw new HttpError(400, 'Cần chọn tệp ghi âm (WAV, MP3 hoặc M4A).')
      const meta = MetaFields.parse(req.body)
      const callDate = parseCallDate(meta.callDate)
      const transcript = f.transcript?.[0]
      const parsed = transcript ? parseUtteranceFile(readData(transcript), transcript.originalname, false) : null

      const seconds=await billable(audio.path,config)
      const id = repo.nextCallId(db)
      const source = parsed ? 'transcript_import' : 'upload'
      const audioInfo = storeAudio(id, audio)
      stored = { id, rel: audioInfo.rel }

      db.transaction(() => {
        reserve(db,config,account(res),seconds)
        repo.insertCall(db, {
          id,
          title: str(meta.title) ?? path.basename(audio.originalname, path.extname(audio.originalname)),
          agentName: str(meta.agentName) ?? '',
          customerName: str(meta.customerName) ?? '',
          callDate,
          source,
          agentChannel: Number(meta.agentChannel ?? 0),
          audioFile: audioInfo.rel,
          audioName: audioInfo.name,
          audioMime: audioInfo.mime,
          stageLog: planStages(source, true),
          speakerSource: parsed ? (parsed.utterances.every((u) => u.speaker !== 'unknown') ? 'provided' : null) : null,
        })
        if (parsed) {
          // Drop any model claims on transcript-only import; preserve timing, speaker, text and optional ASR confidence.
          repo.replaceUtterances(
            db,
            id,
            parsed.utterances.map((u) => ({
              speaker: u.speaker,
              text: u.text,
              start: u.start,
              end: u.end,
              asrConf: u.asrConf ?? null,
            })),
          )
        }
      }).immediate()

      committed = true
      pipeline.enqueue(id)
      res.status(202).json({ id })
    } catch (e) {
      if (!committed && stored) removeCallAudioDirectory(config.uploadsDir, stored.id, stored.rel)
      throw e
    } finally { cleanupTmp(req) }
  })

  app.post('/api/calls/import', capacity, importFields, (req, res) => {
    let stored: { id: string; rel: string } | null = null
    let committed = false
    try {
      const f = filesOf(req)
      const results = f.results?.[0]
      if (!results) throw new HttpError(400, 'Cần chọn tệp kết quả (.json hoặc .csv).')
      const meta = MetaFields.parse(req.body)
      const parsed = parseUtteranceFile(readData(results), results.originalname, true)
      const callDate = parseCallDate(str(meta.callDate) ?? parsed.meta.callDate)
      const audio = f.audio?.[0]

      const id = repo.nextCallId(db)
      const audioInfo = audio ? storeAudio(id, audio) : null
      if (audioInfo) stored = { id, rel: audioInfo.rel }

      db.transaction(() => {
        reserve(db,config,account(res),null)
        // Imported copies ALWAYS receive provenance = 'imported' regardless of source metadata claims.
        repo.insertCall(db, {
          id,
          title: str(meta.title) ?? parsed.meta.title ?? path.basename(results.originalname, path.extname(results.originalname)),
          agentName: str(meta.agentName) ?? parsed.meta.agentName ?? '',
          customerName: str(meta.customerName) ?? parsed.meta.customerName ?? '',
          callDate,
          source: 'results_import',
          agentChannel: Number(meta.agentChannel ?? 0),
          audioFile: audioInfo?.rel ?? null,
          audioName: audioInfo?.name ?? null,
          audioMime: audioInfo?.mime ?? null,
          provenance: 'imported',
          speakerSource: parsed.utterances.every((u) => u.speaker !== 'unknown') ? 'provided' : null,
          stageLog: planStages('results_import', !!stored),
        })
        repo.replaceUtterances(db, id, parsed.utterances)
        repo.updateCall(db, id, { duration: parsed.utterances.reduce((m, u) => Math.max(m, u.end), 0) })
      }).immediate()

      committed = true
      pipeline.enqueue(id)
      res.status(202).json({ id })
    } catch (e) {
      if (!committed && stored) removeCallAudioDirectory(config.uploadsDir, stored.id, stored.rel)
      throw e
    } finally { cleanupTmp(req) }
  })

  // ---- Calls: audio, review, swap-speakers, retry, delete ----------------
  app.get('/api/calls/:id/audio', (req, res) => {
    const r = repo.getCallRow(db, req.params.id)
    if (!r?.audio_file) throw new HttpError(404, 'Cuộc gọi này không có tệp âm thanh.')
    const abs = resolveStoredAudio(config.uploadsDir, r.audio_file)
    if (!abs) throw new HttpError(404, 'Không tìm thấy tệp âm thanh.')
    res.setHeader('Content-Type', r.audio_mime ?? 'application/octet-stream')
    res.sendFile(abs, { acceptRanges: true })
  })

  app.put('/api/calls/:id/review', (req, res) => {
    const body=ReviewBody.parse({...req.body, ...(res.locals.authUser ? {actor:(res.locals.authUser as AuthUser).username}: {})})
    // Interactive sessions can only finish via an evidence sheet.
    if(res.locals.authUser && body.complete && !body.sheet && !repo.getCallRow(db,req.params.id)?.case_sheet)
      throw new HttpError(409,'Hãy hoàn tất phiếu QA kèm dẫn chứng.',{code:'incomplete_sheet'})
    res.json(applyReview(db, req.params.id, body))
  })

  app.post('/api/calls/:id/swap-speakers', (req, res) => {
    const body = SwapSpeakersBody.parse({...req.body, ...(res.locals.authUser ? {actor:(res.locals.authUser as AuthUser).username}: {})})
    res.json(swapCallSpeakers(db, req.params.id, body.baseVersion, body.actor))
  })

  app.post('/api/calls/:id/retry', capacity, async (req, res) => {
    const r = repo.getCallRow(db, String(req.params.id))
    if (!r) throw new HttpError(404, 'Không tìm thấy cuộc gọi.')
    if (r.status !== 'failed') throw new HttpError(409, 'Chỉ có thể thử lại cuộc gọi bị lỗi.')
    const seconds=r.source==='results_import'?null:await billable(r.audio_file?resolveStoredAudio(config.uploadsDir,r.audio_file):null,config)
    db.transaction(()=>{
      const current=repo.getCallRow(db,r.id)
      if(!current||current.status!=='failed'||current.attempts!==r.attempts||current.audio_file!==r.audio_file||current.created_at!==r.created_at)throw new HttpError(409,'Cuộc gọi đã thay đổi. Hãy tải lại.')
      reserve(db,config,account(res),seconds)
    const log = (JSON.parse(r.stage_log) as StageEntry[]).map((e) => (e.state === 'failed' ? { stage: e.stage, state: 'pending' as const } : e))
    repo.updateCall(db, r.id, { status: 'queued', error: null, stageLog: log, attempts: r.attempts + 1 })
    }).immediate()
    pipeline.enqueue(r.id)
    res.status(202).json({ id: r.id })
  })

  app.delete('/api/calls/:id', requireAdmin, (req, res) => {
    const id = req.params.id
    if (typeof id !== 'string' || !id) throw new HttpError(400, 'Invalid call ID.')
    const row = repo.getCallRow(db, id)
    if (!row) throw new HttpError(404, 'Không tìm thấy cuộc gọi.')
    if (row.status === 'queued' || row.status === 'processing') throw new HttpError(409, 'Không thể xóa cuộc gọi đang xử lý.')
    const removed = repo.deleteCall(db, id)
    if (!removed) throw new HttpError(404, 'Không tìm thấy cuộc gọi.')
    if (removed.audioFile) removeCallAudioDirectory(config.uploadsDir, id, removed.audioFile)
    res.status(204).end()
  })

  // ---- Reports & Exports -------------------------------------------------
  const filterOf = (req: Request) => ({ provenance: str(req.query.provenance), from: str(req.query.from), to: str(req.query.to) })
  const sendCsv = (res: Response, name: string, body: string) => {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`)
    res.send(body)
  }

  app.get('/api/analytics', (req, res) => {
    const result = buildAnalytics(db, filterOf(req))
    if (!config.authDisabled && (res.locals.authUser as AuthUser | undefined)?.role !== 'admin') result.recentAuditLogs = []
    res.json(result)
  })
  app.get('/api/export/analytics.csv', (req, res) => sendCsv(res, 'isemotalk-analytics.csv', exportAnalyticsCsv(db, filterOf(req))))
  app.get('/api/export/reviews.csv', (req, res) => {
    const ids = str(req.query.ids)?.split(',').filter(Boolean)
    sendCsv(res, 'isemotalk-reviews.csv', exportReviewsCsv(db, ids, str(req.query.provenance)))
  })
  app.get('/api/export/feedback.jsonl', (req, res) => {
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8')
    res.setHeader('Content-Disposition', 'attachment; filename="isemotalk-feedback.jsonl"')
    res.send(exportFeedbackJsonl(db, str(req.query.provenance)))
  })
  app.get('/api/calls/:id/export.feedback.jsonl', (req, res) => {
    if (!repo.getCallRow(db, req.params.id)) throw new HttpError(404, 'Không tìm thấy cuộc gọi.')
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8')
    res.setHeader('Content-Disposition', `attachment; filename="${req.params.id}.feedback.jsonl"`)
    res.send(exportFeedbackJsonl(db, undefined, req.params.id))
  })
  app.get('/api/calls/:id/export.csv', (req, res) => {
    if (!repo.getCallRow(db, req.params.id)) throw new HttpError(404, 'Không tìm thấy cuộc gọi.')
    sendCsv(res, `${req.params.id}.csv`, exportReviewsCsv(db, [req.params.id]))
  })
  app.get('/api/calls/:id/export.qa.json',(req,res)=>{
    const c=repo.getCallDetail(db,req.params.id)
    if(!c)throw new HttpError(404,'Không tìm thấy cuộc gọi.')
    if(req.query.version!==String(c.version))throw new HttpError(409,'Phiên bản đã thay đổi. Hãy tải lại trước khi xuất.')
    const record=decisionRecord(c)
    if(!record)throw new HttpError(409,'Chỉ xuất phiếu QA đã chốt.')
    res.setHeader('Content-Disposition','attachment; filename="QA-'+encodeURIComponent(c.id)+'-v'+c.version+'.json"')
    res.setHeader('Cache-Control','private, no-store')
    res.json(record)
  })
  app.get('/api/calls/:id/export.json', (req, res) => {
    const c = repo.getCallDetail(db, req.params.id)
    if (!c) throw new HttpError(404, 'Không tìm thấy cuộc gọi.')
    res.setHeader('Content-Disposition', `attachment; filename="${c.id}.json"`)
    res.json(exportCallEvidenceJson(c))
  })

  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Đường dẫn API không tồn tại.')))

  const localDemo = process.env.NODE_ENV === 'development' && process.env.ISEMO_DEMO_STATIC === '1'
  if (process.env.NODE_ENV === 'production' || localDemo) {
    const dist = path.resolve('dist')
    if (!fs.existsSync(path.join(dist, 'index.html'))) throw new Error('Static hosting requires npm run build before start')
    app.use(express.static(dist, {
      index: false, fallthrough: true,
      setHeaders(res, file) {
        if (file.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache')
        if (path.dirname(file) === path.join(dist,'assets') && /-[\w-]{8,}\.(js|css|woff2)$/.test(file))
          res.setHeader('Cache-Control','public, max-age=31536000, immutable')
      },
    }))
    app.use((req, res, next) => {
      if (req.method !== 'GET' || path.extname(req.path) || !req.accepts('html')) return next()
      res.setHeader('Cache-Control', 'no-cache')
      // Keep hidden release parents (e.g. ~/.local) outside Express's dotfile check.
      res.sendFile('index.html', { root: dist })
    })
  }

  // ---- Error handler (forwards HttpError.extra: version_conflict, unresolved_review, utteranceIds) ----
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return void res.status(err.status).json({ error: err.message, ...err.extra })
    if (err instanceof ImportError) return void res.status(400).json({ error: err.message, details: err.details })
    if (err instanceof InferenceError) return void res.status(502).json({ error: err.message, code: err.code })
    if (err instanceof ZodError)
      return void res.status(400).json({
        error: 'Dữ liệu gửi lên không hợp lệ.',
        details: err.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`),
      })
    if (err instanceof multer.MulterError) {
      const msg =
        err.code === 'LIMIT_FILE_SIZE'
          ? `Tệp quá lớn (tối đa ${Math.round(config.maxUploadBytes / 1024 / 1024)} MB).`
          : `Lỗi tải tệp: ${err.message}`
      return void res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: msg })
    }
    // Express body-parser errors are client errors, not internal server failures.
    const bodyError = err as { type?: string } | null
    if (bodyError?.type === 'entity.parse.failed') return void res.status(400).json({ error: 'JSON không hợp lệ.' })
    if (bodyError?.type === 'entity.too.large') return void res.status(413).json({ error: 'Dữ liệu gửi lên quá lớn.' })
    console.error(err)
    res.status(500).json({ error: 'Lỗi máy chủ nội bộ.' })
  })

  return app
}
