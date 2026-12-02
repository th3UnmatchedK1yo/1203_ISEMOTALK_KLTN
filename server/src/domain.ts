// Domain model + pure logic shared by pipeline, review and analytics.
// Nothing in this file touches the database or the network.

export const EMOTIONS = ['neutral', 'happy', 'sad', 'angry'] as const
export type Emotion = (typeof EMOTIONS)[number]
export type EmotionProbs = Record<Emotion, number>

export const EMOTION_LABELS_VI: Record<Emotion, string> = {
  neutral: 'Bình thường',
  happy: 'Vui',
  sad: 'Buồn',
  angry: 'Tức giận',
}

export type Speaker = 'agent' | 'customer' | 'unknown'
export type Agreement = 'high' | 'partial' | 'conflict'
export type Priority = 'low' | 'medium' | 'high'
export type ReviewStatus = 'unreviewed' | 'in_progress' | 'reviewed'
export type ProcessingStatus = 'queued' | 'processing' | 'ready' | 'failed'
export type Provenance = 'mock' | 'real' | 'imported'
export type CallSource = 'upload' | 'transcript_import' | 'results_import'
export type SpeakerSource = 'channel' | 'model' | 'provided' | 'mock' | 'unassigned'

export type Decision = 'AUTO_ACCEPT' | 'ABSTAIN'
export const OP_STATUSES = ['unassessed', 'compliant', 'minor_issue', 'violation'] as const
export type OpStatus = (typeof OP_STATUSES)[number]
export const EMO_STATUSES = ['unassessed', 'confirmed_calm', 'customer_frustrated', 'escalated_risk'] as const
export type EmoStatus = (typeof EMO_STATUSES)[number]

export type StageKey = 'validate' | 'transcribe' | 'diarize' | 'emotion' | 'finalize'
export const STAGE_ORDER: StageKey[] = ['validate', 'transcribe', 'diarize', 'emotion', 'finalize']
export type StageState = 'pending' | 'running' | 'done' | 'skipped' | 'failed'
export interface StageEntry {
  stage: StageKey
  state: StageState
  startedAt?: string
  endedAt?: string
  detail?: string
}

export interface Prediction {
  emotion: Emotion
  confidence: number // 0..1
  probs?: EmotionProbs
}

export interface ReviewState {
  decision: 'confirmed' | 'corrected' | null
  emotion: Emotion | null
  note: string
}

export interface Utterance {
  id: string
  idx: number
  speaker: Speaker
  text: string
  originalText?: string | null
  originalSpeaker?: Speaker | null
  start: number // seconds
  end: number // seconds
  acoustic: Prediction | null
  lexical: Prediction | null
  fused: Prediction | null
  agreement: Agreement | null
  // RA-ALSER v2 Contract fields (optional for legacy imports / unit tests)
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
  review: ReviewState
  flagged: boolean
  textEdited: boolean
  speakerEdited: boolean
}

export interface AuditLogEntry {
  id: number
  callId: string
  utteranceId: string | null
  actor: string
  action: string
  before: unknown
  after: unknown
  createdAt: string
}

export type MomentType =
  | 'escalation'
  | 'recovery'
  | 'sustained_negative'
  | 'modality_disagreement'
  | 'high_confidence_change'

export const MOMENT_TYPES: MomentType[] = [
  'escalation',
  'recovery',
  'sustained_negative',
  'modality_disagreement',
  'high_confidence_change',
]

export interface Moment {
  id: string
  type: MomentType
  start: number
  end: number
  emotion: Emotion | null
  fromEmotion: Emotion | null
  description: string
  utteranceIds: string[]
}

export const isNegative = (e: Emotion | null | undefined): boolean => e === 'sad' || e === 'angry'
const severity = (e: Emotion): number => (e === 'angry' ? 2 : e === 'sad' ? 1 : 0)

export function computeAgreement(
  acoustic: Prediction | null,
  lexical: Prediction | null,
  jsdCrossModal?: number | null,
  conflictThreshold = 0.25,
  conflictAlert?: boolean | null,
): Agreement | null {
  if (!acoustic || !lexical) return null
  if (typeof conflictAlert === 'boolean' || (typeof jsdCrossModal === 'number' && Number.isFinite(jsdCrossModal))) {
    if (conflictAlert ?? (jsdCrossModal! >= conflictThreshold)) return 'conflict'
    if (acoustic.emotion !== lexical.emotion || Math.abs(acoustic.confidence - lexical.confidence) > 0.25) return 'partial'
    return 'high'
  }
  if (acoustic.emotion !== lexical.emotion) return 'conflict'
  return Math.abs(acoustic.confidence - lexical.confidence) > 0.25 ? 'partial' : 'high'
}

/** Human verdict overrides the model; an unreviewed abstention has no final emotion. */
export function finalEmotion(u: Pick<Utterance, 'fused' | 'review' | 'decision'> & Partial<Pick<Utterance, 'textEdited'>>): Emotion | null {
  if (u.review.decision && u.review.emotion) return u.review.emotion
  if (u.review.decision === 'confirmed') return u.fused?.emotion ?? null
  return u.decision === 'ABSTAIN' || u.textEdited ? null : u.fused?.emotion ?? null
}

// Model-only statistics: an abstention is a review signal, not an emotion finding.
const usablePrediction = (u: Utterance): boolean => !!u.fused && u.decision !== 'ABSTAIN'
const isV2 = (u: Utterance): boolean => u.metadataStatus != null || u.decision != null || u.jsdCrossModal != null || u.conflictAlert != null
export function hasModalConflict(u: Utterance): boolean {
  if (!u.acoustic || !u.lexical) return false
  if (u.conflictAlert != null) return u.conflictAlert
  if (u.jsdCrossModal != null) return u.jsdCrossModal >= 0.25
  return !isV2(u) && u.agreement === 'conflict' && Math.max(u.acoustic.confidence, u.lexical.confidence) >= CONF_STRONG
}

export function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n))
}

const CONF_STRONG = 0.6
const CONF_RECOVERY = 0.5
const CONF_HIGH = 0.85
const SUSTAINED_MIN_RUN = 3
const SUSTAINED_MIN_SECONDS = 20

const fmtClock = (s: number): string => {
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
}

export function detectMoments(utterances: Utterance[]): Moment[] {
  const moments: Moment[] = []
  const ordered = [...utterances].sort((a, b) => a.start - b.start)
  const hasCustomer = ordered.some((u) => u.speaker === 'customer')
  const arc = ordered.filter((u) => hasCustomer ? u.speaker === 'customer' : true)
  const subject = hasCustomer ? 'Khách hàng' : 'Người nói (chưa xác định vai trò)'

  for (let i = 1; i < arc.length; i++) {
    const prev = arc[i - 1]
    const cur = arc[i]
    if (!usablePrediction(prev) || !usablePrediction(cur) || (!hasCustomer && prev.speaker !== cur.speaker)) continue
    const p = prev.fused!
    const c = cur.fused!
    if (c.emotion === p.emotion) continue

    if (isNegative(c.emotion) && severity(c.emotion) > severity(p.emotion) && c.confidence >= CONF_STRONG) {
      moments.push({
        id: `escalation:${cur.id}`,
        type: 'escalation',
        start: cur.start,
        end: cur.end,
        emotion: c.emotion,
        fromEmotion: p.emotion,
        description: `${subject} chuyển từ "${EMOTION_LABELS_VI[p.emotion]}" sang "${EMOTION_LABELS_VI[c.emotion]}" lúc ${fmtClock(cur.start)}.`,
        utteranceIds: [prev.id, cur.id],
      })
    } else if (isNegative(p.emotion) && !isNegative(c.emotion) && c.confidence >= CONF_RECOVERY) {
      moments.push({
        id: `recovery:${cur.id}`,
        type: 'recovery',
        start: cur.start,
        end: cur.end,
        emotion: c.emotion,
        fromEmotion: p.emotion,
        description: `${subject} hồi phục từ "${EMOTION_LABELS_VI[p.emotion]}" về "${EMOTION_LABELS_VI[c.emotion]}" lúc ${fmtClock(cur.start)}.`,
        utteranceIds: [prev.id, cur.id],
      })
    } else if (c.confidence >= CONF_HIGH) {
      moments.push({
        id: `high_confidence_change:${cur.id}`,
        type: 'high_confidence_change',
        start: cur.start,
        end: cur.end,
        emotion: c.emotion,
        fromEmotion: p.emotion,
        description: `Cảm xúc đổi từ "${EMOTION_LABELS_VI[p.emotion]}" sang "${EMOTION_LABELS_VI[c.emotion]}" với độ tin cậy cao (${Math.round(c.confidence * 100)}%).`,
        utteranceIds: [prev.id, cur.id],
      })
    }
  }

  // Sustained negative runs
  let run: Utterance[] = []
  const flush = () => {
    if (run.length === 0) return
    const span = run[run.length - 1].end - run[0].start
    if (run.length >= SUSTAINED_MIN_RUN || span >= SUSTAINED_MIN_SECONDS) {
      const dominant = run.some((u) => u.fused!.emotion === 'angry') ? 'angry' : 'sad'
      moments.push({
        id: `sustained_negative:${run[0].id}`,
        type: 'sustained_negative',
        start: run[0].start,
        end: run[run.length - 1].end,
        emotion: dominant,
        fromEmotion: null,
        description: `Cảm xúc tiêu cực kéo dài ${Math.round(span)} giây qua ${run.length} câu (${fmtClock(run[0].start)}–${fmtClock(run[run.length - 1].end)}).`,
        utteranceIds: run.map((u) => u.id),
      })
    }
    run = []
  }
  for (const u of arc) {
    if (!usablePrediction(u)) { flush(); continue }
    if (!hasCustomer && run.length && run[run.length - 1].speaker !== u.speaker) flush()
    if (isNegative(u.fused!.emotion)) run.push(u)
    else flush()
  }
  flush()

  // Acoustic vs lexical conflict (uses JSD conflictAlert when present, legacy fallback otherwise)
  for (const u of ordered) {
    if (!u.acoustic || !u.lexical) continue
    if (!hasModalConflict(u)) continue
    const jsdSuffix = typeof u.jsdCrossModal === 'number' ? ` · JSD=${u.jsdCrossModal.toFixed(2)}` : ''
    moments.push({
      id: `modality_disagreement:${u.id}`,
      type: 'modality_disagreement',
      start: u.start,
      end: u.end,
      emotion: u.fused?.emotion ?? null,
      fromEmotion: null,
      description: `Phân phối cảm xúc giữa giọng nói và nội dung bất đồng (audio: ${EMOTION_LABELS_VI[u.acoustic.emotion]}, text: ${EMOTION_LABELS_VI[u.lexical.emotion]}; ${fmtClock(u.start)}${jsdSuffix}).`,
      utteranceIds: [u.id],
    })
  }

  return moments.sort((a, b) => a.start - b.start || a.type.localeCompare(b.type))
}

export interface CallDerived {
  priority: Priority
  riskScore: number // 0..100
  dominantEmotion: Emotion | null
  negativeRatio: number
  momentCount: number
  escalationCount: number
  recoveryCount: number
  disagreementCount: number
  abstainCount: number
  conflictCount: number
  avgConfidence: number | null
}

export function priorityScore(
  d: Pick<CallDerived, 'negativeRatio' | 'escalationCount' | 'disagreementCount'>,
  sustained: number,
  abstainRatio = 0,
): number {
  const base =
    40 * Math.min(d.negativeRatio / 0.5, 1) +
    20 * (Math.min(d.escalationCount, 2) / 2) +
    25 * (sustained > 0 ? 1 : 0) +
    15 * (Math.min(d.disagreementCount, 3) / 3)
  const uncertBonus = Math.min(10, Math.round(clamp01(abstainRatio) * 15))
  return Math.min(100, Math.round(base + uncertBonus))
}

export function derive(utterances: Utterance[]): CallDerived {
  const predicted = utterances.filter((u) => u.fused)
  if (predicted.length === 0) {
    return {
      priority: 'low',
      riskScore: 0,
      dominantEmotion: null,
      negativeRatio: 0,
      momentCount: 0,
      escalationCount: 0,
      recoveryCount: 0,
      disagreementCount: 0,
      abstainCount: 0,
      conflictCount: 0,
      avgConfidence: null,
    }
  }
  const moments = detectMoments(utterances)
  const hasCustomer = predicted.some((u) => u.speaker === 'customer')
  const basis = (hasCustomer ? predicted.filter((u) => u.speaker === 'customer') : predicted).filter(usablePrediction)

  const weight = (u: Utterance) => Math.max(u.end - u.start, 0.5)
  const totalW = basis.reduce((a, u) => a + weight(u), 0)
  const negW = basis.filter((u) => isNegative(u.fused!.emotion)).reduce((a, u) => a + weight(u), 0)
  const negativeRatio = totalW > 0 ? negW / totalW : 0

  const tally: Record<Emotion, number> = { neutral: 0, happy: 0, sad: 0, angry: 0 }
  for (const u of basis) tally[u.fused!.emotion] += weight(u)
  const dominantEmotion = basis.length ? (Object.entries(tally).sort((a, b) => b[1] - a[1])[0][0] as Emotion) : null

  const escalationCount = moments.filter((m) => m.type === 'escalation').length
  const recoveryCount = moments.filter((m) => m.type === 'recovery').length
  const conflictCount = predicted.filter(hasModalConflict).length
  const disagreementCount = conflictCount
  const abstainCount = predicted.filter((u) => u.decision === 'ABSTAIN').length
  const sustained = moments.filter((m) => m.type === 'sustained_negative').length
  const avgConfidence = predicted.reduce((a, u) => a + u.fused!.confidence, 0) / predicted.length

  const abstainRatio = abstainCount / predicted.length
  const riskScore = priorityScore({ negativeRatio, escalationCount, disagreementCount }, sustained, abstainRatio)
  const priority: Priority = riskScore >= 50 ? 'high' : riskScore >= 25 ? 'medium' : 'low'

  return {
    priority,
    riskScore,
    dominantEmotion,
    negativeRatio,
    momentCount: moments.length,
    escalationCount,
    recoveryCount,
    disagreementCount,
    abstainCount,
    conflictCount,
    avgConfidence,
  }
}