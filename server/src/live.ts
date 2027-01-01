import { decisionPolicy } from '../../shared/decisionPolicy'
import express, { type Express, type RequestHandler, type Request, type Response } from 'express'
import { randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { reserve, usage } from './admission'
import type { AuthUser } from './auth'
import type { AppDeps } from './app'
import { HttpError } from './review'
import { pcmWav } from './pcm'
import { validateAnalyzeResult } from './inference/client'

const token = () => randomBytes(24).toString('hex')
const code = z.string().regex(/^[a-f0-9]{16}$/)
const sdp = z
  .string()
  .min(20)
  .max(24000)
  .startsWith('v=0')
  .refine((s) => s.includes('m=audio') && !/m=(video|application)/.test(s))
type Room = {
  id: string
  host: number
  hostKey: string
  guest?: number
  guestKey?: string
  offer?: string
  answer?: string
  until: number
  last: number
  requests: number
  next: number
  seconds: number
}
export function installLive(
  app: Express,
  { db, config, client }: Omit<AppDeps, 'pipeline'>,
  admin: RequestHandler,
) {
  // A single local Studio process, one active station, no durable signalling data.
  let room: Room | undefined,
    processing = false
  const now = () => Date.now()
  const user = (r: Response) => (r.locals.authUser as AuthUser | undefined)?.id ?? 0
  const expire = () => {
    if (room && (now() > room.until || now() - room.last > 45000)) room = undefined
  }
  const clearLater = (key: string) => {
    setTimeout(() => {
      if (room?.hostKey === key) room = undefined
    }, 600000).unref()
  }
  function access(req: Request, res: Response, hostOnly = false) {
    expire()
    if (room) {
      const key = req.header('X-Live-Key')
      if (
        key &&
        ((key === room.hostKey && user(res) === room.host) ||
          (!hostOnly && key === room.guestKey && user(res) === room.guest))
      )
        return room
    }
    throw new HttpError(403, 'Phòng đã kết thúc hoặc mã không đúng.')
  }
  const attempts = new Map<number, { start: number; n: number }>()
  app.use('/api/live', (req, res, next) => {
    if (req.method !== 'POST') return next()
    const uid = user(res)
    let row = attempts.get(uid)
    if (!row || now() - row.start > 60000) {
      row = { start: now(), n: 0 }
      attempts.set(uid, row)
    }
    if (++row.n > 100) throw new HttpError(429, 'Có quá nhiều yêu cầu. Hãy chờ một phút.')
    next()
  })
  app.post('/api/live/start', admin, (req, res) => {
    const { offer } = z.object({ offer: sdp.optional() }).strict().parse(req.body)
    expire()
    if (room || processing)
      throw new HttpError(409, 'Đang có phiên khác. Phiên mất kết nối sẽ hết hạn sau 45 giây.')
    room = {
      id: randomBytes(8).toString('hex'),
      host: user(res),
      hostKey: token(),
      offer,
      last: now(),
      until: now() + 600000,
      seconds: 0,
      requests: 0,
      next: 0,
    }
    clearLater(room.hostKey)
    res.json({ id: room.id, key: room.hostKey })
  })
  app.post('/api/live/join', (req, res) => {
    const { id } = z.object({ id: code }).strict().parse(req.body)
    expire()
    if (!room || room.id !== id || !room.offer || room.guestKey)
      throw new HttpError(404, 'Mã không dùng được hoặc đã có người tham gia.')
    room.guest = user(res)
    room.guestKey = token()
    res.json({ offer: room.offer, key: room.guestKey })
  })
  app.post('/api/live/answer', (req, res) => {
    const r = access(req, res)
    if (!r.offer || req.header('X-Live-Key') !== r.guestKey || r.answer)
      throw new HttpError(409, 'Không thể kết nối.')
    r.answer = z.object({ answer: sdp }).strict().parse(req.body).answer
    res.json({ ok: true })
  })
  app.post('/api/live/state', (req, res) => {
    const r = access(req, res)
    const owner = req.header('X-Live-Key') === r.hostKey
    if (owner) r.last = now()
    res.json({ answer: owner ? r.answer : undefined, secondsLeft: Math.ceil((r.until - now()) / 1000) })
  })
  app.post('/api/live/end', (req, res) => {
    access(req, res)
    room = undefined
    res.json({ ok: true })
  })

  const admit: RequestHandler = (req, res, next) => {
    const r = access(req, res, true)
    if (r.offer && !r.answer) throw new HttpError(409, 'Chưa có đối tác.')
    if (processing || now() < r.next || r.requests >= 240 || usage(db, config, r.host).activeJobs > 0)
      throw new HttpError(429, 'Đang bận hoặc đã hết lượt phân tích.')
    next()
  }
  app.post(
    '/api/live/clip',
    admin,
    admit,
    express.raw({ type: 'application/octet-stream', limit: 192000, inflate: false }),
    async (req, res) => {
      const r = access(req, res, true)
      const b: unknown = req.body
      if (!Buffer.isBuffer(b) || b.length < 16000 || b.length > 192000 || b.length % 2)
        throw new HttpError(400, 'Đoạn âm thanh không hợp lệ.')
      if (!client.analyze) throw new HttpError(503, 'Worker chưa sẵn sàng.')
      const seconds = Math.ceil(b.length / 32000)
      if (
        processing ||
        now() < r.next ||
        r.requests >= 240 ||
        r.seconds + seconds > 900 ||
        usage(db, config, r.host).activeJobs > 0
      )
        throw new HttpError(429, 'Đã đầy hàng đợi trực tiếp.')
      db.transaction(() => reserve(db, config, r.host, seconds))()
      r.seconds += seconds
      r.requests++
      r.next = now() + 900
      processing = true
      const id = randomUUID()
      let payload
      const file = path.join(config.uploadsDir, '.tmp', id + '.wav')
      try {
        await fs.writeFile(file, pcmWav(b), { flag: 'wx', mode: 0o600 })
        if (req.destroyed && res.destroyed) return
        const result = await client.analyze({
          jobId: id.replaceAll('-', ''),
          filePath: file,
          fileName: 'live.wav',
          mimeType: 'audio/wav',
          agentChannel: 0,
        })
        const predictions = validateAnalyzeResult(result)
        if (room !== r) throw new HttpError(410, 'Đã dừng phiên.')
        payload = {
          mode: result.provenance,
          turns: result.utterances.map((u) => {
            const p = predictions.get(u.id)!
            const policy=decisionPolicy(p)
            const accepted = p.decision === 'AUTO_ACCEPT'
            return {
              text: u.text,
              start: u.start,
              end: u.end,
              emotion: accepted ? p.fused.emotion : null,
              confidence: accepted ? p.fused.confidence : null,
              decision: accepted ? 'AUTO_ACCEPT' : 'ABSTAIN',
              conflict: policy.conflict,
              conformalSet:p.conformalSet??null,
              jsdCrossModal:p.jsdCrossModal??null,
              action:policy.action,
              reason:policy.reason,
            }
          }),
        }
      } finally {
        try {
          await fs.rm(file, { force: true })
        } finally {
          processing = false
        }
      }
      res.json(payload)
    },
  )
}
