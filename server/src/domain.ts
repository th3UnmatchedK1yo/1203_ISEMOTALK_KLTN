import { scoreParts } from '../../shared/workflow'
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
export type Priority = 'low' | 'medium' | 'high' | 'unscored'
export type ReviewStatus = 'unreviewed' | 'in_progress' | 'reviewed'
export type ProcessingStatus = 'queued' | 'processing' | 'ready' | 'failed'
export type Provenance = 'mock' | 'real' | 'imported'
export type CallSource = 'upload' | 'transcript_import' | 'results_import'
export type SpeakerSource = 'channel' | 'model' | 'provided' | 'mock' | 'unassigned'

export type Decision = 'AUTO_ACCEPT' | 'ABSTAIN'
export const OP_STATUSES = ['unassessed', 'compliant', 'minor_issue', 'violation', 'inconclusive'] as const
export type OpStatus = (typeof OP_STATUSES)[number]
export const EMO_STATUSES = ['unassessed', 'confirmed_calm', 'customer_frustrated', 'escalated_risk', 'inconclusive'] as const
export type EmoStatus = (typeof EMO_STATUSES)[number]

export type StageKey = 'validate' | 'transcribe' | 'diarize' | 'emotion' | 'finalize'
export const STAGE_ORDER: StageKey[] = ['validate', 'transcribe', 'diarize', 'emotion', 'finalize']
export type StageState = 'pending' | 'running' | 'done' | 'skipped' | 'failed'
export interface StageEntry {
  stage: StageKey
  state: StageState
  startedAt?: string
  endedAt?: string
  /** Measured in the inference process, absent for legacy responses and skipped stages. */
  inferenceMs?: number
  workerJobId?: string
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
  spokenSeconds?: number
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
    if (conflictAlert ?? (jsdCrossModal! > conflictThreshold)) return 'conflict'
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
  if (u.jsdCrossModal != null) return u.jsdCrossModal > 0.25
  return !isV2(u) && u.agreement === 'conflict' && Math.max(u.acoustic.confidence, u.lexical.confidence) >= CONF_STRONG
}

export function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n))
}

const CONF_STRONG = 0.6
const CONF_RECOVERY = 0.5
const CONF_HIGH = 0.85
// Provisional review policy. Never infer call priority from a minority of labelled speech.
export const MIN_CUSTOMER_COVERAGE = 0.5
const SUSTAINED_MIN_SECONDS = 20
// A brief pause can separate two customer turns. Silence never adds speech time.
export const MAX_NEGATIVE_GAP_SECONDS = 3

type Interval = Pick<Utterance, 'start' | 'end'>
function validInterval(u: Interval) {
  return Number.isFinite(u.start) && Number.isFinite(u.end) && u.start >= 0 && u.end > u.start
}

/** Union of intervals ordered by start. Overlaps, including nested spans, count once. */
function spokenSeconds(ordered: Interval[]): number {
  let right = 0
  let seconds = 0
  for (const u of ordered) {
    seconds += Math.max(0, u.end - Math.max(u.start, right))
    right = Math.max(right, u.end)
  }
  return seconds
}

function durationStats(ordered: Utterance[], label: (u: Utterance) => Emotion | null) {
  const labelled = ordered.filter(u => validInterval(u) && label(u) != null)
  const seconds = spokenSeconds(labelled)
  const negativeSeconds = spokenSeconds(labelled.filter(u => isNegative(label(u))))
  return { seconds, negativeSeconds, ratio: seconds > 0 ? Math.min(1, negativeSeconds / seconds) : null }
}

const modelLabel = (u: Utterance) => usablePrediction(u) ? u.fused!.emotion : null
export function negativeDurations(utterances: Utterance[]) {
  const ordered = [...utterances].sort((a,b) => a.start - b.start)
  const customer = ordered.filter(u => u.speaker === 'customer')
  return {
    modelCustomer: durationStats(customer, modelLabel),
    finalCustomer: durationStats(customer, finalEmotion),
    modelAll: durationStats(ordered, modelLabel),
  }
}

const fmtClock = (s: number): string => {
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
}

export function detectMoments(utterances: Utterance[]): Moment[] {
  const moments: Moment[] = []
  const ordered = [...utterances].sort((a, b) => a.start - b.start)
  const arc = ordered.filter(u => u.speaker === 'customer')
  const subject = 'Khách hàng'

  for (let i = 1; i < arc.length; i++) {
    const prev = arc[i - 1]
    const cur = arc[i]
    if (!usablePrediction(prev) || !usablePrediction(cur) || !validInterval(prev) || !validInterval(cur)) continue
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

  let run: Utterance[] = []
  let runEnd = 0
  function flush(splitByGap = false) {
    if (run.length === 0) return
    const seconds = spokenSeconds(run)
    if (seconds >= SUSTAINED_MIN_SECONDS) {
      // A shortened prefix must not inherit a review of a longer, pre-upgrade span.
      const id = 'sustained_negative:' + run[0].id + (splitByGap ? ':' + run[run.length - 1].id : '')
      moments.push({
        id, type: 'sustained_negative', start: run[0].start, end: runEnd,
        emotion: run.some(u => u.fused!.emotion === 'angry') ? 'angry' : 'sad',
        fromEmotion: null,
        spokenSeconds: seconds,
        description: `Khách hàng có ${run.length} lượt tiêu cực, tổng thời gian nói ${Number(seconds.toFixed(2))} giây trong khoảng ${fmtClock(run[0].start)}–${fmtClock(runEnd)}.`,
        utteranceIds: run.map(u => u.id),
      })
    }
    run = []
    runEnd = 0
  }
  for (const u of arc) {
    if (!validInterval(u) || !isNegative(modelLabel(u))) { flush(); continue }
    if (run.length && u.start - runEnd > MAX_NEGATIVE_GAP_SECONDS) flush(true)
    run.push(u)
    runEnd = Math.max(runEnd, u.end)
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
  riskScore: number | null // 0..85, null if insufficient customer coverage
  dominantEmotion: Emotion | null
  negativeRatio: number | null
  customerModelSeconds: number
  customerSpeechSeconds: number
  customerCoverage: number | null
  momentCount: number
  escalationCount: number
  recoveryCount: number
  disagreementCount: number
  abstainCount: number
  conflictCount: number
  avgConfidence: number | null
}

// Original business weights and thresholds. No bonus for model uncertainty.
export function priorityScore(negativeRatio: number | null, escalations: number, sustained: boolean): number | null {
  return scoreParts(negativeRatio, escalations, sustained)?.reduce((a,b)=>a+b,0) ?? null
}

export function derive(utterances: Utterance[]): CallDerived {
  const predicted = utterances.filter(u => u.fused)
  const moments = detectMoments(utterances)
  const customer = utterances.filter(u => u.speaker === 'customer' && validInterval(u))
    .sort((a,b) => a.start - b.start)
  const customerSpeechSeconds = spokenSeconds(customer)
  const basis = customer.filter(usablePrediction)
  const { seconds: customerModelSeconds, ratio: negativeRatio } = durationStats(basis, modelLabel)
  const customerCoverage = customerSpeechSeconds > 0 ? Math.min(1, customerModelSeconds / customerSpeechSeconds) : null
  // Compare speech time by class, avoiding double-counting repeated overlapping spans.
  const tallies = EMOTIONS.map(emotion => ({emotion, seconds:spokenSeconds(basis.filter(u => u.fused!.emotion === emotion))}))
  const dominantEmotion = basis.length ? tallies.sort((a,b) => b.seconds - a.seconds)[0].emotion : null
  const escalationCount = moments.filter(m => m.type === 'escalation').length
  const recoveryCount = moments.filter(m => m.type === 'recovery').length
  const conflictCount = utterances.filter(hasModalConflict).length
  const abstainCount = utterances.filter(u => u.decision === 'ABSTAIN').length
  const avgConfidence = predicted.length ? predicted.reduce((a,u) => a + u.fused!.confidence, 0) / predicted.length : null
  const riskScore = customerCoverage == null || customerCoverage < MIN_CUSTOMER_COVERAGE ? null : priorityScore(negativeRatio, escalationCount, moments.some(m => m.type === 'sustained_negative'))
  const priority: Priority = riskScore == null ? 'unscored' : riskScore >= 50 ? 'high' : riskScore >= 25 ? 'medium' : 'low'
  return { priority, riskScore, dominantEmotion, negativeRatio, customerModelSeconds, customerSpeechSeconds, customerCoverage, momentCount: moments.length,
    escalationCount, recoveryCount, disagreementCount: conflictCount, abstainCount, conflictCount, avgConfidence }
}
