// Demo data for development. EVERY call created here is flagged provenance = "mock".
// Audio is synthetic sound only for exercising the player/waveform — never real speech.
// Covers: AUTO_ACCEPT, modal-conflict ABSTAIN, low-ASR ABSTAIN, empty conformal set,
// audio-only utterance, all-ABSTAIN call (nullable negativeRatio), legacy call (null v2 metadata), and failed ASR call.
import fs from 'node:fs'
import path from 'node:path'
import type { Config } from './config'
import type { DB } from './db'
import { EMOTIONS, type Emotion, type EmotionProbs, type Prediction, type Speaker, type StageEntry } from './domain'
import * as repo from './repo'
import { removeCallAudioDirectory } from './storage'
import { applyReview, type ReviewInput } from './review'
import type { NewUtterance } from './repo'

const E: Record<string, Emotion> = { n: 'neutral', h: 'happy', s: 'sad', a: 'angry' }

/** Exact sum=1.0000 4-class distribution where unique argmax === lead and probs[lead] === confidence. */
function makeProbs(lead: Emotion, confPct: number, runnerUp?: Emotion): EmotionProbs {
  const topUnits = Math.min(9600, Math.max(3600, Math.round(confPct * 100)))
  const remUnits = 10000 - topUnits
  const units: Record<Emotion, number> = { neutral: 0, happy: 0, sad: 0, angry: 0 }
  units[lead] = topUnits
  const others = EMOTIONS.filter((e) => e !== lead)
  if (runnerUp && runnerUp !== lead) {
    const secondUnits = Math.min(topUnits - 200, Math.round(remUnits * 0.62))
    const left = remUnits - secondUnits
    const third = Math.floor(left / 2)
    const fourth = left - third
    let idx = 0
    for (const e of others) {
      if (e === runnerUp) units[e] = secondUnits
      else units[e] = idx++ === 0 ? third : fourth
    }
  } else {
    const base = Math.floor(remUnits / 3)
    const extra = remUnits - base * 3
    others.forEach((e, i) => {
      units[e] = base + (i < extra ? 1 : 0)
    })
  }
  return {
    neutral: units.neutral / 10000,
    happy: units.happy / 10000,
    sad: units.sad / 10000,
    angry: units.angry / 10000,
  }
}

function predFromProbs(probs: EmotionProbs): Prediction {
  const lead = EMOTIONS.reduce((best, cur) => (probs[cur] > probs[best] ? cur : best), EMOTIONS[0])
  return { emotion: lead, confidence: probs[lead], probs }
}

function jsdBase2(a: EmotionProbs, b: EmotionProbs): number {
  let d = 0
  for (const e of EMOTIONS) {
    const pa = Math.max(a[e], 1e-12)
    const pb = Math.max(b[e], 1e-12)
    const m = 0.5 * (pa + pb)
    d += 0.5 * (pa * Math.log2(pa / m) + pb * Math.log2(pb / m))
  }
  return Number(Math.min(1, Math.max(0, d)).toFixed(4))
}

function buildDemoUtterance(
  speaker: Speaker,
  start: number,
  end: number,
  text: string,
  f: string,
  fc: number,
  a: string,
  ac: number,
  l: string | null,
  lc: number | null,
  opts?: { asrConf?: number | null; forceConformalSet?: Emotion[]; abstainReason?: string; gateBeta?: number },
): NewUtterance {
  const fe = E[f]
  const ae = E[a]
  const isAudioOnly = text.trim() === '' || l === null || lc === null
  const acProbs = makeProbs(ae, ac, isAudioOnly ? opts?.forceConformalSet?.[1] : undefined)
  const lxProbs = isAudioOnly ? null : makeProbs(E[l], lc)
  const fuProbs = isAudioOnly ? acProbs : makeProbs(fe, fc, opts?.forceConformalSet?.[1])

  const acoustic = predFromProbs(acProbs)
  const lexical = lxProbs ? predFromProbs(lxProbs) : null
  const fused = predFromProbs(fuProbs)

  const jsd = lxProbs ? jsdBase2(acProbs, lxProbs) : null
  // Phase 1A returns false for audio-only (JSD itself remains null).
  const conflictAlert = jsd != null && jsd >= 0.25
  const asrConf = isAudioOnly ? null : (opts?.asrConf === undefined ? 0.88 : opts.asrConf)

  const sorted = Object.values(fuProbs).sort((x, y) => y - x)
  const margin = sorted[0] - sorted[1]
  const reliabilityScore = Number(
    Math.min(1, Math.max(0, isAudioOnly ? margin : 0.8 * margin + 0.2 * (asrConf ?? 0))).toFixed(4),
  )

  // Intentionally staged demo sets, not a fitted LAC quantile or research output.
  let conformalSet: Emotion[]
  if (opts?.forceConformalSet !== undefined) {
    conformalSet = opts.forceConformalSet
  } else if (fuProbs[fused.emotion] >= 0.58) {
    conformalSet = [fused.emotion]
  } else {
    const cands = EMOTIONS.filter((e) => fuProbs[e] >= 0.2).sort((x, y) => fuProbs[y] - fuProbs[x])
    conformalSet =
      cands.length >= 2
        ? cands
        : [fused.emotion, EMOTIONS.filter((e) => e !== fused.emotion).sort((x, y) => fuProbs[y] - fuProbs[x])[0]]
  }

  const decision = conformalSet.length === 1 && conformalSet[0] === fused.emotion ? 'AUTO_ACCEPT' : 'ABSTAIN'
  const abstainReason =
    decision === 'ABSTAIN'
      ? opts?.abstainReason ??
        (conformalSet.length === 0
          ? 'CONFORMAL_EMPTY'
          : conflictAlert
            ? 'CONFORMAL_AMBIGUOUS_AND_MODAL_CONFLICT'
            : asrConf !== null && asrConf < 0.55
              ? 'LOW_ASR_CONFIDENCE'
              : 'CONFORMAL_AMBIGUOUS')
      : null

  return {
    speaker,
    start,
    end,
    text,
    acoustic,
    lexical,
    fused,
    gateBeta: isAudioOnly ? 0 : (opts?.gateBeta ?? 0.14),
    jsdCrossModal: jsd,
    jsdBasis: jsd == null ? null : 'base2_exposed_modalities',
    asrConf,
    reliabilityScore,
    conformalSet,
    decision,
    abstainReason,
    conflictAlert,
    metadataStatus: 'mock',
  }
}

/** Legacy utterance without Contract v2 probability vectors or selective metadata (tests legacy fallback). */
function buildLegacyUtterance(
  speaker: Speaker,
  start: number,
  end: number,
  text: string,
  f: string,
  fc: number,
  a: string,
  ac: number,
  l: string,
  lc: number,
): NewUtterance {
  return {
    speaker,
    start,
    end,
    text,
    acoustic: { emotion: E[a], confidence: ac / 100 },
    lexical: { emotion: E[l], confidence: lc / 100 },
    fused: { emotion: E[f], confidence: fc / 100 },
    gateBeta: null,
    jsdCrossModal: null,
    jsdBasis: null,
    asrConf: null,
    reliabilityScore: null,
    conformalSet: null,
    decision: null,
    abstainReason: null,
    conflictAlert: null,
    metadataStatus: null,
  }
}

const AGENTS = ['Agent Demo 01', 'Agent Demo 02', 'Agent Demo 03', 'Agent Demo 04']
const CUSTOMERS = ['Customer Demo 01', 'Customer Demo 02', 'Customer Demo 03', 'Customer Demo 04', 'Customer Demo 05', 'Customer Demo 06', 'Customer Demo 07']

const POOLS = {
  open: ['Cảm ơn bạn đã gọi đến tổng đài, tôi có thể hỗ trợ gì cho bạn?', 'Xin chào, tôi là nhân viên chăm sóc khách hàng, bạn cần hỗ trợ vấn đề gì ạ?'],
  issue: ['Tôi muốn hỏi về khoản phí lạ trong hóa đơn tháng này.', 'Gói cước của tôi bị tính sai mấy tháng liền rồi.', 'Tôi chưa nhận được hàng dù đã quá hạn giao.'],
  check: ['Dạ để tôi kiểm tra thông tin giúp bạn ngay.', 'Bạn vui lòng chờ tôi một chút để tra cứu nhé.'],
  angry: ['Tôi đã gọi bao nhiêu lần rồi mà vẫn không ai giải quyết!', 'Các anh làm ăn kiểu gì vậy, tôi rất bực mình.', 'Tôi không chấp nhận cách xử lý này.'],
  sad: ['Tôi thật sự thất vọng về dịch vụ lần này.', 'Tôi đã chờ rất lâu và cảm thấy không được quan tâm.'],
  empathy: ['Tôi rất xin lỗi vì sự bất tiện này, tôi sẽ ưu tiên xử lý cho bạn.', 'Tôi hiểu sự khó chịu của bạn, để tôi báo cáo bộ phận liên quan ngay.'],
  fix: ['Tôi đã xử lý xong, bạn sẽ nhận được xác nhận qua tin nhắn trong 15 phút.', 'Hệ thống đã hoàn lại khoản phí, bạn kiểm tra giúp tôi nhé.'],
  thanks: ['Vâng, cảm ơn bạn đã hỗ trợ nhiệt tình.', 'Được rồi, như vậy là ổn, cảm ơn bạn.'],
  close: ['Cảm ơn bạn đã kiên nhẫn, chúc bạn một ngày tốt lành!'],
}
type Pool = keyof typeof POOLS
type Step = [Speaker, Pool, string]
const SCENARIOS: Record<string, Step[]> = {
  calm: [['agent', 'open', 'n'], ['customer', 'issue', 'n'], ['agent', 'check', 'n'], ['agent', 'fix', 'h'], ['customer', 'thanks', 'h'], ['agent', 'close', 'h']],
  escalation: [['agent', 'open', 'n'], ['customer', 'issue', 'n'], ['agent', 'check', 'n'], ['customer', 'angry', 'a'], ['agent', 'empathy', 'n'], ['customer', 'angry', 'a'], ['agent', 'fix', 'n'], ['customer', 'thanks', 'n'], ['agent', 'close', 'h']],
  unresolved: [['agent', 'open', 'n'], ['customer', 'issue', 's'], ['agent', 'check', 'n'], ['customer', 'sad', 's'], ['agent', 'empathy', 'n'], ['customer', 'angry', 'a'], ['customer', 'angry', 'a'], ['agent', 'check', 'n'], ['customer', 'angry', 'a']],
  disappointed: [['agent', 'open', 'n'], ['customer', 'issue', 's'], ['agent', 'check', 'n'], ['customer', 'sad', 's'], ['agent', 'fix', 'n'], ['customer', 'thanks', 'n'], ['agent', 'close', 'h']],
}

function rng(seed: number) {
  return () => {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function scenarioUtterances(name: string, rand: () => number): NewUtterance[] {
  let t = 0
  return SCENARIOS[name].map(([speaker, pool, em]) => {
    const text = POOLS[pool][Math.floor(rand() * POOLS[pool].length)]
    const dur = 5 + Math.round(rand() * 9)
    const start = t
    t += dur
    const conflict = rand() < 0.16
    const conf = conflict ? 48 + Math.round(rand() * 8) : 68 + Math.round(rand() * 24)
    const acE = conflict ? (em === 'n' ? 's' : 'n') : em
    const acC = conflict ? 76 : Math.min(94, conf + 3)
    const lxC = conflict ? 72 : Math.min(94, Math.max(52, conf - 2))
    return buildDemoUtterance(speaker, start, t, text, em, conf, acE, acC, em, lxC, {
      asrConf: Number((0.76 + rand() * 0.2).toFixed(2)),
    })
  })
}

const RATE = 8000
function synthesize(utts: NewUtterance[], duration: number, channels = 1): { wav: Buffer; peaks: number[] } {
  const n = Math.ceil(duration * RATE)
  const samples = new Int16Array(n)
  let k = 0
  for (let i = 0; i < n; i++) {
    const t = i / RATE
    while (k < utts.length - 1 && t >= utts[k].end) k++
    const u = utts[k]
    let v = ((Math.sin(i * 12.9898) * 43758.5453) % 1) * 0.004
    if (u && t >= u.start && t < u.end) {
      const f0 = u.speaker === 'agent' ? 118 : 175
      const level = u.fused?.emotion === 'angry' ? 0.42 : u.fused?.emotion === 'sad' ? 0.2 : u.fused?.emotion === 'happy' ? 0.3 : 0.26
      const syll = 0.5 * (1 + Math.sin(2 * Math.PI * 3.4 * (t - u.start)))
      const edge = Math.min(1, (t - u.start) * 8, (u.end - t) * 8)
      const ph = 2 * Math.PI * f0 * t
      v += level * syll * edge * (Math.sin(ph) + 0.5 * Math.sin(2 * ph) + 0.25 * Math.sin(3 * ph)) * 0.55
    }
    samples[i] = Math.max(-1, Math.min(1, v)) * 32767
  }
  const buf = Buffer.alloc(44 + n * channels * 2)
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * channels * 2, 4); buf.write('WAVEfmt ', 8)
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(channels, 22)
  buf.writeUInt32LE(RATE, 24); buf.writeUInt32LE(RATE * channels * 2, 28); buf.writeUInt16LE(channels * 2, 32); buf.writeUInt16LE(16, 34)
  buf.write('data', 36); buf.writeUInt32LE(n * channels * 2, 40)
  // Write actual PCM channel layout: agent left, customer right; mono unchanged.
  k = 0
  for (let i = 0; i < n; i++) {
    const time = i / RATE
    while (k < utts.length - 1 && time >= utts[k].end) k++
    const speaker = utts[k]?.speaker
    const channel = channels === 2 && speaker === 'customer' ? 1 : 0
    buf.writeInt16LE(samples[i], 44 + (i * channels + channel) * 2)
  }

  const BINS = 400
  const per = Math.max(1, Math.floor(n / BINS))
  const peaks: number[] = []
  for (let b = 0; b < BINS; b++) {
    let m = 0
    for (let i = b * per; i < Math.min(n, (b + 1) * per); i++) m = Math.max(m, Math.abs(samples[i]))
    peaks.push(Number((m / 32767).toFixed(3)))
  }
  const top = Math.max(...peaks, 0.001)
  return { wav: buf, peaks: peaks.map((p) => Number((p / top).toFixed(3))) }
}

const DONE: StageEntry[] = [
  { stage: 'validate', state: 'skipped', detail: 'Dữ liệu mô phỏng' },
  { stage: 'transcribe', state: 'skipped', detail: 'Dữ liệu mô phỏng' },
  { stage: 'diarize', state: 'skipped', detail: 'Dữ liệu mô phỏng' },
  { stage: 'emotion', state: 'skipped', detail: 'Dữ liệu mô phỏng' },
  { stage: 'finalize', state: 'done' },
]

export function seedDemo(db: DB, config: Config, { reset = false } = {}): { created: number } {
  // DEMO-* IDs are reserved for this seeder. Never delete user uploads merely because inference was mock.
  const existing = db.prepare("SELECT id, audio_file, status FROM calls WHERE provenance = 'mock' AND id GLOB 'DEMO-[0-9][0-9][0-9][0-9]'").all() as Array<{ id: string; audio_file: string | null; status: string }>
  if (existing.length && !reset) return { created: 0 }
  if (existing.some(r => r.status === 'queued' || r.status === 'processing')) throw new Error('Stop the demo pipeline before resetting fixtures.')
  if (reset) {
    db.transaction(() => { for (const row of existing) repo.deleteCall(db, row.id) })()
    for (const row of existing) if (row.audio_file) removeCallAudioDirectory(config.uploadsDir, row.id, row.audio_file)
  }
  fs.mkdirSync(config.uploadsDir, { recursive: true })
  const createdAudio: Array<{ id: string; rel: string }> = []
  const saveAudio = (id: string, wav: Buffer): string => {
    const dir = path.join(config.uploadsDir, id)
    const rel = path.join(id, 'audio.wav')
    fs.mkdirSync(dir) // never overwrite pre-existing files
    createdAudio.push({ id, rel })
    fs.writeFileSync(path.join(config.uploadsDir, rel), wav, { flag: 'wx' })
    return rel
  }
  const rand = rng(20260101)
  const now = Date.now()
  let created = 0

  // 1. Showcase Call covering all 5 Contract v2 states: AUTO_ACCEPT, modal-conflict ABSTAIN,
  //    low-ASR ABSTAIN, empty conformal set, and audio-only utterance.
  const showcaseUtts: NewUtterance[] = [
    buildDemoUtterance('agent', 0, 8, 'Cảm ơn bạn đã gọi đến tổng đài, tôi là Minh. Tôi có thể hỗ trợ gì cho bạn hôm nay?', 'n', 82, 'n', 84, 'n', 80, { asrConf: 0.94 }),
    buildDemoUtterance('customer', 8, 15, 'Chào bạn, tôi muốn hỏi đơn hàng #45892 đặt 5 ngày rồi chưa giao.', 's', 72, 's', 70, 's', 74, { asrConf: 0.91 }),
    buildDemoUtterance('agent', 15, 23, 'Dạ để tôi kiểm tra trạng thái kho ngay cho bạn nhé.', 'n', 86, 'n', 88, 'n', 84, { asrConf: 0.93 }),
    // Modal-conflict ABSTAIN (sarcastic praise: audio angry vs text happy, JSD computed from the two distributions)
    buildDemoUtterance('customer', 23, 33, 'Bên mình hỗ trợ nhanh quá ha, gọi ba lần rồi vẫn bắt chờ!', 'a', 49, 'a', 78, 'h', 72, {
      asrConf: 0.85,
      forceConformalSet: ['angry', 'happy'],
      abstainReason: 'CONFORMAL_AMBIGUOUS_AND_MODAL_CONFLICT',
      gateBeta: 0.24,
    }),
    // High-confidence AUTO_ACCEPT angry
    buildDemoUtterance('customer', 33, 45, 'Tôi đã thanh toán rồi mà vấn đề vẫn chưa được giải quyết!', 'a', 90, 'a', 92, 'a', 87, { asrConf: 0.89 }),
    buildDemoUtterance('agent', 45, 55, 'Tôi rất xin lỗi vì sự bất tiện này. Tôi sẽ ưu tiên xử lý giao ngay cho bạn.', 'n', 78, 'n', 76, 'n', 80, { asrConf: 0.92 }),
    // Low-ASR ABSTAIN (noisy/short turn, asrConf = 0.42 < 0.55, JSD computed from the two distributions)
    buildDemoUtterance('customer', 55, 62, 'Ừ... thôi được rồi...', 's', 47, 's', 50, 'n', 48, {
      asrConf: 0.42,
      forceConformalSet: ['sad', 'neutral'],
      abstainReason: 'LOW_ASR_CONFIDENCE',
      gateBeta: 0.11,
    }),
    // Audio-only utterance with empty conformal set (empty transcript, lexical = null, conformalSet = [])
    buildDemoUtterance('customer', 62, 67, '', 'n', 38, 'n', 38, null, null, {
      forceConformalSet: [],
      abstainReason: 'CONFORMAL_EMPTY',
    }),
    buildDemoUtterance('agent', 67, 77, 'Đơn hàng sẽ được giao trong 24 giờ tới, tôi gửi mã theo dõi qua tin nhắn nhé.', 'h', 81, 'h', 79, 'h', 83, { asrConf: 0.93 }),
    buildDemoUtterance('customer', 77, 84, 'Được rồi, cảm ơn bạn đã hỗ trợ nhiệt tình.', 'h', 88, 'h', 87, 'h', 89, { asrConf: 0.92 }),
  ]

  // 2. All-ABSTAIN customer call (dominantEmotion = null, negativeRatio = null -> UI shows N/A)
  const allAbstainUtts: NewUtterance[] = [
    buildDemoUtterance('agent', 0, 7, 'Alo tổng đài xin nghe ạ, anh cần kiểm tra dịch vụ nào?', 'n', 85, 'n', 86, 'n', 83, { asrConf: 0.92 }),
    buildDemoUtterance('customer', 7, 15, 'Alo đường truyền hơi rè, mạng nhà tôi chập chờn từ sáng.', 'n', 44, 's', 46, 'n', 48, {
      asrConf: 0.46,
      forceConformalSet: ['neutral', 'sad'],
      abstainReason: 'LOW_ASR_CONFIDENCE',
    }),
    buildDemoUtterance('customer', 15, 22, '', 'a', 39, 'a', 39, null, null, {
      forceConformalSet: [],
      abstainReason: 'CONFORMAL_EMPTY',
    }),
  ]

  // 3. Legacy call fixture (no probability vectors, all Contract v2 metadata null)
  const legacyUtts: NewUtterance[] = [
    buildLegacyUtterance('agent', 0, 6, 'Xin chào, tôi có thể hỗ trợ gì cho anh?', 'n', 84, 'n', 85, 'n', 82),
    buildLegacyUtterance('customer', 6, 15, 'Tôi muốn kiểm tra lại hóa đơn cước tháng trước bị sai.', 's', 74, 'a', 70, 's', 78),
    buildLegacyUtterance('agent', 15, 24, 'Dạ em đã ghi nhận và gửi phiếu điều chỉnh ngay cho anh.', 'n', 81, 'n', 80, 'n', 82),
    buildLegacyUtterance('customer', 24, 30, 'Cảm ơn em nhé.', 'h', 86, 'h', 85, 'h', 87),
  ]

  const plans: Array<{ title: string; utts: NewUtterance[]; review: 'none' | 'partial' | 'done'; daysAgo: number; agent: string; customer: string; channels?: number }> = [
    { title: 'Đơn hàng #45892 chưa giao (Showcase Contract v2)', utts: showcaseUtts, review: 'none', daysAgo: 0, agent: AGENTS[0], customer: CUSTOMERS[0], channels: 2 },
    { title: 'Đường truyền nhiễu nặng (Toàn bộ lượt KH ABSTAIN)', utts: allAbstainUtts, review: 'none', daysAgo: 0, agent: AGENTS[1], customer: CUSTOMERS[2], channels: 1 },
    { title: 'Kiểm tra hóa đơn tháng trước (Dữ liệu Legacy)', utts: legacyUtts, review: 'done', daysAgo: 1, agent: AGENTS[2], customer: CUSTOMERS[3], channels: 1 },
  ]

  const names = Object.keys(SCENARIOS)
  const titles = ['Khiếu nại phí hóa đơn', 'Hỏi gói cước', 'Lỗi thiết bị sau mua', 'Yêu cầu hoàn tiền', 'Chậm giao hàng', 'Cập nhật thông tin', 'Khiếu nại thái độ phục vụ', 'Đổi trả sản phẩm']
  titles.forEach((title, i) => {
    plans.push({
      title,
      utts: scenarioUtterances(names[i % names.length], rand),
      review: i % 3 === 1 ? 'done' : i % 3 === 2 ? 'partial' : 'none',
      daysAgo: 2 + i,
      agent: AGENTS[i % AGENTS.length],
      customer: CUSTOMERS[(i + 1) % CUSTOMERS.length],
      channels: i % 2 === 0 ? 2 : 1,
    })
  })

  try {
  return db.transaction(() => {
  for (const plan of plans) {
    const id = `DEMO-${String(created + 1).padStart(4, '0')}`
    const duration = plan.utts[plan.utts.length - 1].end
    const { wav, peaks } = synthesize(plan.utts, duration, plan.channels ?? 1)
    const rel = saveAudio(id, wav)

    const date = new Date(now - plan.daysAgo * 86400_000)
    date.setHours(8 + Math.floor(rand() * 9), Math.floor(rand() * 60), 0, 0)
    repo.insertCall(db, {
      id, title: plan.title, agentName: plan.agent, customerName: plan.customer, callDate: date.toISOString(),
      source: 'results_import', agentChannel: 0, audioFile: rel, audioName: 'synthetic-tone-demo.wav',
      audioMime: 'audio/wav', provenance: 'mock', speakerSource: 'mock', stageLog: DONE,
    })
    repo.replaceUtterances(db, id, plan.utts)
    repo.updateCall(db, id, { duration, peaks, channels: plan.channels ?? 1, status: 'ready', progress: 100, stage: null })
    repo.refreshDerived(db, id)

    if (plan.review !== 'none') {
      const list = repo.getUtterances(db, id)
      const upto = plan.review === 'done' ? list.length : Math.ceil(list.length / 2)
      const utterances: ReviewInput['utterances'] = {}
      list.slice(0, upto).forEach((u) => {
        if (!u.fused) return
        if (u.decision === 'ABSTAIN' || rand() < 0.2) {
          const target = u.decision === 'ABSTAIN' ? u.fused.emotion : EMOTIONS.filter((e) => e !== u.fused!.emotion)[Math.floor(rand() * 3)]
          utterances[u.id] = { decision: 'corrected', emotion: target, note: 'Verdict mô phỏng cho demo, không phải nhãn QA thật.' }
        } else utterances[u.id] = { decision: 'confirmed', note: 'Verdict mô phỏng cho demo, không phải nhãn QA thật.' }
      })
      applyReview(db, id, {
        baseVersion: 1, actor: 'seed_qa_demo', utterances, moments: {},
        complete: plan.review === 'done',
        opStatus: plan.review === 'done' ? (created % 3 === 0 ? 'minor_issue' : 'compliant') : 'unassessed',
        emoStatus: plan.review === 'done' ? (created % 2 === 0 ? 'customer_frustrated' : 'confirmed_calm') : 'unassessed',
      })
    }
    created++
  }

  // Failed call fixture so failure/retry UX can be exercised directly
  const failId = `DEMO-${String(created + 1).padStart(4, '0')}`
  const failedAudio = synthesize([], 5, 1)
  const failedRel = saveAudio(failId, failedAudio.wav)
  repo.insertCall(db, {
    id: failId, title: 'Bản ghi bị lỗi ASR', agentName: AGENTS[2], customerName: CUSTOMERS[3],
    callDate: new Date(now - 3600_000).toISOString(), source: 'upload', agentChannel: 0, provenance: 'mock',
    audioFile: failedRel, audioName: 'synthetic-failed-demo.wav', audioMime: 'audio/wav',
    stageLog: [
      { stage: 'validate', state: 'done', detail: '5.0 giây · mono · 8000 Hz · lỗi mô phỏng' },
      { stage: 'transcribe', state: 'failed', detail: 'Không phát hiện lời nói trong bản ghi âm.' },
      { stage: 'diarize', state: 'pending' }, { stage: 'emotion', state: 'pending' }, { stage: 'finalize', state: 'pending' },
    ],
  })
  repo.updateCall(db, failId, { duration: 5, channels: 1, peaks: failedAudio.peaks, status: 'failed', stage: 'transcribe', error: 'Không phát hiện lời nói trong bản ghi âm.', progress: 10 })
  return { created: created + 1 }
  })()
  } catch (error) {
    for (const file of createdAudio) removeCallAudioDirectory(config.uploadsDir, file.id, file.rel)
    throw error
  }
}