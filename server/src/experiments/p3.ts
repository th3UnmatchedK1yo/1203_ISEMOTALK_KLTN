import { decisionPolicy, policyCues } from '../../../shared/decisionPolicy'
import { type Utterance, type Speaker } from '../domain'
import { assistedTurns, references, originalTurns } from './metrics'
import type { AnalyzeResult } from '../inference/client'

export function edits(ref: string[], hyp: string[]) {
  let prev = Array.from({ length: hyp.length + 1 }, (_, j) => j)
  for (const word of ref) {
    const row = [prev[0] + 1]
    for (let j = 0; j < hyp.length; j++)
      row.push(Math.min(row[j] + 1, prev[j + 1] + 1, prev[j] + Number(word !== hyp[j])))
    prev = row
  }
  return prev[hyp.length]
}

function stats(ts: Utterance[]) {
  const abstain = ts.filter((t) => t.decision === 'ABSTAIN')
  const sets = abstain.map((t) => new Set(t.conformalSet ?? []))
  return {
    turns: ts.length,
    accepted: ts.filter((t) => t.decision === 'AUTO_ACCEPT').length,
    negativeAccepted: ts.filter(
      (t) => t.decision === 'AUTO_ACCEPT' && ['sad', 'angry'].includes(t.fused?.emotion ?? ''),
    ).length,
    abstain: abstain.length,
    quiet: abstain.filter((t) => decisionPolicy(t).action === 'quiet').length,
    riskReview: abstain.filter((t) => decisionPolicy(t).action === 'risk_review').length,
    nh: sets.filter((s) => s.size === 2 && s.has('neutral') && s.has('happy')).length,
    withNegative: sets.filter((s) => s.has('angry') || s.has('sad')).length,
    conflicts: ts.filter((t) => decisionPolicy(t).conflict).length,
  }
}
export function measure(ts: Utterance[], truth?: boolean) {
  const hints = policyCues(ts)
  const C = hints.filter((h) => h.source === 'text').length,
    D = hints.length
  const D_accepted = hints.filter((h) => h.kind === 'D_accepted').length
  const D_risk_review = hints.filter((h) => h.kind === 'D_risk_review').length
  const check = (n: number) => (truth === undefined ? null : n ? (truth ? 'tp' : 'fp') : truth ? 'fn' : 'tn')
  return {
    unknown: ts.filter((t) => t.speaker === 'unknown').length,
    customer: stats(ts.filter((t) => t.speaker === 'customer')),
    C,
    D,
    added: D - C,
    D_accepted,
    D_risk_review,
    callAccepted: check(C + D_accepted),
    callRiskOnly: check(C + D_risk_review),
    incrementalRisk: C + D_accepted === 0 && D_risk_review > 0 ? check(D_risk_review) : null,
    callC: check(C),
    callD: check(D),
  }
}

export type Sample = {
  cohort: 'tts' | 'upload' | 'datahive'
  turns?: Utterance[]
  result?: AnalyzeResult
  roles: Speaker[]
  script?: string
  truth?: boolean
  clustered: number | null
  clusters?: number[]
}
export function summarizeCall(x: Sample) {
  const ts = x.result ? originalTurns(x.result) : x.turns!
  if (
    !ts.length ||
    x.roles.length !== ts.length ||
    ts.some(
      (t) =>
        !['AUTO_ACCEPT', 'ABSTAIN'].includes(t.decision ?? '') ||
        t.flagged ||
        t.review.decision ||
        t.textEdited,
    )
  )
    throw Error('Invalid original turns')
  const base = ts.map((t) => (x.cohort === 'datahive' ? { ...t, speaker: 'unknown' as const } : t))
  const mapped = base.map((t, i) => ({ ...t, speaker: x.roles[i] }))
  if (x.cohort !== 'tts' && x.truth !== undefined) throw Error('Unexpected real label')
  const res = {
    cohort: x.cohort,
    clustered: x.clustered,
    all: stats(ts),
    baseline: measure(base, x.truth),
    candidate: measure(mapped, x.truth),
  }
  if (x.cohort !== 'tts') return res
  const refs = references(x.script)
  const ref = refs.flatMap((r) => r.words)
  if (!ref.length || typeof x.truth !== 'boolean') throw Error('No script')
  const hyp = ts.flatMap(
    (t) =>
      t.text
        .normalize('NFC')
        .toLocaleLowerCase('vi')
        .match(/[\p{L}\p{N}]+/gu) ?? [],
  )
  const { matched, mapped: proxy } = assistedTurns(base, refs)
  const comparable = proxy.filter((t, i) => t.speaker !== 'unknown' && mapped[i].speaker !== 'unknown')
  // Diagnostic upper bound only. The inferred mapping above never uses these references.
  const pairs = proxy.flatMap((t, i) => {
    const c = x.clusters?.[i]
    if ((c !== 0 && c !== 1) || t.speaker === 'unknown') return []
    return [Number((c === 0) === (t.speaker === 'agent'))]
  })
  const same = pairs.filter(Boolean).length
  return {
    ...res,
    clusterComparable: pairs.length,
    bestPermutationMatches: Math.max(same, pairs.length - same),
    falseCustomer: proxy.filter((t, i) => t.speaker === 'agent' && mapped[i].speaker === 'customer').length,
    missedCustomerAsAgent: proxy.filter((t, i) => t.speaker === 'customer' && mapped[i].speaker === 'agent')
      .length,
    scriptWords: ref.length,
    wordEdits: edits(ref, hyp),
    matched,
    comparable: comparable.length,
    roleAgreements: proxy.filter((t, i) => t.speaker !== 'unknown' && mapped[i].speaker === t.speaker).length,
    assisted: measure(proxy, x.truth),
  }
}
