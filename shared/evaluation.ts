import { z } from 'zod'

export const conditions = ['clean', 'phone', 'noise20', 'noise10', 'noise5', 'quiet', 'mp3'] as const
export type Condition = (typeof conditions)[number]
export const conditionNames: Record<Condition, string> = {
  clean: 'Gốc',
  phone: 'Thoại 8 kHz',
  noise20: 'Nhiễu 20 dB',
  noise10: 'Nhiễu 10 dB',
  noise5: 'Nhiễu 5 dB',
  quiet: 'Giảm 12 dB',
  mp3: 'MP3 32 kb/s',
}
const count = z.number().int().min(0)
const ratio = z.number().min(0).max(1).nullable()
const matrix = z.object({
  tp: count,
  fp: count,
  tn: count,
  fn: count,
  precision: ratio,
  recall: ratio,
  f1: ratio,
})
const hit = z.object({ expected: z.number().nonnegative(), recall: ratio })
const budget = z.object({ slots: count, positives: count, uniform: hit, C: hit, D: hit, withReview: hit })
const pair = z.object({
  budget,
  C: matrix,
  D: matrix,
  added: count,
  won: count,
  lost: count,
  delta: z.number().min(-1).max(1).nullable(),
  interval: z.tuple([z.number().min(-1).max(1), z.number().min(-1).max(1)]).nullable(),
})
const classification = z.object({ evaluated: count, uar: ratio, macroF1: ratio, accuracy: ratio })
const row = z.object({
  condition: z.enum(conditions),
  n: count,
  failed: count,
  turns: count,
  accepted: count,
  coverage: ratio,
  conflicts: count,
  unknown: count,
  customers: count,
  customerUsable: count,
  missingCustomer: count,
  review: count,
  reasons: z.record(z.string().max(80), count),
  p50: z.number().nonnegative().nullable(),
  p95: z.number().nonnegative().nullable(),
  rtf: z.number().nonnegative().nullable(),
  attention: z.object({ raw: pair, assisted: pair, matched: count }).nullable(),
  ser: z
    .object({
      audio: classification,
      text: classification,
      fused: classification,
      accepted: count,
      risk: ratio,
      curve: z.array(z.object({ threshold: ratio, coverage: ratio, risk: ratio })).max(12),
    })
    .nullable(),
})
export const reportSchema = z
  .object({
    schema: z.literal('isemotalk.evaluation.v1'),
    kind: z.enum(['onevoice', 'gold']),
    split: z.enum(['dev', 'test', 'synthetic']),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    revision: z.string().max(80),
    device: z.string().max(150),
    worker: z.string().max(150),
    build: z.string().max(64),
    seed: count,
    n: count.positive().max(10000),
    groupCount: count,
    rows: z.array(row).min(1).max(7),
    holdout: z.boolean().optional(),
    proposedRows: z.array(row).min(1).max(7).optional(),
  })
  .superRefine((r, ctx) => {
    const bad = () => ctx.addIssue({ code: 'custom', message: 'Số liệu không nhất quán.' })
    if (
      r.rows[0].condition !== 'clean' ||
      new Set(r.rows.map((x) => x.condition)).size !== r.rows.length ||
      (r.kind === 'onevoice') !== (r.split === 'synthetic')
    )
      bad()
    if (r.holdout && (r.kind !== 'onevoice' || r.n > 235 || !r.proposedRows)) bad()
    if (
      r.proposedRows &&
      (!r.holdout ||
        r.proposedRows.length !== r.rows.length ||
        r.proposedRows.some((x, i) => x.condition !== r.rows[i].condition || x.turns !== r.rows[i].turns))
    )
      bad()
    for (const x of [...r.rows, ...(r.proposedRows ?? [])]) {
      if (
        x.n !== r.n ||
        x.failed > x.n ||
        x.accepted > x.turns ||
        x.unknown + x.customers > x.turns ||
        x.customerUsable > x.customers ||
        x.missingCustomer > x.n ||
        x.conflicts > x.turns ||
        (x.turns === 0
          ? x.coverage !== null
          : x.coverage === null || Math.abs(x.accepted / x.turns - x.coverage) > 0.00001) ||
        Object.values(x.reasons).reduce((a, b) => a + b, 0) !== x.turns - x.accepted ||
        (r.kind === 'gold') !== !!x.ser ||
        (r.kind === 'onevoice') !== !!x.attention
      )
        bad()
      if (
        x.ser &&
        ((x.ser.accepted === 0) !== (x.ser.risk === null) ||
          x.ser.accepted > x.ser.fused.evaluated ||
          x.ser.fused.evaluated > x.n)
      )
        bad()
      if (x.attention)
        for (const p of [x.attention.raw, x.attention.assisted]) {
          for (const m of [p.C, p.D]) if (m.tp + m.fp + m.tn + m.fn !== r.n) bad()
          const b = p.budget
          if (b.slots !== Math.ceil(x.n / 5) || b.positives !== p.C.tp + p.C.fn) bad()
          for (const h of [b.uniform, b.C, b.D, b.withReview]) {
            if (
              h.expected > Math.min(b.slots, b.positives) + 1e-8 ||
              (b.positives === 0
                ? h.recall !== null
                : h.recall === null || Math.abs(h.recall - h.expected / b.positives) > 1e-6)
            )
              bad()
          }
          if (
            p.won + p.lost !== p.added ||
            p.won !== p.D.tp - p.C.tp ||
            p.lost !== p.D.fp - p.C.fp ||
            p.C.tp + p.C.fn !== p.D.tp + p.D.fn
          )
            bad()
        }
    }
  })
export type EvaluationReport = z.infer<typeof reportSchema>
export type EvaluationRow = EvaluationReport['rows'][number]
