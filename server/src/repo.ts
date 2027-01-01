import { type Sheet } from '../../shared/workflow'
import type { FollowUp } from '../../shared/qaCompletion'
import type { DB } from './db'
import {
  type Agreement,
  type AuditLogEntry,
  type CallDerived,
  type CallSource,
  type Decision,
  type EmoStatus,
  type Emotion,
  type EmotionProbs,
  type Moment,
  type OpStatus,
  type Prediction,
  type Priority,
  type ProcessingStatus,
  type Provenance,
  type ReviewStatus,
  type Speaker,
  type SpeakerSource,
  type StageEntry,
  type Utterance,
  computeAgreement,
  derive,
  detectMoments,
  negativeDurations,
} from './domain'
import type { EmotionPredictionItem } from './inference/client'

export interface CallListItem {
  id: string
  title: string
  agentName: string
  customerName: string
  callDate: string
  duration: number
  source: CallSource
  provenance: Provenance | null
  status: ProcessingStatus
  stage: string | null
  progress: number
  error: string | null
  priority: Priority
  riskScore: number | null
  customerCoverage: number | null
  dominantEmotion: Emotion | null
  negativeRatio: number | null
  momentCount: number
  disagreementCount: number
  abstainCount: number
  conflictCount: number
  unreviewedAbstainCount: number
  pendingLabelCount: number
  hasCustomer: boolean
  hasSheet: boolean
  followUp: FollowUp | null
  reviewStatus: ReviewStatus
  opStatus: OpStatus
  emoStatus: EmoStatus
  hasAudio: boolean
  utteranceCount: number
  reviewedCount: number
  updatedAt: string
}

export interface MomentDto extends Moment {
  relevance: boolean | null
  note: string
}

export interface CallDetail extends CallListItem {
  sheet: Sheet | null
  negativeDurations: ReturnType<typeof negativeDurations>
  agentChannel: number
  channels: number | null
  speakerSource: SpeakerSource | null
  audioUrl: string | null
  audioName: string | null
  peaks: number[] | null
  stageLog: StageEntry[]
  attempts: number
  overallNote: string
  reviewedAt: string | null
  version: number
  avgConfidence: number | null
  escalationCount: number
  recoveryCount: number
  utterances: Utterance[]
  moments: MomentDto[]
  auditLogs: AuditLogEntry[]
}

export interface NewUtterance {
  speaker: Speaker
  text: string
  originalText?: string | null
  originalSpeaker?: Speaker | null
  start: number
  end: number
  acoustic?: Prediction | null
  lexical?: Prediction | null
  fused?: Prediction | null
  gateBeta?: number | null
  jsdCrossModal?: number | null
  jsdBasis?: string | null
  asrConf?: number | null
  reliabilityScore?: number | null
  conformalSet?: Emotion[] | null
  decision?: Decision | null
  abstainReason?: string | null
  conflictAlert?: boolean | null
  metadataStatus?: Utterance['metadataStatus']
}

type Row = Record<string, any>

function parseJson<T>(raw: string | null | undefined): T | null {
  if (raw == null || raw === '') return null
  return JSON.parse(raw) as T
}

function boolOrNull(v: number | boolean | null | undefined): boolean | null {
  if (v == null) return null
  return typeof v === 'boolean' ? v : v !== 0
}

function toSqlBool(v: boolean | null | undefined): number | null {
  if (v == null) return null
  return v ? 1 : 0
}

const pred = (e: string | null, c: number | null, probsRaw?: string | null): Prediction | null => {
  if (!e || c == null) return null
  const probs = parseJson<EmotionProbs>(probsRaw)
  return probs ? { emotion: e as Emotion, confidence: c, probs } : { emotion: e as Emotion, confidence: c }
}

export function mapUtterance(r: Row): Utterance {
  return {
    id: r.id,
    idx: r.idx,
    speaker: r.speaker as Speaker,
    text: r.text,
    originalText: r.orig_text ?? null,
    originalSpeaker: r.orig_speaker ?? null,
    start: r.start,
    end: r.end,
    acoustic: pred(r.ac_emotion, r.ac_conf, r.ac_probs),
    lexical: pred(r.lx_emotion, r.lx_conf, r.lx_probs),
    fused: pred(r.fu_emotion, r.fu_conf, r.fu_probs),
    agreement: (r.agreement as Agreement | null) ?? null,
    gateBeta: r.gate_beta ?? null,
    jsdCrossModal: r.jsd_cross_modal ?? null,
    jsdBasis: r.jsd_basis ?? null,
    asrConf: r.asr_conf ?? null,
    reliabilityScore: r.reliability_score ?? null,
    conformalSet: parseJson<Emotion[]>(r.conformal_set),
    decision: (r.decision as Decision | null) ?? null,
    abstainReason: r.abstain_reason ?? null,
    conflictAlert: boolOrNull(r.conflict_alert),
    metadataStatus: r.metadata_status ?? null,
    review: {
      decision: (r.review_decision as 'confirmed' | 'corrected' | null) ?? null,
      emotion: (r.review_emotion as Emotion | null) ?? null,
      note: r.review_note ?? '',
    },
    flagged: !!r.flagged,
    textEdited: r.orig_text != null && r.orig_text !== r.text,
    speakerEdited: r.orig_speaker != null && r.orig_speaker !== r.speaker,
  }
}

export function mapAuditLog(r: Row): AuditLogEntry {
  return {
    id: r.id,
    callId: r.call_id,
    utteranceId: r.utterance_id ?? null,
    actor: r.actor,
    action: r.action,
    before: parseJson(r.before_json),
    after: parseJson(r.after_json),
    createdAt: r.created_at,
  }
}

function mapListItem(r: Row): CallListItem {
  return {
    id: r.id,
    title: r.title,
    agentName: r.agent_name,
    customerName: r.customer_name,
    callDate: r.call_date,
    duration: r.duration,
    source: r.source,
    provenance: r.provenance ?? null,
    status: r.status,
    stage: r.stage ?? null,
    progress: r.progress,
    error: r.error ?? null,
    priority: r.priority,
    riskScore: r.risk_score ?? null,
    customerCoverage: r.customer_speech_seconds > 0 && r.customer_model_seconds != null
      ? Math.min(1, r.customer_model_seconds / r.customer_speech_seconds) : null,
    dominantEmotion: r.dominant_emotion ?? null,
    negativeRatio: r.customer_model_seconds > 0 ? r.negative_ratio : null,
    momentCount: r.moment_count,
    disagreementCount: r.disagreement_count,
    abstainCount: r.abstain_count ?? 0,
    conflictCount: r.conflict_count ?? 0,
    unreviewedAbstainCount: r.unreviewed_abstain_count ?? 0,
    pendingLabelCount: r.pending_label_count ?? 0,
    hasSheet: !!r.case_sheet, hasCustomer: !!r.has_customer,
    followUp: parseJson<FollowUp>(r.follow_up),
    reviewStatus: r.effective_review_status,
    opStatus: (r.op_status as OpStatus) ?? 'unassessed',
    emoStatus: (r.emo_status as EmoStatus) ?? 'unassessed',
    hasAudio: !!r.audio_file,
    utteranceCount: r.utt_count ?? 0,
    reviewedCount: r.reviewed_count ?? 0,
    updatedAt: r.updated_at,
  }
}

// Legacy completions lacking a call-level assessment remain recoverable, without
// overwriting the stored decision, timestamp, model evidence or audit history.
export const EFFECTIVE_REVIEW_SQL = `CASE WHEN c.review_status='reviewed'
  AND (c.op_status='unassessed' OR c.emo_status='unassessed') THEN 'in_progress' ELSE c.review_status END`
export const ATTENTION_SQL = `c.status = 'ready' AND (${EFFECTIVE_REVIEW_SQL}) <> 'reviewed'
  AND (c.priority = 'high' OR c.op_status = 'violation' OR c.emo_status = 'escalated_risk')`

// Count affected turns once, even when a conflict coincides with abstention or an edit.
const PENDING_LABEL_SQL = `u.call_id=c.id AND u.review_decision IS NULL AND (
  (u.decision='ABSTAIN' AND NOT p2_quiet(u.conformal_set,u.conflict_alert,u.jsd_cross_modal)) OR (u.fu_emotion IS NOT NULL AND u.orig_text IS NOT NULL AND u.orig_text!=u.text)
  OR (u.ac_emotion IS NOT NULL AND u.lx_emotion IS NOT NULL AND
    COALESCE(u.conflict_alert, u.jsd_cross_modal>0.25,
      u.agreement='conflict' AND u.decision IS NULL AND u.metadata_status IS NULL
      AND MAX(u.ac_conf,u.lx_conf)>=0.6)))`
const LABEL_QUEUE_SQL = `c.status='ready' AND EXISTS (SELECT 1 FROM utterances u WHERE ${PENDING_LABEL_SQL})`
export const QUEUE_SELECT = `(${EFFECTIVE_REVIEW_SQL}) AS effective_review_status,
    (${ATTENTION_SQL}) AS business_attention,
    (SELECT COUNT(*) FROM utterances u WHERE ${PENDING_LABEL_SQL}) AS pending_label_count`

const LIST_SELECT = `
  SELECT c.*, ${QUEUE_SELECT},
    EXISTS(SELECT 1 FROM utterances u WHERE u.call_id = c.id AND u.speaker='customer') AS has_customer,
    (SELECT COUNT(*) FROM utterances u WHERE u.call_id = c.id) AS utt_count,
    (SELECT COUNT(*) FROM utterances u WHERE u.call_id = c.id AND u.review_decision IS NOT NULL) AS reviewed_count,
    (SELECT COUNT(*) FROM utterances u WHERE u.call_id = c.id AND u.decision = 'ABSTAIN' AND u.review_decision IS NULL) AS unreviewed_abstain_count
  FROM calls c`

export interface ListQuery {
  search?: string
  priority?: string
  review?: string
  status?: string
  provenance?: string
  source?: string
  opStatus?: string
  emoStatus?: string
  attention?: boolean
  labels?: boolean
  followUp?: boolean
  abstain?: boolean
  conflict?: boolean
  sort?: string
  dir?: 'asc' | 'desc'
  page?: number
  pageSize?: number
}

const SORTS: Record<string, string> = {
  date: 'c.call_date',
  title: 'c.title COLLATE NOCASE',
  duration: 'c.duration',
  negative: 'CASE WHEN c.customer_model_seconds > 0 THEN c.negative_ratio END',
  moments: 'c.moment_count',
  risk: 'c.risk_score',
  pending: 'pending_label_count',
  due: "NULLIF(json_extract(c.follow_up, '$.due'), '')",
  abstain: 'c.abstain_count',
  conflict: 'c.conflict_count',
  priority: "CASE c.priority WHEN 'high' THEN 3 WHEN 'medium' THEN 2 WHEN 'low' THEN 1 END",
  review: `CASE (${EFFECTIVE_REVIEW_SQL}) WHEN 'unreviewed' THEN 1 WHEN 'in_progress' THEN 2 ELSE 3 END`,
  status: "CASE c.status WHEN 'failed' THEN 1 WHEN 'processing' THEN 2 WHEN 'queued' THEN 3 ELSE 4 END",
}

export function listCalls(db: DB, q: ListQuery) {
  const where: string[] = []
  const args: unknown[] = []
  if (q.search?.trim()) {
    const like = `%${q.search.trim().replace(/[\\%_]/g, (m) => `\\${m}`)}%`
    where.push("(c.id LIKE ? ESCAPE '\\' OR c.title LIKE ? ESCAPE '\\' OR c.agent_name LIKE ? ESCAPE '\\' OR c.customer_name LIKE ? ESCAPE '\\')")
    args.push(like, like, like, like)
  }
  if (q.priority) (where.push('c.priority = ?'), args.push(q.priority))
  if (q.review) (where.push(`(${EFFECTIVE_REVIEW_SQL}) = ?`), args.push(q.review))
  if (q.status) (where.push('c.status = ?'), args.push(q.status))
  if (q.provenance) (where.push('c.provenance = ?'), args.push(q.provenance))
  if (q.source) (where.push('c.source = ?'), args.push(q.source))
  if (q.opStatus) (where.push('c.op_status = ?'), args.push(q.opStatus))
  if (q.emoStatus) (where.push('c.emo_status = ?'), args.push(q.emoStatus))
  if (q.attention) where.push(ATTENTION_SQL)
  if (q.labels) where.push(LABEL_QUEUE_SQL)
  if (q.followUp) where.push("c.status='ready' AND c.follow_up IS NOT NULL AND json_extract(c.follow_up, '$.outcome')=''")
  if (q.abstain) where.push("EXISTS (SELECT 1 FROM utterances u WHERE u.call_id = c.id AND u.decision = 'ABSTAIN')")
  if (q.conflict) where.push('c.conflict_count > 0')
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''

  const sortKey = q.sort ?? (q.followUp ? 'due' : q.attention ? 'risk' : q.labels ? 'pending' : 'date')
  const sortExpr = Object.hasOwn(SORTS, sortKey) ? SORTS[sortKey] : SORTS.date
  const dir = q.dir === 'asc' || (!q.dir && sortKey === 'due') ? 'ASC' : 'DESC'
  const pageSize = Math.min(Math.max(Number.isSafeInteger(q.pageSize) ? q.pageSize! : 15, 1), 100)
  const page = Math.min(Math.max(Number.isSafeInteger(q.page) ? q.page! : 1, 1), 1_000_000)

  const total = (db.prepare(`SELECT COUNT(*) AS n FROM calls c ${whereSql}`).get(...args) as Row).n as number
  const rows = db
    .prepare(`${LIST_SELECT} ${whereSql} ORDER BY ${sortExpr} ${dir} NULLS LAST, c.call_date DESC, c.id DESC LIMIT ? OFFSET ?`)
    .all(...args, pageSize, (page - 1) * pageSize) as Row[]

  const counts = db
    .prepare(
      `SELECT COUNT(*) AS total,
        SUM(CASE WHEN ${ATTENTION_SQL} THEN 1 ELSE 0 END) AS attention,
        SUM(CASE WHEN c.status IN ('queued','processing') THEN 1 ELSE 0 END) AS processing,
        SUM(CASE WHEN c.status = 'failed' THEN 1 ELSE 0 END) AS failed,
        SUM(CASE WHEN ${LABEL_QUEUE_SQL} THEN 1 ELSE 0 END) AS needsUncertaintyReview
       FROM calls c`,
    )
    .get() as Row

  return {
    items: rows.map(mapListItem),
    total,
    page,
    pageSize,
    counts: {
      total: counts.total ?? 0,
      attention: counts.attention ?? 0,
      processing: counts.processing ?? 0,
      failed: counts.failed ?? 0,
      needsUncertaintyReview: counts.needsUncertaintyReview ?? 0,
    },
  }
}

export function getCallRow(db: DB, id: string): Row | undefined {
  return db.prepare(`${LIST_SELECT} WHERE c.id = ?`).get(id) as Row | undefined
}

export function getUtterances(db: DB, callId: string): Utterance[] {
  return (db.prepare('SELECT * FROM utterances WHERE call_id = ? ORDER BY idx ASC').all(callId) as Row[]).map(mapUtterance)
}

export function listAuditLogs(db: DB, callId?: string, limit = 50): AuditLogEntry[] {
  const safeLimit = Math.min(Math.max(Number.isSafeInteger(limit) ? limit : 50, 1), 200)
  const rows = callId
    ? (db.prepare('SELECT * FROM audit_logs WHERE call_id = ? ORDER BY id DESC LIMIT ?').all(callId, safeLimit) as Row[])
    : (db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?').all(safeLimit) as Row[])
  return rows.map(mapAuditLog)
}

export function insertAuditLog(
  db: DB,
  entry: { callId: string; utteranceId?: string | null; actor?: string; action: string; before?: unknown; after?: unknown },
): void {
  db.prepare(
    `INSERT INTO audit_logs (call_id, utterance_id, actor, action, before_json, after_json, created_at)
     VALUES (?,?,?,?,?,?,?)`,
  ).run(
    entry.callId,
    entry.utteranceId ?? null,
    entry.actor?.trim() || 'qa_reviewer',
    entry.action,
    entry.before === undefined ? null : JSON.stringify(entry.before),
    entry.after === undefined ? null : JSON.stringify(entry.after),
    new Date().toISOString(),
  )
}

export function getCallDetail(db: DB, id: string): CallDetail | null {
  const r = getCallRow(db, id)
  if (!r) return null
  const utterances = getUtterances(db, id)
  const reviews = new Map(
    (db.prepare('SELECT * FROM moment_reviews WHERE call_id = ?').all(id) as Row[]).map((m) => [m.moment_id as string, m]),
  )
  const moments: MomentDto[] = detectMoments(utterances).map((m) => {
    const rv = reviews.get(m.id)
    return { ...m, relevance: rv?.relevance == null ? null : !!rv.relevance, note: rv?.note ?? '' }
  })
  return {
    ...mapListItem(r),
    sheet: parseJson<Sheet>(r.case_sheet),
    negativeDurations: negativeDurations(utterances),
    agentChannel: r.agent_channel,
    channels: r.channels ?? null,
    speakerSource: r.speaker_source ?? null,
    audioUrl: r.audio_file ? `/api/calls/${id}/audio` : null,
    audioName: r.audio_name ?? null,
    peaks: parseJson<number[]>(r.peaks),
    stageLog: JSON.parse(r.stage_log) as StageEntry[],
    attempts: r.attempts,
    overallNote: r.overall_note,
    reviewedAt: r.effective_review_status === 'reviewed' ? r.reviewed_at ?? null : null,
    version: r.version,
    avgConfidence: r.avg_confidence ?? null,
    escalationCount: r.escalation_count,
    recoveryCount: r.recovery_count,
    utterances,
    moments,
    auditLogs: listAuditLogs(db, id, 50),
  }
}

export function nextCallId(db: DB): string {
  const row = db
    .prepare("SELECT MAX(CAST(SUBSTR(id, 6) AS INTEGER)) AS n FROM calls WHERE id GLOB 'CALL-[0-9]*'")
    .get() as Row
  return `CALL-${String((row.n ?? 0) + 1).padStart(4, '0')}`
}

export interface NewCall {
  id: string
  title: string
  agentName: string
  customerName: string
  callDate: string
  source: CallSource
  agentChannel: number
  audioFile?: string | null
  audioName?: string | null
  audioMime?: string | null
  provenance?: Provenance | null
  speakerSource?: SpeakerSource | null
  stageLog: StageEntry[]
}

export function insertCall(db: DB, c: NewCall): void {
  const now = new Date().toISOString()
  db.prepare(
    `INSERT INTO calls (id, title, agent_name, customer_name, call_date, source, agent_channel,
       audio_file, audio_name, audio_mime, provenance, speaker_source, stage_log, status, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'queued',?,?)`,
  ).run(
    c.id, c.title, c.agentName, c.customerName, c.callDate, c.source, c.agentChannel,
    c.audioFile ?? null, c.audioName ?? null, c.audioMime ?? null,
    c.provenance ?? null, c.speakerSource ?? null, JSON.stringify(c.stageLog), now, now,
  )
}

const COLUMNS: Record<string, string> = {
  status: 'status', stage: 'stage', progress: 'progress', error: 'error', attempts: 'attempts',
  stageLog: 'stage_log', duration: 'duration', peaks: 'peaks', channels: 'channels',
  provenance: 'provenance', speakerSource: 'speaker_source', reviewStatus: 'review_status',
  opStatus: 'op_status', emoStatus: 'emo_status', overallNote: 'overall_note', followUp: 'follow_up', sheet:'case_sheet',
  reviewedAt: 'reviewed_at', version: 'version', agentChannel: 'agent_channel',
}

export function updateCall(db: DB, id: string, patch: Record<string, unknown>): void {
  const sets: string[] = ['updated_at = ?']
  const args: unknown[] = [new Date().toISOString()]
  for (const [k, v] of Object.entries(patch)) {
    const col = Object.hasOwn(COLUMNS, k) ? COLUMNS[k] : undefined
    if (!col) throw new Error(`updateCall: unknown field ${k}`)
    sets.push(`${col} = ?`)
    args.push(typeof v === 'object' && v !== null ? JSON.stringify(v) : v)
  }
  db.prepare(`UPDATE calls SET ${sets.join(', ')} WHERE id = ?`).run(...args, id)
}

// Only genuine legacy top-1 results may fall back to label disagreement.
function agreementFor(u: Pick<NewUtterance, 'acoustic' | 'lexical' | 'jsdCrossModal' | 'conflictAlert' | 'metadataStatus' | 'decision' | 'fused' | 'jsdBasis' | 'gateBeta' | 'conformalSet' | 'reliabilityScore'>): Agreement | null {
  const v2 = u.metadataStatus != null || u.decision != null || u.jsdBasis != null || u.gateBeta != null ||
    u.conformalSet != null || u.reliabilityScore != null || !!(u.acoustic?.probs || u.lexical?.probs || u.fused?.probs)
  if (v2 && u.jsdCrossModal == null && u.conflictAlert == null) return null
  return computeAgreement(u.acoustic ?? null, u.lexical ?? null, u.jsdCrossModal, 0.25, u.conflictAlert)
}

export function replaceUtterances(db: DB, callId: string, utts: NewUtterance[]): void {
  const run = () => {
    db.prepare('DELETE FROM utterances WHERE call_id = ?').run(callId)
    db.prepare('DELETE FROM moment_reviews WHERE call_id = ?').run(callId)
    const ins = db.prepare(
      `INSERT INTO utterances (
         call_id, id, idx, speaker, text, start, end, orig_text, orig_speaker,
         ac_emotion, ac_conf, ac_probs, lx_emotion, lx_conf, lx_probs, fu_emotion, fu_conf, fu_probs,
         agreement, gate_beta, jsd_cross_modal, jsd_basis, asr_conf, reliability_score,
         conformal_set, decision, abstain_reason, conflict_alert, metadata_status
       ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    utts.forEach((u, i) => {
      const agreement = agreementFor(u)
      ins.run(
        callId, `u${String(i + 1).padStart(4, '0')}`, i, u.speaker, u.text, u.start, u.end, u.originalText === undefined ? u.text : u.originalText, u.originalSpeaker === undefined ? u.speaker : u.originalSpeaker,
        u.acoustic?.emotion ?? null, u.acoustic?.confidence ?? null, u.acoustic?.probs ? JSON.stringify(u.acoustic.probs) : null,
        u.lexical?.emotion ?? null, u.lexical?.confidence ?? null, u.lexical?.probs ? JSON.stringify(u.lexical.probs) : null,
        u.fused?.emotion ?? null, u.fused?.confidence ?? null, u.fused?.probs ? JSON.stringify(u.fused.probs) : null,
        agreement,
        u.gateBeta ?? null,
        u.jsdCrossModal ?? null,
        u.jsdBasis ?? null,
        u.asrConf ?? null,
        u.reliabilityScore ?? null,
        u.conformalSet != null ? JSON.stringify(u.conformalSet) : null,
        u.decision ?? null,
        u.abstainReason ?? null,
        toSqlBool(u.conflictAlert),
        u.metadataStatus ?? null,
      )
    })
  }
  if (db.inTransaction) run()
  else db.transaction(run)()
}

export function setSpeakers(db: DB, callId: string, speakers: Record<string, Speaker>, onlyUnknown = false): void {
  const sql = onlyUnknown
    ? "UPDATE utterances SET speaker = ?, orig_speaker = ? WHERE call_id = ? AND id = ? AND speaker = 'unknown'"
    : 'UPDATE utterances SET speaker = ?, orig_speaker = ? WHERE call_id = ? AND id = ?'
  const st = db.prepare(sql)
  const run = () => {
    for (const [id, sp] of Object.entries(speakers)) st.run(sp, sp, callId, id)
  }
  if (db.inTransaction) run()
  else db.transaction(run)()
}

export function setPredictions(db: DB, callId: string, preds: Record<string, EmotionPredictionItem>): void {
  const st = db.prepare(
    `UPDATE utterances SET
       ac_emotion=?, ac_conf=?, ac_probs=?,
       lx_emotion=?, lx_conf=?, lx_probs=?,
       fu_emotion=?, fu_conf=?, fu_probs=?,
       agreement=?, gate_beta=?, jsd_cross_modal=?, jsd_basis=?,
       asr_conf=CASE WHEN ? = 1 THEN ? ELSE asr_conf END,
       reliability_score=?, conformal_set=?, decision=?, abstain_reason=?,
       conflict_alert=?, metadata_status=?
     WHERE call_id = ? AND id = ?`,
  )
  const run = () => {
    for (const [id, p] of Object.entries(preds)) {
      if (id !== p.id) throw new Error(`Prediction ID mismatch: ${id}`)
      const hasAsrConf = p.asrConf !== undefined ? 1 : 0
      const agreement = agreementFor(p)
      const result = st.run(
        p.acoustic?.emotion ?? null, p.acoustic?.confidence ?? null, p.acoustic?.probs ? JSON.stringify(p.acoustic.probs) : null,
        p.lexical?.emotion ?? null, p.lexical?.confidence ?? null, p.lexical?.probs ? JSON.stringify(p.lexical.probs) : null,
        p.fused.emotion, p.fused.confidence, p.fused.probs ? JSON.stringify(p.fused.probs) : null,
        agreement,
        p.gateBeta ?? null,
        p.jsdCrossModal ?? null,
        p.jsdBasis ?? null,
        hasAsrConf,
        p.asrConf ?? null,
        p.reliabilityScore ?? null,
        p.conformalSet != null ? JSON.stringify(p.conformalSet) : null,
        p.decision ?? null,
        p.abstainReason ?? null,
        toSqlBool(p.conflictAlert),
        p.metadataStatus ?? null,
        callId,
        id,
      )
      if (result.changes !== 1) throw new Error(`Prediction target not found: ${id}`)
    }
  }
  if (db.inTransaction) run()
  else db.transaction(run)()
}

export function refreshDerived(db: DB, callId: string, preserveTimestamp = false): CallDerived {
  const d = derive(getUtterances(db, callId))
  db.prepare(
    `UPDATE calls SET
       priority=?, risk_score=?, dominant_emotion=?, negative_ratio=?, customer_model_seconds=?, customer_speech_seconds=?,
       moment_count=?, escalation_count=?, recovery_count=?, disagreement_count=?,
       abstain_count=?, conflict_count=?, avg_confidence=?, updated_at=COALESCE(?,updated_at)
     WHERE id=?`,
  ).run(
    // Existing negative_ratio is NOT NULL. The explicit denominator distinguishes N/A from 0%.
    d.priority, d.riskScore, d.dominantEmotion, d.negativeRatio ?? 0, d.customerModelSeconds, d.customerSpeechSeconds,
    d.momentCount, d.escalationCount, d.recoveryCount, d.disagreementCount,
    d.abstainCount, d.conflictCount, d.avgConfidence, preserveTimestamp ? null : new Date().toISOString(), callId,
  )
  return d
}

export function deleteCall(db: DB, id: string): { audioFile: string | null } | null {
  const r = db.prepare('SELECT audio_file FROM calls WHERE id = ?').get(id) as Row | undefined
  if (!r) return null
  db.prepare('DELETE FROM calls WHERE id = ?').run(id)
  return { audioFile: r.audio_file ?? null }
}
