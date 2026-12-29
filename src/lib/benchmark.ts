import { z } from 'zod'

const hash = z.string().regex(/^[0-9a-f]{64}$/)
const metric = z.number().nonnegative()
const profile = z
  .object({
    first_ms: metric.positive(),
    median_ms: metric.positive(),
    p95_ms: metric.positive(),
    asr_ms: metric,
    ser_ms: metric.nullable(),
    rtf: metric.positive(),
    peak_mib: metric.nullable(),
    reserved_mib: metric.positive().nullable().optional(),
  })
  .refine((v) => v.p95_ms >= v.median_ms)

const range = z.tuple([z.number(), z.number()]).refine(([lo, hi]) => lo <= hi)
export const benchmarkSchema = z
  .object({
    schema: z.literal('isemotalk.benchmark.v1'),
    order: z
      .array(z.enum(['asr', 'shared', 'reencode']))
      .length(3)
      .refine((a) => new Set(a).size === 3)
      .optional(),
    paired_95: z.object({ extra_seconds: range, saving_pct: range.nullable() }).nullable().optional(),
    mode: z.enum(['mock', 'real']),
    device: z.enum(['cpu', 'cuda']),
    hardware: z.string().min(1).max(128),
    diarization: z.enum(['mock', 'none', 'pyannote']),
    agent_channel: z.union([z.literal(0), z.literal(1)]),
    recordings: z.number().int().min(1).max(100),
    repeats: z.number().int().min(1).max(20),
    audio_seconds: metric.positive(),
    input_sha256: hash,
    bundle_sha256: hash.nullable(),
    same_outputs: z.boolean(),
    profiles: z.object({ asr: profile, shared: profile, reencode: profile }),
  })
  .refine(
    (v) =>
      (v.mode === 'mock'
        ? v.device === 'cpu' && !v.bundle_sha256 && v.diarization === 'mock'
        : !!v.bundle_sha256 && v.diarization !== 'mock') &&
      (!v.paired_95 ||
        (v.mode === 'real' && v.recordings >= 5 && v.same_outputs === (v.paired_95.saving_pct != null))) &&
      v.profiles.asr.ser_ms === null &&
      v.profiles.shared.ser_ms != null &&
      v.profiles.reencode.ser_ms != null &&
      Object.values(v.profiles).every((p) =>
        v.device === 'cpu'
          ? p.peak_mib == null && p.reserved_mib == null
          : p.peak_mib != null && p.peak_mib > 0 && (p.reserved_mib == null || p.reserved_mib >= p.peak_mib),
      ),
  )

export type Benchmark = z.infer<typeof benchmarkSchema>
export function compareCost(r: Benchmark, hourly: number | null) {
  if (r.mode === 'mock') return null
  const { asr, shared, reencode } = r.profiles
  const delta = shared.rtf - asr.rtf
  return {
    seconds: delta * 3600,
    extra: hourly != null && Number.isFinite(hourly) && hourly >= 0 ? delta * hourly : null,
    reduction: r.same_outputs ? 100 * (1 - shared.rtf / reencode.rtf) : null,
  }
}
