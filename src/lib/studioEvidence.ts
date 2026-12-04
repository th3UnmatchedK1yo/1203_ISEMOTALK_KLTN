import type { ReviewDraftState } from '@/lib/contract'
import { EMOTIONS, type Emotion, type EmotionProbs, type PredictionDto, type Speaker, type UtteranceDto, type UtteranceReviewPatch } from '@/types/api'

/** Explicit human action, not a new inference. Matches the server's same-label correction rule. */
export function buildEmotionVerdictPatch(
  utterance: Pick<UtteranceDto, 'fused' | 'decision' | 'textEdited'>,
  targetEmotion: Emotion,
  textChangedInDraft = false,
): UtteranceReviewPatch {
  if (utterance.fused?.emotion === targetEmotion && utterance.decision !== 'ABSTAIN' && !utterance.textEdited && !textChangedInDraft) {
    return { decision: 'confirmed' }
  }
  return { decision: 'corrected', emotion: targetEmotion }
}

export type ModalityDistribution =
  | { kind: 'missing' | 'top1_only' | 'invalid' }
  | { kind: 'provided'; probs: EmotionProbs }

/** Defensive presentation check; never normalize, fill missing labels or synthesize probabilities. */
export function getModalityDistribution(prediction: PredictionDto | null | undefined): ModalityDistribution {
  if (!prediction) return { kind: 'missing' }
  const p = prediction.probs
  if (p == null) return { kind: 'top1_only' }
  if (typeof p !== 'object' || Array.isArray(p) || Object.keys(p).length !== EMOTIONS.length ||
      !EMOTIONS.every(e => Object.prototype.hasOwnProperty.call(p, e) && typeof p[e] === 'number' && Number.isFinite(p[e]) && p[e] >= 0 && p[e] <= 1)) {
    return { kind: 'invalid' }
  }
  const values = EMOTIONS.map(e => p[e])
  if (Math.abs(values.reduce((a, b) => a + b, 0) - 1) > 0.001 ||
      !EMOTIONS.includes(prediction.emotion) || !Number.isFinite(prediction.confidence) ||
      prediction.confidence < 0 || prediction.confidence > 1 ||
      Math.abs(p[prediction.emotion] - prediction.confidence) > 0.001 ||
      p[prediction.emotion] + 1e-8 < Math.max(...values)) {
    return { kind: 'invalid' }
  }
  return { kind: 'provided', probs: p }
}

export function unitMetric(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null
}

/** Only original evidence can justify a claim that the original text was empty. */
export function lexicalUnavailableLabel(u: Pick<UtteranceDto, 'originalText'>): string {
  return u.originalText !== null && u.originalText.trim() === ''
    ? 'Không có dự đoán văn bản · văn bản gốc trống'
    : 'Không có dự đoán văn bản'
}

/** Separate uncommitted editor from the saved/projection draft. Parent owns this state. */
export interface StudioInlineEdit {
  utteranceId: string
  baseText: string
  baseSpeaker: Speaker
  text: string
  speaker: Speaker
}

export function beginInlineEdit(u: Pick<UtteranceDto, 'id' | 'text' | 'speaker'>): StudioInlineEdit {
  return { utteranceId: u.id, baseText: u.text, baseSpeaker: u.speaker, text: u.text, speaker: u.speaker }
}

export function hasInlineEditChanges(edit: StudioInlineEdit | null): boolean {
  return edit !== null && (edit.text !== edit.baseText || edit.speaker !== edit.baseSpeaker)
}

export type InlineEditResult = { ok: true; patch: UtteranceReviewPatch } | { ok: false; message: string }

/** Builds an explicit patch from a staged editor; backend/draft helpers remain authoritative. */
export function buildInlineEditPatch(
  u: Pick<UtteranceDto, 'id' | 'text' | 'speaker'>,
  edit: StudioInlineEdit,
  hasAudio: boolean,
  snapshotText: string = u.text,
): InlineEditResult {
  if (u.id !== edit.utteranceId || u.text !== edit.baseText || u.speaker !== edit.baseSpeaker) {
    return { ok: false, message: 'Lượt thoại đã thay đổi trong lúc sửa. Hãy giữ nội dung cần thiết rồi mở lại trình sửa.' }
  }
  if (edit.text.length > 4000) return { ok: false, message: 'Nội dung lượt thoại tối đa 4.000 ký tự.' }
  if (edit.speaker !== 'agent' && edit.speaker !== 'customer' && edit.speaker !== 'unknown') {
    return { ok: false, message: 'Vai người nói không hợp lệ.' }
  }
  const text = edit.text.trim()
  const patch: UtteranceReviewPatch = {}
  if (text !== u.text.trim()) {
    // The backend validates against the pinned saved text, not intermediate draft text.
    if (!text && snapshotText && !hasAudio) return { ok: false, message: 'Không thể xóa trống nội dung khi cuộc gọi không có tệp âm thanh.' }
    patch.text = text
  }
  if (edit.speaker !== u.speaker) patch.speaker = edit.speaker
  return { ok: true, patch }
}

export const TRANSCRIPT_PAGE_SIZE = 50

export function transcriptPageForSelection(items: ReadonlyArray<Pick<UtteranceDto, 'id'>>, selectedId: string | null): number | null {
  if (!selectedId) return null
  const idx = items.findIndex(u => u.id === selectedId)
  return idx < 0 ? null : Math.floor(idx / TRANSCRIPT_PAGE_SIZE)
}

/** Bounded pages; a staged edit is pinned separately if filters or navigation hide it. */
export function getTranscriptWindow<T extends Pick<UtteranceDto, 'id'>>(
  items: readonly T[], allItems: readonly T[], page: number, editingId: string | null,
): { page: number; pageCount: number; items: T[]; pinnedEdit: T | null } {
  const pageCount = Math.max(1, Math.ceil(items.length / TRANSCRIPT_PAGE_SIZE))
  const safePage = Math.min(pageCount - 1, Math.max(0, Number.isFinite(page) ? Math.trunc(page) : 0))
  const visible = items.slice(safePage * TRANSCRIPT_PAGE_SIZE, (safePage + 1) * TRANSCRIPT_PAGE_SIZE)
  const pinnedEdit = editingId && !visible.some(u => u.id === editingId) ? allItems.find(u => u.id === editingId) ?? null : null
  return { page: safePage, pageCount, items: visible, pinnedEdit }
}

/** Parent must pass raw note text, not the trimmed request projection, to the textarea. */
export function getStudioNoteInput(utterance: Pick<UtteranceDto, 'id' | 'review'> | null, draft: Pick<ReviewDraftState, 'utterances'>): string {
  return utterance ? draft.utterances[utterance.id]?.note ?? utterance.review.note : ''
}
