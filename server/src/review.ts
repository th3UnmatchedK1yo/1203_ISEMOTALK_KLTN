import { z } from 'zod'
import type { DB } from './db'
import { EMOTIONS, EMO_STATUSES, OP_STATUSES, detectMoments, type Moment, type EmoStatus, type OpStatus, type ReviewStatus } from './domain'
import * as repo from './repo'

export class HttpError extends Error {
  constructor(public status: number, message: string, public extra: Record<string, unknown> = {}) { super(message) }
}

const Emotion = z.enum(EMOTIONS)
export const ReviewBody = z.object({
  baseVersion: z.number().int().positive(),
  actor: z.string().max(120).optional(),
  utterances: z.record(z.string(), z.object({
    decision: z.enum(['confirmed', 'corrected']).nullable().optional(),
    emotion: Emotion.nullable().optional(),
    note: z.string().max(2000).optional(),
    flagged: z.boolean().optional(),
    text: z.string().max(4000).optional(),
    speaker: z.enum(['agent', 'customer', 'unknown']).optional(),
  })).default({}),
  moments: z.record(z.string(), z.object({ relevance: z.boolean().nullable(), note: z.string().max(2000).optional() })).default({}),
  opStatus: z.enum(OP_STATUSES).optional(),
  emoStatus: z.enum(EMO_STATUSES).optional(),
  overallNote: z.string().max(5000).optional(),
  complete: z.boolean().optional(),
})
export type ReviewInput = z.infer<typeof ReviewBody>
export const SwapSpeakersBody = z.object({ baseVersion: z.number().int().positive(), actor: z.string().max(120).optional() })

type MomentReviewRow = { moment_id: string; relevance: number | null; note: string }
const asReview = (r: MomentReviewRow | undefined) => r ? { relevance: r.relevance == null ? null : !!r.relevance, note: r.note } : null
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

function requireVersion(row: NonNullable<ReturnType<typeof repo.getCallRow>>, baseVersion: number): void {
  if (row.version !== baseVersion) throw new HttpError(409, 'Cuộc gọi đã được cập nhật ở nơi khác. Hãy tải lại trước khi lưu.', {
    code: 'version_conflict', currentVersion: row.version,
  })
}

/** A moment ID can survive role edits even when its meaning changes. Never retain that old verdict silently. */
function invalidateChangedMoments(db: DB, callId: string, before: Moment[], after: Moment[], actor?: string): void {
  const old = new Map(before.map((m) => [m.id, m]))
  const next = new Map(after.map((m) => [m.id, m]))
  const rows = db.prepare('SELECT moment_id, relevance, note FROM moment_reviews WHERE call_id=?').all(callId) as MomentReviewRow[]
  const del = db.prepare('DELETE FROM moment_reviews WHERE call_id=? AND moment_id=?')
  for (const r of rows) {
    if (old.has(r.moment_id) && next.has(r.moment_id) && same(old.get(r.moment_id), next.get(r.moment_id))) continue
    del.run(callId, r.moment_id)
    repo.insertAuditLog(db, { callId, actor, action: 'INVALIDATE_MOMENT_REVIEW',
      before: { momentId: r.moment_id, moment: old.get(r.moment_id) ?? null, review: asReview(r) },
      after: { momentId: r.moment_id, moment: next.get(r.moment_id) ?? null, review: null } })
  }
}

export function applyReview(db: DB, callId: string, input: ReviewInput): repo.CallDetail {
  return db.transaction(() => {
    const row = repo.getCallRow(db, callId)
    if (!row) throw new HttpError(404, 'Không tìm thấy cuộc gọi.')
    if (row.status !== 'ready') throw new HttpError(409, 'Cuộc gọi chưa xử lý xong nên chưa thể xem xét.')
    requireVersion(row, input.baseVersion)
    const oldUtterances = repo.getUtterances(db, callId)
    const existing = new Map(oldUtterances.map((u) => [u.id, u]))
    const oldMoments = detectMoments(oldUtterances)
    const upd = db.prepare('UPDATE utterances SET text=?, speaker=?, review_decision=?, review_emotion=?, review_note=?, flagged=? WHERE call_id=? AND id=?')
    let inputChanged = false
    let rolesChanged = false
    let reviewChanged = false
    for (const [uid, patch] of Object.entries(input.utterances)) {
      const u = existing.get(uid)
      if (!u) throw new HttpError(400, `Không có câu nói "${uid}" trong cuộc gọi này.`)
      const text = patch.text !== undefined ? patch.text.trim() : u.text
      // An audio-only segment may legitimately have an empty transcript; note-only and verdict edits must work.
      if (!text && u.text && !row.audio_file) throw new HttpError(400, `Câu "${uid}": nội dung không được để trống khi không có audio.`)
      const speaker = patch.speaker ?? u.speaker
      const textChanged = text !== u.text
      const speakerChanged = speaker !== u.speaker
      inputChanged ||= textChanged || speakerChanged
      rolesChanged ||= speakerChanged
      // Preserve model evidence. A text edit without a fresh explicit verdict invalidates the previous human verdict.
      let decision = textChanged ? null : u.review.decision
      let emotion = textChanged ? null : u.review.emotion
      if (patch.decision !== undefined) {
        decision = patch.decision
        emotion = decision === 'corrected' ? (patch.emotion !== undefined ? patch.emotion : emotion) : null
      } else if (patch.emotion !== undefined) {
        if (decision !== 'corrected') throw new HttpError(400, `Câu "${uid}": cần quyết định sửa cảm xúc.`)
        emotion = patch.emotion
      }
      if (decision === 'corrected' && !emotion) throw new HttpError(400, `Câu "${uid}": cần chọn cảm xúc khi sửa.`)
      if (decision === 'corrected' && (patch.decision !== undefined || patch.emotion !== undefined) && emotion === u.fused?.emotion && u.decision !== 'ABSTAIN' && !textChanged && !u.textEdited)
        throw new HttpError(400, `Câu "${uid}": cảm xúc sửa trùng với dự đoán, hãy dùng "xác nhận".`)
      if (decision === 'confirmed' && !u.fused) throw new HttpError(400, `Câu "${uid}": chưa có dự đoán để xác nhận.`)
      const note = patch.note !== undefined ? patch.note.trim() : u.review.note
      const flagged = patch.flagged ?? u.flagged
      const before = { text: u.text, speaker: u.speaker, decision: u.review.decision, emotion: u.review.emotion, note: u.review.note, flagged: u.flagged }
      const after = { text, speaker, decision, emotion, note, flagged }
      if (!same(before, after)) {
        upd.run(text, speaker, decision, emotion, note, flagged ? 1 : 0, callId, uid)
        reviewChanged = true
        repo.insertAuditLog(db, { callId, utteranceId: uid, actor: input.actor, action: 'REVIEW_UTTERANCE', before, after })
      }
    }

    const updated = repo.getUtterances(db, callId)
    const newMoments = detectMoments(updated)
    invalidateChangedMoments(db, callId, oldMoments, newMoments, input.actor)
    const valid = new Set(newMoments.map((m) => m.id))
    const getMomentReview = db.prepare('SELECT moment_id, relevance, note FROM moment_reviews WHERE call_id=? AND moment_id=?')
    const mup = db.prepare(`INSERT INTO moment_reviews (call_id, moment_id, relevance, note) VALUES (?,?,?,?)
      ON CONFLICT(call_id, moment_id) DO UPDATE SET relevance=excluded.relevance, note=excluded.note`)
    for (const [mid, m] of Object.entries(input.moments)) {
      if (!valid.has(mid)) throw new HttpError(400, `Không có khoảnh khắc "${mid}" trong cuộc gọi này.`)
      const before = asReview(getMomentReview.get(callId, mid) as MomentReviewRow | undefined)
      const after = { relevance: m.relevance, note: m.note !== undefined ? m.note.trim() : before?.note ?? '' }
      if (!same(before, after)) {
        mup.run(callId, mid, after.relevance == null ? null : after.relevance ? 1 : 0, after.note)
        reviewChanged = true
        repo.insertAuditLog(db, { callId, actor: input.actor, action: 'REVIEW_MOMENT', before: { momentId: mid, review: before }, after: { momentId: mid, review: after } })
      }
    }

    const opStatus: OpStatus = input.opStatus ?? (inputChanged ? 'unassessed' : row.op_status ?? 'unassessed')
    const emoStatus: EmoStatus = input.emoStatus ?? (inputChanged ? 'unassessed' : row.emo_status ?? 'unassessed')
    const overallNote = input.overallNote !== undefined ? input.overallNote.trim() : (row.overall_note as string)
    const pending = updated.filter((u) => !u.review.decision && (u.decision === 'ABSTAIN' || (u.textEdited && u.fused)))
    if (input.complete === true && pending.length) throw new HttpError(409, 'Còn câu ABSTAIN hoặc transcript đã sửa cần người đánh giá xác nhận/sửa nhãn.', {
      code: 'unresolved_review', utteranceIds: pending.map((u) => u.id),
    })
    const active = updated.some((u) => u.review.decision || u.flagged || u.review.note || u.textEdited || u.speakerEdited) ||
      (db.prepare("SELECT COUNT(*) AS n FROM moment_reviews WHERE call_id=? AND (relevance IS NOT NULL OR note != '')").get(callId) as { n: number }).n > 0 ||
      opStatus !== 'unassessed' || emoStatus !== 'unassessed' || overallNote !== ''
    let reviewStatus: ReviewStatus = row.review_status
    if (input.complete === true) reviewStatus = 'reviewed'
    else if (input.complete === false || (row.review_status === 'reviewed' && (pending.length || inputChanged || reviewChanged))) reviewStatus = 'in_progress'
    else if (reviewStatus !== 'reviewed') reviewStatus = active ? 'in_progress' : 'unreviewed'
    const reviewedAt = reviewStatus === 'reviewed' ? row.reviewed_at ?? new Date().toISOString() : null
    const callBefore = { reviewStatus: row.review_status, opStatus: row.op_status, emoStatus: row.emo_status, overallNote: row.overall_note, reviewedAt: row.reviewed_at, speakerSource: row.speaker_source, version: row.version }
    const callAfter = { reviewStatus, opStatus, emoStatus, overallNote, reviewedAt, speakerSource: rolesChanged ? 'provided' : row.speaker_source, version: row.version + 1 }
    repo.refreshDerived(db, callId)
    repo.updateCall(db, callId, callAfter)
    repo.insertAuditLog(db, { callId, actor: input.actor, action: input.complete === true ? 'COMPLETE_REVIEW' : 'UPDATE_CALL_REVIEW', before: callBefore, after: callAfter })
    return repo.getCallDetail(db, callId)!
  })()
}

export function swapCallSpeakers(db: DB, callId: string, baseVersion: number, actor?: string): repo.CallDetail {
  return db.transaction(() => {
    const row = repo.getCallRow(db, callId)
    if (!row) throw new HttpError(404, 'Không tìm thấy cuộc gọi.')
    if (row.status !== 'ready') throw new HttpError(409, 'Chỉ có thể đảo vai khi cuộc gọi đã xử lý xong.')
    requireVersion(row, baseVersion)
    const before = repo.getUtterances(db, callId)
    if (!before.some((u) => u.speaker !== 'unknown')) throw new HttpError(409, 'Chưa có vai người nói để đảo.')
    db.prepare("UPDATE utterances SET speaker = CASE speaker WHEN 'agent' THEN 'customer' WHEN 'customer' THEN 'agent' ELSE speaker END WHERE call_id=?").run(callId)
    const after = repo.getUtterances(db, callId)
    invalidateChangedMoments(db, callId, detectMoments(before), detectMoments(after), actor)
    // A global role swap does not rerun SER or change original evidence. Keep stereo channel mapping consistent on future inference.
    const agentChannel = row.channels === 2 || row.speaker_source === 'channel' ? 1 - row.agent_channel : row.agent_channel
    const beforeCall = { speakerSource: row.speaker_source, agentChannel: row.agent_channel, reviewStatus: row.review_status, opStatus: row.op_status, emoStatus: row.emo_status, reviewedAt: row.reviewed_at, version: row.version }
    const afterCall = { speakerSource: 'provided', agentChannel, reviewStatus: 'in_progress', opStatus: 'unassessed', emoStatus: 'unassessed', reviewedAt: null, version: row.version + 1 }
    repo.refreshDerived(db, callId)
    repo.updateCall(db, callId, afterCall)
    repo.insertAuditLog(db, { callId, actor, action: 'SWAP_SPEAKERS', before: { ...beforeCall, speakers: before.map(({ id, speaker }) => ({ id, speaker })) }, after: { ...afterCall, speakers: after.map(({ id, speaker }) => ({ id, speaker })) } })
    return repo.getCallDetail(db, callId)!
  })()
}
