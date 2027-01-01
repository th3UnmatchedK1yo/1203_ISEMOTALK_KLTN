import { type Sheet, STEPS, outcomes } from '../../shared/workflow'
import { stringify } from 'csv-stringify/sync'
import type { DB } from './db'
import {
  EMOTIONS,
  EMO_STATUSES,
  MOMENT_TYPES,
  OP_STATUSES,
  type EmoStatus,
  type Emotion,
  type MomentType,
  type OpStatus,
  detectMoments,
  finalEmotion,
  hasModalConflict,
  isNegative,
} from './domain'
import * as repo from './repo'

type Row = Record<string, any>

export interface AnalyticsFilter {
  provenance?: string
  from?: string
  to?: string
}

function filteredCalls(db: DB, f: AnalyticsFilter): Row[] {
  const where: string[] = []
  const args: unknown[] = []
  if (f.provenance) (where.push('c.provenance = ?'), args.push(f.provenance))
  if (f.from) (where.push('date(c.call_date) >= date(?)'), args.push(f.from))
  if (f.to) (where.push('date(c.call_date) <= date(?)'), args.push(f.to))
  const sql = `
    SELECT c.*, ${repo.QUEUE_SELECT},
      (SELECT COUNT(*) FROM utterances u WHERE u.call_id = c.id AND u.decision = 'ABSTAIN' AND u.review_decision IS NULL) AS unreviewed_abstain_count,
      (SELECT COUNT(*) FROM utterances u WHERE u.call_id = c.id AND u.fu_emotion IS NOT NULL AND u.orig_text IS NOT NULL AND u.orig_text != u.text AND u.review_decision IS NULL) AS unreviewed_edited_count
    FROM calls c ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`
  return db.prepare(sql).all(...args) as Row[]
}

const zeroEmotions = (): Record<Emotion, number> => ({ neutral: 0, happy: 0, sad: 0, angry: 0 })

export function buildAnalytics(db: DB, f: AnalyticsFilter) {
  const calls = filteredCalls(db, f)
  const ready = calls.filter((c) => c.status === 'ready')

  const workflow = {
    complete:0, legacy:0,
    byOutcome:Object.fromEntries(Object.keys(outcomes).map(k=>[k,0])),
    items:STEPS.map(([key])=>({key,pass:0,miss:0,unclear:0,na:0})),
  }
  for(const c of ready) {
    if(c.effective_review_status!=='reviewed')continue
    if(!c.case_sheet){workflow.legacy++;continue}
    const s:Sheet=JSON.parse(c.case_sheet)
    if(s.needsReview || !s.outcome || s.schema!==1)continue
    workflow.complete++
    workflow.byOutcome[s.outcome]++
    s.items.forEach((item,i)=>{if(item.result)workflow.items[i][item.result]++})
  }
  const statusCounts = { ready: ready.length, processing: 0, failed: 0 }
  for (const c of calls) {
    if (c.status === 'failed') statusCounts.failed++
    else if (c.status !== 'ready') statusCounts.processing++
  }

  const review = { unreviewed: 0, in_progress: 0, reviewed: 0 }
  let inconsistentReviewed = 0
  const priority = { high: 0, medium: 0, low: 0, unscored: 0 }
  const provenance = { mock: 0, real: 0, imported: 0, unknown: 0 }
  const opStatusCounts = Object.fromEntries(OP_STATUSES.map((s) => [s, 0])) as Record<OpStatus, number>
  const emoStatusCounts = Object.fromEntries(EMO_STATUSES.map((s) => [s, 0])) as Record<EmoStatus, number>
  const matrixCounts = new Map<string, number>()

  for (const c of calls) provenance[(c.provenance as keyof typeof provenance) ?? 'unknown']++
  for (const c of ready) {
    if (c.review_status !== c.effective_review_status) inconsistentReviewed++
    review[c.effective_review_status as keyof typeof review]++
    priority[c.priority as keyof typeof priority]++
    const op = (c.op_status as OpStatus) ?? 'unassessed'
    const em = (c.emo_status as EmoStatus) ?? 'unassessed'
    if (op in opStatusCounts) opStatusCounts[op]++
    if (em in emoStatusCounts) emoStatusCounts[em]++
    const mk = `${op}|${em}`
    matrixCounts.set(mk, (matrixCounts.get(mk) ?? 0) + 1)
  }

  // Distinct tracking: original model predictions vs final human-resolved verdicts
  const modelCustomerEmotion = zeroEmotions()
  const customerEmotion = zeroEmotions() // accepted model or reviewed final label, not ground truth
  const humanCustomerEmotion = zeroEmotions()
  const quality = { reviewed: 0, confirmed: 0, corrected: 0, labelMatches: 0, comparableReviewed: 0, editedInputReviews: 0 }
  const byPredicted: Record<Emotion, { confirmed: number; corrected: number }> = {
    neutral: { confirmed: 0, corrected: 0 },
    happy: { confirmed: 0, corrected: 0 },
    sad: { confirmed: 0, corrected: 0 },
    angry: { confirmed: 0, corrected: 0 },
  }
  const corrections = new Map<string, number>()
  const momentsByType = Object.fromEntries(MOMENT_TYPES.map((t) => [t, 0])) as Record<MomentType, number>
  const relevance = { relevant: 0, notRelevant: 0, undecided: 0 }

  let withBoth = 0
  let conflicts = 0
  let conflictAssessed = 0
  let jsdAssessed = 0
  let jsdConflicts = 0
  let legacyAssessed = 0
  let legacyConflicts = 0
  let totalUtterances = 0
  let totalSeconds = 0
  const customerCoverage = { unknown: 0, customer: 0, abstained: 0, pending: 0 }
  let usableCustomerUtterances = 0
  const selective = {
    totalPredicted: 0,
    decisionKnown: 0,
    decisionUnknown: 0,
    autoAccept: 0,
    comparableAccepted: 0,
    acceptedMismatches: 0,
    abstain: 0,
    emptyConformal: 0,
    resolvedAbstain: 0,
    unreviewedAbstain: 0,
    unreviewedEdited: 0,
  }

  const getUtts = db.prepare('SELECT * FROM utterances WHERE call_id = ? ORDER BY idx ASC')
  const getMomentReviews = db.prepare('SELECT moment_id, relevance FROM moment_reviews WHERE call_id = ?')

  for (const c of ready) {
    totalSeconds += c.duration ?? 0
    const utts = (getUtts.all(c.id) as Row[]).map(repo.mapUtterance)
    totalUtterances += utts.length
    for (const u of utts) {
      const isAbstain = u.decision === 'ABSTAIN'
      if ((u.originalSpeaker ?? u.speaker) === 'unknown') customerCoverage.unknown++
      if ((u.originalSpeaker ?? u.speaker) === 'customer') {
        customerCoverage.customer++
        if (isAbstain) customerCoverage.abstained++
      }
      if (u.speaker === 'customer' && !u.review.decision && (isAbstain || u.textEdited)) customerCoverage.pending++
      const isUnreviewedEdited = u.textEdited && !u.review.decision
      if (isUnreviewedEdited) selective.unreviewedEdited++

      // Original model metrics: never count ABSTAIN as a concluded model emotion
      if ((u.originalSpeaker ?? u.speaker) === 'customer' && u.fused && !isAbstain) {
        modelCustomerEmotion[u.fused.emotion]++
      }

      // Final verdict metrics: never count unreviewed ABSTAIN or unreviewed edited transcript
      const fe = finalEmotion(u)
      if (u.speaker === 'customer' && fe && !(isAbstain && !u.review.decision) && !isUnreviewedEdited) {
        customerEmotion[fe]++
        usableCustomerUtterances++
        if (u.review.decision) humanCustomerEmotion[fe]++
      }

      if (u.fused) {
        selective.totalPredicted++
        if (u.decision === 'AUTO_ACCEPT' || isAbstain) selective.decisionKnown++
        else selective.decisionUnknown++
        if (isAbstain) {
          selective.abstain++
          if (Array.isArray(u.conformalSet) && u.conformalSet.length === 0) selective.emptyConformal++
          if (u.review.decision) selective.resolvedAbstain++
          else selective.unreviewedAbstain++
        } else if (u.decision === 'AUTO_ACCEPT') {
          selective.autoAccept++
          // This is a reviewer-selected subset, not a population accuracy estimate.
          if (u.review.decision && !u.textEdited && fe) {
            selective.comparableAccepted++
            if (u.fused.emotion !== fe) selective.acceptedMismatches++
          }
        }
      }

      if (u.acoustic && u.lexical) {
        withBoth++
        const v2 = u.metadataStatus != null || u.decision != null || u.jsdBasis != null || u.gateBeta != null ||
          u.conformalSet != null || u.reliabilityScore != null || !!(u.acoustic.probs || u.lexical.probs || u.fused?.probs)
        const hasJsd = u.jsdCrossModal != null
        const assessed = u.conflictAlert != null || hasJsd || !v2
        const isConf = hasModalConflict(u)
        if (assessed) conflictAssessed++
        if (isConf) conflicts++
        if (hasJsd) { jsdAssessed++; if (u.jsdCrossModal! > 0.25) jsdConflicts++ }
        else if (!v2 && u.conflictAlert == null) { legacyAssessed++; if (isConf) legacyConflicts++ }
      }

      if (u.review.decision && u.fused) {
        quality.reviewed++
        if (u.textEdited) quality.editedInputReviews++
        else if (fe) { quality.comparableReviewed++; if (fe === u.fused.emotion) quality.labelMatches++ }
        if (u.review.decision === 'confirmed') {
          quality.confirmed++
          byPredicted[u.fused.emotion].confirmed++
        } else if (u.review.emotion) {
          quality.corrected++
          byPredicted[u.fused.emotion].corrected++
          if (u.fused.emotion !== u.review.emotion) {
            const k = `${u.fused.emotion}>${u.review.emotion}`
            corrections.set(k, (corrections.get(k) ?? 0) + 1)
          }
        }
      }
    }

    const rv = new Map((getMomentReviews.all(c.id) as Row[]).map((m) => [m.moment_id as string, m.relevance as number | null]))
    for (const m of detectMoments(utts)) {
      momentsByType[m.type]++
      const r = rv.get(m.id)
      if (r === 1) relevance.relevant++
      else if (r === 0) relevance.notRelevant++
      else relevance.undecided++
    }
  }

  const days: { date: string; calls: number; highPriority: number }[] = []
  const anchor = f.to ? new Date(`${f.to.slice(0, 10)}T00:00:00Z`) : new Date()
  const today = Number.isFinite(anchor.getTime()) ? anchor : new Date()
  for (let i = 13; i >= 0; i--) {
    const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - i))
    const key = Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : ''
    days.push({ date: key, calls: 0, highPriority: 0 })
  }
  for (const c of ready) {
    const d = new Date(c.call_date)
    const key = Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : ''
    const slot = days.find((x) => x.date === key)
    if (slot) {
      slot.calls++
      if (c.priority === 'high') slot.highPriority++
    }
  }

  const byRecent = (a: Row, b: Row) => String(b.call_date).localeCompare(String(a.call_date)) || String(a.id).localeCompare(String(b.id))
  const attentionRows = ready.filter(c => c.business_attention)
    .sort((a,b) => (b.risk_score ?? -1) - (a.risk_score ?? -1) || byRecent(a,b))
  const labelRows = ready.filter(c => c.pending_label_count > 0)
    .sort((a,b) => b.pending_label_count - a.pending_label_count || byRecent(a,b))
  const queueItem = (c: Row) => ({
      pendingLabelCount: c.pending_label_count,
      id: c.id,
      title: c.title,
      agentName: c.agent_name,
      callDate: c.call_date,
      priority: c.priority,
      riskScore: c.risk_score ?? null,
      dominantEmotion: c.dominant_emotion ?? null,
      negativeRatio: c.customer_model_seconds > 0 ? c.negative_ratio : null,
      momentCount: c.moment_count,
      abstainCount: c.abstain_count ?? 0,
      unreviewedAbstainCount: c.unreviewed_abstain_count ?? 0,
      unreviewedEditedCount: c.unreviewed_edited_count ?? 0,
      conflictCount: c.conflict_count ?? 0,
      provenance: c.provenance,
    })

  const opVsEmoMatrix: Array<{ opStatus: OpStatus; emoStatus: EmoStatus; count: number }> = []
  for (const op of OP_STATUSES) {
    for (const em of EMO_STATUSES) {
      const count = matrixCounts.get(`${op}|${em}`) ?? 0
      if (count > 0) opVsEmoMatrix.push({ opStatus: op, emoStatus: em, count })
    }
  }

  // Audit summary uses the same call filter. Do not attach raw transcript edits to dashboard DTO.
  const logWhere: string[] = []
  const logArgs: unknown[] = []
  if (f.provenance) { logWhere.push('c.provenance = ?'); logArgs.push(f.provenance) }
  if (f.from) { logWhere.push('date(c.call_date) >= date(?)'); logArgs.push(f.from) }
  if (f.to) { logWhere.push('date(c.call_date) <= date(?)'); logArgs.push(f.to) }
  const recentAuditLogs = (db.prepare(`SELECT a.id, a.call_id, a.utterance_id, a.actor, a.action, a.created_at,
    NULL AS before_json, NULL AS after_json FROM audit_logs a JOIN calls c ON c.id = a.call_id
    ${logWhere.length ? 'WHERE ' + logWhere.join(' AND ') : ''} ORDER BY a.id DESC LIMIT 20`).all(...logArgs) as Row[]).map(repo.mapAuditLog)
  const customerTotal = Object.values(customerEmotion).reduce((n, v) => n + v, 0)
  const finalCustomerNegativeRatio = customerTotal ? Object.entries(customerEmotion).reduce((n, [e, v]) => n + (isNegative(e as Emotion) ? v : 0), 0) / customerTotal : null
  return {
    filter: f,
    totals: { calls: calls.length, utterances: totalUtterances, durationSeconds: totalSeconds },
    status: statusCounts,
    provenance,
    inconsistentReviewed,
    workflow,
    review: { ...review, completionRate: ready.length ? review.reviewed / ready.length : 0 },
    priority,
    modelCustomerEmotion,
    customerEmotion,
    humanCustomerEmotion,
    finalCustomerNegativeRatio,
    usableCustomerUtterances,
    customerCoverage,
    selective: {
      ...selective,
      abstainRate: selective.decisionKnown ? selective.abstain / selective.decisionKnown : null,
      reviewedAcceptedMismatchRate: selective.comparableAccepted
        ? selective.acceptedMismatches / selective.comparableAccepted : null,
      autoAcceptRate: selective.decisionKnown ? selective.autoAccept / selective.decisionKnown : null,
    },
    assessments: { opStatus: opStatusCounts, emoStatus: emoStatusCounts, opVsEmoMatrix },
    modelQuality: {
      ...quality,
      // Backward-compatible workflow metric, NOT an accuracy estimate.
      agreementRate: quality.reviewed ? quality.confirmed / quality.reviewed : null,
      confirmationRate: quality.reviewed ? quality.confirmed / quality.reviewed : null,
      labelMatchRate: quality.comparableReviewed ? quality.labelMatches / quality.comparableReviewed : null,
      byPredicted: EMOTIONS.map((e) => ({ emotion: e, ...byPredicted[e] })),
      topCorrections: [...corrections.entries()]
        .map(([k, count]) => ({ from: k.split('>')[0] as Emotion, to: k.split('>')[1] as Emotion, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 5),
    },
    moments: { byType: momentsByType, relevance },
    modality: { utterancesWithBoth: withBoth, conflicts, assessed: conflictAssessed, unknown: withBoth - conflictAssessed, conflictRate: conflictAssessed ? conflicts / conflictAssessed : null, jsdAssessed, jsdConflicts, jsdConflictRate: jsdAssessed ? jsdConflicts / jsdAssessed : null, legacyAssessed, legacyConflicts },
    daily: days,
    attention: attentionRows.slice(0,8).map(queueItem),
    labelQueue: labelRows.slice(0,8).map(queueItem),
    labelQueueTotal: labelRows.length,
    attentionTotal: attentionRows.length,
    recentAuditLogs,
  }
}

const safe = (v: string): string => (/^(?:\s*[=+\-@]|[\t\r\n])/.test(v) ? `'${v}` : v)
const BOM = '\uFEFF'
const pct = (v: number | null | undefined): string => (v == null ? '' : (v * 100).toFixed(1))
const num = (v: number | null | undefined): string => (v == null ? '' : String(v))
const conf = (v: number | null | undefined): string => v == null ? '' : String(v)

const REVIEW_COLUMNS = [
  'call_id', 'title', 'agent', 'customer', 'call_date', 'provenance', 'review_status',
  'utterance_id', 'start', 'end', 'speaker', 'text', 'original_text', 'original_speaker',
  'acoustic_emotion', 'acoustic_confidence', 'lexical_emotion', 'lexical_confidence',
  'fused_emotion', 'fused_confidence', 'agreement',
  'reviewer_decision', 'final_emotion', 'reviewer_note', 'flagged', 'text_edited', 'speaker_edited',
  'gate_beta', 'jsd_cross_modal', 'jsd_basis', 'asr_conf', 'reliability_score',
  'conformal_set', 'decision', 'abstain_reason', 'conflict_alert', 'metadata_status',
  'op_status', 'emo_status', 'acoustic_probs', 'lexical_probs', 'fused_probs',
]

export function exportReviewsCsv(db: DB, ids?: string[], provenance?: string): string {
  let rows = db.prepare(`SELECT c.*, (${repo.EFFECTIVE_REVIEW_SQL}) AS effective_review_status FROM calls c WHERE status = 'ready' ORDER BY call_date, id`).all() as Row[]
  if (ids?.length) rows = rows.filter((r) => ids.includes(r.id))
  if (provenance) rows = rows.filter((r) => r.provenance === provenance)
  const out: (string | number)[][] = [REVIEW_COLUMNS]
  for (const c of rows) {
    for (const u of repo.getUtterances(db, c.id)) {
      const origText = u.originalText ?? ''
      out.push([
        safe(c.id), safe(c.title), safe(c.agent_name), safe(c.customer_name), safe(c.call_date), c.provenance ?? '', c.effective_review_status,
        safe(u.id), u.start, u.end, u.speaker, safe(u.text), safe(origText), u.originalSpeaker ?? '',
        u.acoustic?.emotion ?? '', conf(u.acoustic?.confidence), u.lexical?.emotion ?? '', conf(u.lexical?.confidence),
        u.fused?.emotion ?? '', conf(u.fused?.confidence), u.agreement ?? '',
        u.review.decision ?? '', finalEmotion(u) ?? '', safe(u.review.note), u.flagged ? 1 : 0,
        u.textEdited ? 1 : 0, u.speakerEdited ? 1 : 0,
        num(u.gateBeta), num(u.jsdCrossModal), safe(u.jsdBasis ?? ''),
        num(u.asrConf), num(u.reliabilityScore),
        u.conformalSet != null ? JSON.stringify(u.conformalSet) : '',
        u.decision ?? '', safe(u.abstainReason ?? ''),
        u.conflictAlert == null ? '' : u.conflictAlert ? 1 : 0,
        u.metadataStatus ?? '',
        c.op_status ?? 'unassessed', c.emo_status ?? 'unassessed',
        u.acoustic?.probs ? JSON.stringify(u.acoustic.probs) : '', u.lexical?.probs ? JSON.stringify(u.lexical.probs) : '', u.fused?.probs ? JSON.stringify(u.fused.probs) : '',
      ])
    }
  }
  return BOM + stringify(out)
}

export function exportFeedbackJsonl(db: DB, provenance?: string, callId?: string): string {
  let rows = db.prepare("SELECT * FROM calls WHERE status = 'ready' AND id NOT GLOB 'DEMO-[0-9][0-9][0-9][0-9]' ORDER BY call_date, id").all() as Row[]
  if (provenance) rows = rows.filter((r) => r.provenance === provenance)
  if (callId) rows = rows.filter((r) => r.id === callId)
  const lines: string[] = []
  for (const c of rows) {
    for (const u of repo.getUtterances(db, c.id)) {
      if (!u.review.decision) continue
      const humanEmotion = finalEmotion(u)
      if (humanEmotion == null) continue
      lines.push(
        JSON.stringify({
          call_id: c.id,
          utterance_id: u.id,
          provenance: c.provenance ?? null,
          speaker: u.speaker,
          original_speaker: u.originalSpeaker ?? null,
          annotation_type: 'reviewer_feedback',
          start: u.start,
          end: u.end,
          original_text: u.originalText ?? null,
          current_text: u.text,
          text_edited: u.textEdited,
          probs_cal: u.fused?.probs ?? null,
          probs_audio: u.acoustic?.probs ?? null,
          probs_text: u.lexical?.probs ?? null,
          model_emotion: u.fused?.emotion ?? null,
          gate_beta: u.gateBeta ?? null,
          jsd_cross_modal: u.jsdCrossModal ?? null,
          jsd_basis: u.jsdBasis ?? null,
          asr_conf: u.asrConf ?? null,
          reliability_score: u.reliabilityScore ?? null,
          conformal_set: u.conformalSet ?? null,
          model_decision: u.decision ?? null,
          abstain_reason: u.abstainReason ?? null,
          conflict_alert: u.conflictAlert ?? null,
          metadata_status: u.metadataStatus ?? null,
          human_decision: u.review.decision,
          human_emotion: humanEmotion,
          reviewer_note: u.review.note,
          op_status: c.op_status ?? 'unassessed',
          emo_status: c.emo_status ?? 'unassessed',
        }),
      )
    }
  }
  return lines.join('\n') + (lines.length ? '\n' : '')
}

export function exportAnalyticsCsv(db: DB, f: AnalyticsFilter): string {
  const a = buildAnalytics(db, f)
  const rows: (string | number)[][] = [['section', 'key', 'value']]
  const add = (s: string, k: string, v: string | number | null) => rows.push([s, k, v ?? ''])
  add('phieu_qa_v1','da_chot',a.workflow.complete)
  add('phieu_qa_v1','cu_khong_co_phieu',a.workflow.legacy)
  for(const [k,v] of Object.entries(a.workflow.byOutcome))add('ket_qua_cuoc_goi',k,v)
  for(const item of a.workflow.items)for(const k of ['pass','miss','na','unclear'] as const)add('sop_'+item.key,k,item[k])
  add('tong_quan', 'so_cuoc_goi', a.totals.calls)
  add('tong_quan', 'uu_tien_nghiep_vu', a.attentionTotal)
  add('tong_quan', 'can_xem_lai_nhan', a.labelQueueTotal)
  add('khach_hang_sau_qa', 'so_luot_co_nhan', a.usableCustomerUtterances)
  add('khach_hang_sau_qa', 'ty_le_luot_tieu_cuc_pct', pct(a.finalCustomerNegativeRatio))
  add('tong_quan', 'so_cau_noi', a.totals.utterances)
  add('tong_quan', 'tong_thoi_luong_giay', Math.round(a.totals.durationSeconds))
  for (const [k, v] of Object.entries(a.status)) add('trang_thai_xu_ly', k, v)
  for (const [k, v] of Object.entries(a.provenance)) add('nguon_ket_qua', k, v)
  for (const [k, v] of Object.entries(a.review)) add('xem_xet', k, k === 'completionRate' ? pct(v as number) : (v as number))
  for (const [k, v] of Object.entries(a.priority)) add('uu_tien', k, v)
  for (const [k, v] of Object.entries(a.modelCustomerEmotion)) add('cam_xuc_khach_hang_mo_hinh_goc', k, v)
  for (const [k, v] of Object.entries(a.customerEmotion)) add('cam_xuc_khach_hang_sau_xem_xet', k, v)
  add('chon_loc_conformal', 'decision_known', a.selective.decisionKnown)
  add('chon_loc_conformal', 'decision_unknown', a.selective.decisionUnknown)
  add('chon_loc_conformal', 'auto_accept', a.selective.autoAccept)
  add('chon_loc_conformal', 'auto_accept_coverage_pct', pct(a.selective.autoAcceptRate))
  add('chon_loc_conformal', 'auto_accept_reviewed_unchanged', a.selective.comparableAccepted)
  add('chon_loc_conformal', 'auto_accept_reviewed_mismatches', a.selective.acceptedMismatches)
  add('chon_loc_conformal', 'auto_accept_reviewed_mismatch_pct', pct(a.selective.reviewedAcceptedMismatchRate))
  add('chon_loc_conformal', 'abstain', a.selective.abstain)
  add('chon_loc_conformal', 'ty_le_abstain_pct', pct(a.selective.abstainRate))
  add('chon_loc_conformal', 'empty_conformal', a.selective.emptyConformal)
  add('chon_loc_conformal', 'unreviewed_abstain', a.selective.unreviewedAbstain)
  add('chon_loc_conformal', 'unreviewed_edited', a.selective.unreviewedEdited)
  for (const [k, v] of Object.entries(a.assessments.opStatus)) add('danh_gia_quy_trinh_op', k, v)
  for (const [k, v] of Object.entries(a.assessments.emoStatus)) add('danh_gia_cam_xuc_emo', k, v)
  add('chat_luong_mo_hinh', 'cau_da_xem_xet', a.modelQuality.reviewed)
  add('chat_luong_mo_hinh', 'xac_nhan', a.modelQuality.confirmed)
  add('chat_luong_mo_hinh', 'sua', a.modelQuality.corrected)
  add('chat_luong_mo_hinh', 'ty_le_dong_thuan_pct', pct(a.modelQuality.agreementRate))
  add('chat_luong_mo_hinh', 'ty_le_trung_nhan_qa_pct', pct(a.modelQuality.labelMatchRate))
  add('chat_luong_mo_hinh', 'so_cau_so_sanh_nhan', a.modelQuality.comparableReviewed)
  add('chat_luong_mo_hinh', 'so_cau_sua_transcript', a.modelQuality.editedInputReviews)
  for (const e of a.modelQuality.byPredicted) {
    add('dong_thuan_theo_cam_xuc_du_doan', `${e.emotion}_xac_nhan`, e.confirmed)
    add('dong_thuan_theo_cam_xuc_du_doan', `${e.emotion}_sua`, e.corrected)
  }
  for (const [k, v] of Object.entries(a.moments.byType)) add('khoanh_khac_quan_trong', k, v)
  for (const [k, v] of Object.entries(a.moments.relevance)) add('khoanh_khac_danh_gia', k, v)
  add('bat_dong_am_thanh_van_ban', 'cau_co_ca_hai', a.modality.utterancesWithBoth)
  add('bat_dong_am_thanh_van_ban', 'xung_dot', a.modality.conflicts)
  add('bat_dong_am_thanh_van_ban', 'ty_le_pct', pct(a.modality.conflictRate))
  add('bat_dong_am_thanh_van_ban', 'jsd_assessed', a.modality.jsdAssessed)
  add('bat_dong_am_thanh_van_ban', 'jsd_conflict_rate_pct', pct(a.modality.jsdConflictRate))
  return BOM + stringify(rows)
}

/** Canonical evidence export. Imported copies require a fresh review and are not trusted model runs. */
export function exportCallEvidenceJson(c: repo.CallDetail) {
  return {
    schemaVersion: 'isemotalk-evidence-v2',
    call: { title: c.title, agentName: c.agentName, customerName: c.customerName, callDate: c.callDate, provenance: c.provenance },
    utterances: c.utterances.map(u => ({
      speaker: u.speaker, originalSpeaker: u.originalSpeaker ?? null,
      start: u.start, end: u.end, text: u.text, originalText: u.originalText ?? null,
      acoustic: u.acoustic, lexical: u.lexical, fused: u.fused,
      gateBeta: u.gateBeta ?? null, jsdCrossModal: u.jsdCrossModal ?? null, jsdBasis: u.jsdBasis ?? null,
      asrConf: u.asrConf ?? null, reliabilityScore: u.reliabilityScore ?? null, conformalSet: u.conformalSet ?? null,
      decision: u.decision ?? null, abstainReason: u.abstainReason ?? null, conflictAlert: u.conflictAlert ?? null,
      metadataStatus: u.metadataStatus ?? null,
    })),
  }
}
