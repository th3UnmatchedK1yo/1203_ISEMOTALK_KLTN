// Contract v2 DTOs matching the audited Express + SQLite + FastAPI Phase 1 backend.
// Legacy UI pages temporarily continue importing from '@/types' until Packages 2B-2D complete.

export const EMOTIONS = ['neutral', 'happy', 'sad', 'angry'] as const
export type Emotion = (typeof EMOTIONS)[number]
export type EmotionProbs = Record<Emotion, number>
export type EmotionCounts = Record<Emotion, number>

export type Speaker = 'agent' | 'customer' | 'unknown'
export type Agreement = 'high' | 'partial' | 'conflict'
export type Priority = 'low' | 'medium' | 'high' | 'unscored'
export type ReviewStatus = 'unreviewed' | 'in_progress' | 'reviewed'
export type ProcessingStatus = 'queued' | 'processing' | 'ready' | 'failed'
export type Provenance = 'mock' | 'real' | 'imported'
export type CallSource = 'upload' | 'transcript_import' | 'results_import'
export type SpeakerSource = 'channel' | 'model' | 'provided' | 'mock' | 'unassigned'
export type MetadataStatus = 'mock' | 'complete' | 'incomplete'
export type Decision = 'AUTO_ACCEPT' | 'ABSTAIN'

export const OP_STATUSES = ['unassessed', 'compliant', 'minor_issue', 'violation', 'inconclusive'] as const
export type OpStatus = (typeof OP_STATUSES)[number]

export const EMO_STATUSES = ['unassessed', 'confirmed_calm', 'customer_frustrated', 'escalated_risk', 'inconclusive'] as const
export type EmoStatus = (typeof EMO_STATUSES)[number]

export type StageKey = 'validate' | 'transcribe' | 'diarize' | 'emotion' | 'finalize'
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

export interface PredictionDto {
  emotion: Emotion
  confidence: number // 0..1
  probs?: EmotionProbs
}

export interface ReviewStateDto {
  decision: 'confirmed' | 'corrected' | null
  emotion: Emotion | null
  note: string
}

export interface UtteranceDto {
  roleHint?: 'agent' | 'customer'
  id: string
  idx: number
  speaker: Speaker
  originalSpeaker: Speaker | null
  text: string
  originalText: string | null
  start: number // seconds
  end: number // seconds
  acoustic: PredictionDto | null
  lexical: PredictionDto | null
  fused: PredictionDto | null
  agreement: Agreement | null
  /** Convex text branch weight beta in RA-ALSER v2.2 (NOT emotion contribution share). */
  gateBeta: number | null
  /** Base-2 Jensen-Shannon divergence in [0, 1] between acoustic and lexical distributions. */
  jsdCrossModal: number | null
  jsdBasis: string | null
  asrConf: number | null
  reliabilityScore: number | null
  /** null = unavailable/not supplied; [] = empty conformal set (ABSTAIN); length >= 2 = ambiguous (ABSTAIN). */
  conformalSet: Emotion[] | null
  decision: Decision | null
  abstainReason: string | null
  /** null = unknown/not supplied; false = no alert (including audio-only, where JSD is null); true = conflict alert. */
  conflictAlert: boolean | null
  metadataStatus: MetadataStatus | null
  review: ReviewStateDto
  flagged: boolean
  textEdited: boolean
  speakerEdited: boolean
}

export type MomentType =
  | 'escalation'
  | 'recovery'
  | 'sustained_negative'
  | 'modality_disagreement'
  | 'high_confidence_change'

export interface MomentDto {
  id: string
  type: MomentType
  start: number // seconds
  end: number // seconds
  emotion: Emotion | null
  fromEmotion: Emotion | null
  description: string
  utteranceIds: string[]
  spokenSeconds?: number
  relevance: boolean | null
  note: string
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

/** Exact list item DTO returned by GET /api/calls (does not fabricate channels/peaks/stageLog). */
export interface CallListItem {
  hasSheet?:boolean
  hasCustomer?:boolean
  followUp?: import('../../shared/qaCompletion').FollowUp | null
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
  /** Heuristic triage score (0..85). null = insufficient customer data or uncomputed. */
  riskScore: number | null
  customerCoverage?: number | null
  dominantEmotion: Emotion | null
  /** null when no usable concluded customer predictions exist (must render as N/A, not 0%). */
  negativeRatio: number | null
  momentCount: number
  disagreementCount: number
  abstainCount: number
  conflictCount: number
  pendingLabelCount?: number
  unreviewedAbstainCount: number
  reviewStatus: ReviewStatus
  opStatus: OpStatus
  emoStatus: EmoStatus
  hasAudio: boolean
  utteranceCount: number
  reviewedCount: number
  updatedAt: string
}

export interface CallDetail extends CallListItem {
  sheet?:import('../../shared/workflow').Sheet|null
  negativeDurations?: Record<'modelCustomer' | 'finalCustomer' | 'modelAll', {
    seconds: number; negativeSeconds: number; ratio: number | null
  }>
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
  utterances: UtteranceDto[]
  moments: MomentDto[]
  auditLogs: AuditLogEntry[]
}

export interface CallListQuery {
  search?: string
  priority?: Priority
  review?: ReviewStatus
  status?: ProcessingStatus
  provenance?: Provenance
  source?: CallSource
  opStatus?: OpStatus
  emoStatus?: EmoStatus
  attention?: boolean
  labels?: boolean
  followUp?: boolean
  abstain?: boolean
  conflict?: boolean
  sort?: 'date' | 'pending' | 'due' | 'title' | 'duration' | 'negative' | 'moments' | 'risk' | 'abstain' | 'conflict' | 'priority' | 'review' | 'status'
  dir?: 'asc' | 'desc'
  page?: number
  pageSize?: number
}

export interface CallListResponse {
  items: CallListItem[]
  total: number
  page: number
  pageSize: number
  counts: {
    total: number
    attention: number
    processing: number
    failed: number
    needsUncertaintyReview: number
  }
}

export interface UtteranceReviewPatch {
  decision?: 'confirmed' | 'corrected' | null
  emotion?: Emotion | null
  note?: string
  flagged?: boolean
  text?: string
  speaker?: Speaker
}

export interface MomentReviewPatch {
  relevance: boolean | null
  note?: string
}

export interface ReviewRequestBody {
  sheet?:import('../../shared/workflow').Sheet
  baseVersion: number
  actor?: string
  utterances?: Record<string, UtteranceReviewPatch>
  moments?: Record<string, MomentReviewPatch>
  opStatus?: OpStatus
  emoStatus?: EmoStatus
  followUp?: import('../../shared/qaCompletion').FollowUp | null
  overallNote?: string
  complete?: boolean
}

export interface SwapSpeakersRequestBody {
  baseVersion: number
  actor?: string
}

export interface ComponentHealth {
  adapter: string
  ready: boolean
  mock: boolean
  verified?: boolean
  detail: string
}

export interface InferenceReachableHealth {
  reachable: true
  status: 'ok' | 'degraded'
  mode: 'mock' | 'real' | 'mixed'
  device: string
  ffmpeg: boolean
  contractVersion?: string
  components: {
    asr: ComponentHealth
    diarization: ComponentHealth
    ser: ComponentHealth
  }
}

export interface InferenceUnreachableHealth {
  reachable: false
  error: string
}

export interface SystemStatusResponse {
  api: 'ok'
  inference: InferenceReachableHealth | InferenceUnreachableHealth
}

export interface AnalyticsFilter {
  provenance?: Provenance
  from?: string
  to?: string
}

export interface AnalyticsAttentionItem {
  pendingLabelCount: number
  id: string
  title: string
  agentName: string
  callDate: string
  priority: Priority
  riskScore: number | null
  dominantEmotion: Emotion | null
  negativeRatio: number | null
  momentCount: number
  abstainCount: number
  unreviewedAbstainCount: number
  unreviewedEditedCount: number
  conflictCount: number
  provenance: Provenance | null
}

export interface AnalyticsResponse {
  workflow?:{complete:number;legacy:number;byOutcome:Record<string,number>;items:{key:string;pass:number;miss:number;na:number;unclear:number}[]}
  filter: AnalyticsFilter
  totals: { calls: number; utterances: number; durationSeconds: number }
  status: { ready: number; processing: number; failed: number }
  provenance: { mock: number; real: number; imported: number; unknown: number }
  inconsistentReviewed: number
  review: { unreviewed: number; in_progress: number; reviewed: number; completionRate: number }
  priority: Record<Priority, number>
  modelCustomerEmotion: EmotionCounts
  customerEmotion: EmotionCounts
  humanCustomerEmotion: EmotionCounts
  finalCustomerNegativeRatio: number | null
  usableCustomerUtterances: number
  customerCoverage?: { unknown: number; customer: number; abstained: number; pending: number }
  selective: {
    totalPredicted: number
    decisionKnown: number
    decisionUnknown: number
    autoAccept: number
    abstain: number
    emptyConformal: number
    resolvedAbstain: number
    unreviewedAbstain: number
    unreviewedEdited: number
    abstainRate: number | null
    autoAcceptRate: number | null
    comparableAccepted: number
    acceptedMismatches: number
    reviewedAcceptedMismatchRate: number | null
  }
  assessments: {
    opStatus: Record<OpStatus, number>
    emoStatus: Record<EmoStatus, number>
    opVsEmoMatrix: Array<{ opStatus: OpStatus; emoStatus: EmoStatus; count: number }>
  }
  modelQuality: {
    reviewed: number
    confirmed: number
    corrected: number
    /** Legacy alias for confirmationRate; not unbiased accuracy. */
    agreementRate: number | null
    confirmationRate: number | null
    comparableReviewed: number
    labelMatchRate: number | null
    labelMatches: number
    editedInputReviews: number
    byPredicted: Array<{ emotion: Emotion; confirmed: number; corrected: number }>
    topCorrections: Array<{ from: Emotion; to: Emotion; count: number }>
  }
  moments: {
    byType: Record<MomentType, number>
    relevance: { relevant: number; notRelevant: number; undecided: number }
  }
  modality: {
    utterancesWithBoth: number
    conflicts: number
    conflictRate: number | null
    assessed: number
    jsdConflictRate: number | null
    jsdAssessed: number
    jsdConflicts: number
    legacyAssessed: number
    legacyConflicts: number
    unknown: number
  }
  daily: Array<{ date: string; calls: number; highPriority: number }>
  attentionTotal: number
  attention: AnalyticsAttentionItem[]
  labelQueueTotal: number
  labelQueue: AnalyticsAttentionItem[]
  recentAuditLogs: AuditLogEntry[]
}
