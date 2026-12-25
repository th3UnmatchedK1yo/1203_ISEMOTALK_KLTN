/** Applies only to the call-level decision. Utterance labels have their own lifecycle. */
export function assessmentBlock(op: string, emo: string, hasFlaggedEvidence: boolean) {
  const missing = []
  if (!op || op === 'unassessed') missing.push('OP')
  if (!emo || emo === 'unassessed') missing.push('EMO')
  if (missing.length) return {
    code: 'incomplete_assessment', message: `Hãy đánh giá ${missing.join(' và ')} trước khi hoàn tất cuộc gọi.`,
  }
  if ((op === 'violation' || emo === 'escalated_risk') && !hasFlaggedEvidence) return {
    code: 'missing_evidence', message: 'Hãy gắn cờ ít nhất một lượt thoại làm căn cứ cho vi phạm hoặc rủi ro leo thang.',
  }
  return null
}

/** A note for the QA team. No message or account assignment is sent. */
export interface FollowUp {
  owner: string
  action: string
  due: string
  outcome: string
}
export function normalizeFollowUp(value?: FollowUp | null): FollowUp | null {
  if (!value) return null
  const f = { owner: value.owner.trim(), action: value.action.trim(), due: value.due, outcome: value.outcome.trim() }
  return Object.values(f).some(Boolean) ? f : null
}
