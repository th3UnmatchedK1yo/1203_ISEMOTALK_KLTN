import type { DB } from './db'
import type { Config } from './config'
import { probeImportedAudio } from './local-probe'
import { HttpError } from './review'
const day = 24 * 60 * 60 * 1000

// Jobs reserve the authenticated submitter's budget. The ledger has no foreign
// key to calls, so deleting a recording does not grant the budget back.
export function usage(db: DB, cfg: Config, user: number, now = Date.now()) {
  const { count } = db
    .prepare("SELECT count(*) AS count FROM calls WHERE status IN ('queued','processing')")
    .get() as { count: number }
  const { used } = db
    .prepare('SELECT coalesce(sum(seconds),0) AS used FROM audio_budget WHERE user_id=? AND accepted_ms>?')
    .get(user, now - day) as { used: number }
  return {
    remainingSeconds: cfg.audioMinutes24h ? Math.max(0, cfg.audioMinutes24h * 60 - used) : null,
    limitMinutes: cfg.audioMinutes24h || null,
    maxActiveJobs: cfg.maxActiveJobs || null,
    activeJobs: count,
  }
}
export function checkQueue(db: DB, cfg: Config) {
  if (!cfg.maxActiveJobs) return
  const { count } = db
    .prepare("SELECT count(*) AS count FROM calls WHERE status IN ('queued','processing')")
    .get() as { count: number }
  if (count >= cfg.maxActiveJobs)
    throw new HttpError(429, 'Hàng đợi đã đầy. Vui lòng thử lại sau.', { code: 'queue_full' })
}
export function reserve(db: DB, cfg: Config, user: number, seconds: number | null, now = Date.now()) {
  if (!db.inTransaction) throw new Error('Job admission requires a write transaction')
  checkQueue(db, cfg)
  if (!cfg.audioMinutes24h || seconds === null) return
  if (!Number.isSafeInteger(seconds) || seconds <= 0)
    throw new HttpError(422, 'Không xác định được thời lượng bản ghi.')
  const left = usage(db, cfg, user, now).remainingSeconds!
  if (seconds > left)
    throw new HttpError(429, 'Vượt hạn mức âm thanh trong 24 giờ. Tài khoản còn ' + left + ' giây.', {
      code: 'audio_limit',
      remainingSeconds: left,
    })
  db.prepare('DELETE FROM audio_budget WHERE accepted_ms<=?').run(now - day)
  db.prepare('INSERT INTO audio_budget(user_id,accepted_ms,seconds) VALUES(?,?,?)').run(user, now, seconds)
}
export async function billable(file: string | null, cfg: Config) {
  if (!cfg.audioMinutes24h) return null
  if (!file) throw new HttpError(422, 'Không tìm thấy bản ghi để đo thời lượng.')
  try {
    // Probe locally before sending any data to the AI provider, also on retry.
    const p = await probeImportedAudio(file, cfg.minDurationSec, cfg.maxDurationSec)
    const actual = Math.max(p.duration, p.decodedSeconds)
    if (actual > cfg.maxDurationSec) throw new Error()
    return Math.ceil(actual)
  } catch {
    throw new HttpError(422, 'Không đo được âm thanh trong giới hạn. Kiểm tra tệp và FFmpeg trên máy chủ.', {
      code: 'probe_failed',
    })
  }
}
