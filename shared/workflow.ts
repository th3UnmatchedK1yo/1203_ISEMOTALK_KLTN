import { listenReason, type ReviewTurn } from './reviewSignals'
// Versioned, neutral call-centre rubric. A transcript hit only asks someone to listen.
export const STEPS = [
  ['open', 'Chào hỏi và giới thiệu'],
  ['need', 'Xác nhận nhu cầu của khách'],
  ['solution', 'Giải thích hướng xử lý'],
  ['closing', 'Xác nhận kết quả hoặc bước tiếp theo'],
] as const
export const choices = {
  pass: 'Đạt',
  miss: 'Chưa đạt',
  na: 'Không áp dụng',
  unclear: 'Chưa đủ căn cứ',
} as const
export const outcomes = {
  resolved: 'Đã giải quyết',
  pending: 'Đang xử lý',
  unresolved: 'Chưa giải quyết',
  unclear: 'Chưa xác minh',
} as const
export type Criterion = {
  key: (typeof STEPS)[number][0]
  result: '' | keyof typeof choices
  evidence: string
  note: string
}
export type Sheet = {
  schema: 1
  issue: string
  response: string
  outcome: '' | keyof typeof outcomes
  evidence: string
  items: Criterion[]
  limit: string
  coaching: string
  needsReview: boolean
}
export function blankSheet(): Sheet {
  return {
    schema: 1,
    issue: '',
    response: '',
    outcome: '',
    evidence: '',
    items: STEPS.map(([key]) => ({ key, result: '', evidence: '', note: '' })),
    limit: '',
    coaching: '',
    needsReview: false,
  }
}
export function cleanSheet(s: Sheet): Sheet {
  return {
    ...s,
    issue: s.issue.trim(),
    response: s.response.trim(),
    limit: s.limit.trim(),
    coaching: s.coaching.trim(),
    items: s.items.map((a) => ({ ...a, note: a.note.trim() })),
  }
}
type Turn = { id: string; speaker: string; start: number; end: number; text: string }
export function badReference(s: Sheet, turns: Pick<Turn, 'id'>[]) {
  const ids = new Set(turns.map((u) => u.id))
  return [s.evidence, ...s.items.map((a) => a.evidence)].some((id) => !!id && !ids.has(id))
}
export function validateSheet(
  s: Sheet,
  op: string,
  emo: string,
  turns: (Pick<Turn, 'id' | 'speaker'> & { flagged?: boolean })[],
): string | null {
  if (s.needsReview) return 'Dữ liệu đã thay đổi. Hãy đối chiếu và xác nhận lại phiếu.'
  if (!s.issue.trim() || !s.response.trim() || !s.outcome)
    return 'Ghi vấn đề, cách xử lý và tình trạng cuối cuộc gọi.'
  if (badReference(s, turns)) return 'Lượt dẫn chứng không thuộc cuộc gọi này.'
  if (!s.evidence) return 'Chọn đoạn làm căn cứ cho kết quả.'
  if (s.items.length !== STEPS.length || s.items.some((x, i) => x.key !== STEPS[i][0] || !x.result))
    return 'Đánh giá đủ bốn tiêu chí, kể cả khi chưa đủ căn cứ.'
  for (const [i, a] of s.items.entries()) {
    if (a.result === 'miss' && (!a.evidence || !a.note.trim()))
      return 'Cần dẫn chứng và lý do cho mục “' + STEPS[i][1] + '”.'
  }
  if (op === 'unassessed' || emo === 'unassessed') return 'Chọn kết luận về quy trình và cảm xúc khách hàng.'
  if (op !== 'inconclusive' && !turns.some((u) => u.speaker === 'agent'))
    return 'Gán vai nhân viên hoặc chọn chưa đủ căn cứ cho quy trình.'
  if (emo !== 'inconclusive' && !turns.some((u) => u.speaker === 'customer'))
    return 'Gán vai khách hàng hoặc chọn chưa đủ căn cứ cho cảm xúc.'
  if (
    (op === 'inconclusive' || emo === 'inconclusive' || s.items.some((i) => i.result === 'unclear')) &&
    !s.limit.trim()
  )
    return 'Ghi rõ điều chưa thể xác minh.'
  const missed = s.items.some((a) => a.result === 'miss')
  if (
    op === 'violation' &&
    !s.items.some((a) => a.result === 'miss' && turns.some((u) => u.id === a.evidence && u.flagged))
  )
    return 'Gắn cờ đoạn dẫn của mục vi phạm.'
  if (emo === 'escalated_risk' && !turns.some((u) => u.flagged && u.speaker === 'customer'))
    return 'Gắn cờ lượt của khách thể hiện rủi ro leo thang.'
  if (
    op === 'compliant' &&
    (missed || !s.items.some((a) => a.result === 'pass') || s.items.some((a) => a.result === 'unclear'))
  )
    return 'Kết luận đạt cần có tiêu chí đạt và không còn mục chưa đạt hoặc chưa rõ.'
  if ((op === 'violation' || op === 'minor_issue') && !missed)
    return 'Chọn tiêu chí chưa đạt và dẫn chứng trước khi kết luận lỗi.'
  return null
}
export type Cue = {
  id: string
  start: number
  end: number
  reason: string
  source: 'text' | 'emotion' | 'flag'
  reviewOnly?: boolean
}
function transcriptCue(speaker: string, phrase: string) {
  if (speaker === 'agent') {
    // A time-bound next step is worth checking even in a calm call.
    const followUp = /(?:^| )sẽ (?:được )?(?:giao|gọi lại|liên hệ lại|phản hồi|gửi|hoàn tiền|xử lý)(?: |$)/u
    const deadline =
      /(?:^| )(?:trong|trước|lúc|sau) (?:vòng )?\d+ (?:phút|giờ|ngày|tiếng|hôm)|(?:^| )(?:hôm nay|ngày mai|sáng mai|chiều mai)(?: |$)/u
    if (
      followUp.test(phrase) &&
      deadline.test(phrase) &&
      !/(?:không|chưa) (?:chắc |hứa |cam kết )?sẽ /u.test(phrase)
    )
      return 'Kiểm tra thời hạn nhân viên đã nêu'
    return null
  }
  if (speaker !== 'customer') return null
  // Remove only the denied request. Preserve a later complaint and unresolved non-receipt.
  phrase = phrase.replace(
    /(?:^| )(?:không|chưa|chẳng) (?:hề |có |còn )?(?:(?:muốn|cần|yêu cầu|đề nghị|đòi) )?(?:được )?(?:khiếu nại|gặp (?:quản lý|trưởng phòng|cấp trên)|chuyển (?:máy )?(?:cho |gặp )?(?:quản lý|cấp trên)|hoàn tiền)(?= |$)/gu,
    (span) => (/(?:chưa|không) (?:được |có )?hoàn tiền$/u.test(span) ? span : ' '),
  )
  phrase = phrase.replace(/(?:^| )(?:không|chưa|chẳng) (?:hề )?(?:bị )?trừ tiền hai lần(?= |$)/gu, ' ')
  if (/gặp (quản lý|trưởng|cấp trên)|chuyển (máy )?(cho |gặp )?(quản lý|cấp trên)/u.test(phrase))
    return 'Đề nghị gặp quản lý'
  if (
    /gọi (?:đến |cho bên (?:anh|chị|em|bạn) |lại )?(?:lần thứ (?:hai|ba|bốn|năm|sáu|bảy|tám|chín|mười|[2-9]|[1-9]\d+)|(?:nhiều|mấy|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười|[2-9]|[1-9]\d+) lần)(?: |$)/u.test(
      phrase,
    ) &&
    !/(?:không|chưa) (?:hề )?gọi /u.test(phrase)
  )
    return 'Khách nhắc đến việc gọi nhiều lần'
  if (
    /(?:^| )(?:chờ|đợi) (?:nhiều|hai|ba|bốn|năm|[2-9]|[1-9]\d+) lần(?: |$)/u.test(phrase) &&
    !/(?:chưa|không) (?:phải )?(?:chờ|đợi) /u.test(phrase)
  )
    return 'Khách nhắc đến việc chờ nhiều lần'
  if (/(?:^| )(?:khiếu nại|hoàn tiền|trừ tiền hai lần)(?: |$)/u.test(phrase))
    return 'Khiếu nại hoặc yêu cầu kiểm tra'
  if (/chưa (được )?(giải quyết|xử lý|nhận)|vẫn (bị|chưa|bắt chờ|phải chờ)|chưa xong/u.test(phrase))
    return 'Có thể còn vướng mắc'
  return null
}
export function collectCues(
  turns: (Turn & ReviewTurn & { flagged?: boolean })[],
  moments: { type: string; utteranceIds: string[] }[],
  includeUnassigned = false,
  withPrompts = false,
): Cue[] {
  const hints = new Map<string, string>()
  for (const m of moments) {
    if (m.type === 'sustained_negative') hints.set(m.utteranceIds[0], 'Chuỗi cảm xúc tiêu cực')
    if (m.type === 'escalation') hints.set(m.utteranceIds[m.utteranceIds.length - 1], 'Cảm xúc chuyển xấu')
  }
  const result: Cue[] = []
  let prev: ReviewTurn | undefined
  let lastPrompt = -Infinity
  for (const u of turns) {
    if (!Number.isFinite(u.start) || !Number.isFinite(u.end) || u.end <= u.start || u.start < 0) continue
    const phrase = u.text
      .toLocaleLowerCase('vi')
      .normalize('NFC')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
    // Unknown roles may expose a phrase to check, never a speaker-specific finding.
    const hit =
      includeUnassigned && u.speaker === 'unknown'
        ? transcriptCue('customer', phrase) || transcriptCue('agent', phrase)
          ? 'Từ khóa cần nghe lại · chưa xác định người nói'
          : null
        : transcriptCue(u.speaker, phrase)
    const extra = withPrompts && u.start - lastPrompt >= 20 ? listenReason(u, prev) : null
    if (u.speaker === 'customer') prev = u
    const reason = u.flagged ? 'QA đã đánh dấu' : hit || (u.speaker === 'customer' && hints.get(u.id))
    if (!reason && extra) {
      result.push({
        id: u.id,
        start: u.start,
        end: u.end,
        reason: extra,
        source: 'emotion',
        reviewOnly: true,
      })
      lastPrompt = u.start
    }
    if (reason)
      result.push({
        id: u.id,
        start: u.start,
        end: u.end,
        reason,
        source: u.flagged ? 'flag' : hit ? 'text' : 'emotion',
      })
  }
  return result.sort((a, b) => a.start - b.start)
}
export function clipPlan(cues: Cue[], duration: number, pad = 1) {
  const list: { start: number; end: number; ids: string[] }[] = []
  for (const c of [...cues].sort((a, b) => a.start - b.start)) {
    const start = Math.max(c.start - pad, 0),
      end = Math.min(c.end + pad, duration)
    if (!(end > start)) continue
    const last = list[list.length - 1]
    if (last && start <= last.end) {
      last.end = Math.max(last.end, end)
      last.ids.push(c.id)
    } else list.push({ start, end, ids: [c.id] })
  }
  return list
}
export function clock(s: number) {
  const n = Math.max(0, Math.floor(s))
  return String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0')
}
export function scoreParts(ratio: number | null, escalations: number, sustained: boolean) {
  if (ratio == null) return null
  return [
    Math.round(40 * Math.min(ratio / 0.5, 1)),
    Math.min(escalations, 2) * 10,
    sustained ? 25 : 0,
  ] as const
}

// Safe for the abbreviated export. Identifiers and time stamps still require access control.
export function decisionRecord(c: {
  id: string
  version: number
  reviewedAt: string | null
  provenance: string | null
  opStatus: string
  emoStatus: string
  reviewStatus: string
  sheet?: Sheet | null
  utterances: Pick<Turn, 'id' | 'start' | 'end'>[]
  followUp?: { due: string; outcome: string } | null
}) {
  if (!c.sheet || c.sheet.needsReview || c.reviewStatus !== 'reviewed') return null
  // No free text, actor, phone number, voice, transcript or names from the call.
  function times(id: string) {
    const u = c.utterances.find((u) => u.id === id)
    return u ? { id, start: u.start, end: u.end } : null
  }
  return {
    schema: 'isemotalk.qa.v1',
    callId: c.id,
    version: c.version,
    reviewedAt: c.reviewedAt,
    provenance: c.provenance,
    op: c.opStatus,
    emo: c.emoStatus,
    outcome: c.sheet.outcome,
    evidence: times(c.sheet.evidence),
    items: c.sheet.items.map(({ key, result, evidence }) => ({ key, result, evidence: times(evidence) })),
    followUp: c.followUp ? { due: c.followUp.due, closed: !!c.followUp.outcome } : null,
  }
}
