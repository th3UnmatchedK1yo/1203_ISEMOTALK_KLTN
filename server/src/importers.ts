import { parse } from 'csv-parse/sync'
import {
  EMOTIONS,
  type Decision,
  type Emotion,
  type EmotionProbs,
  type Prediction,
  type Speaker,
  type Utterance,
} from './domain'
import type { NewUtterance } from './repo'

export class ImportError extends Error {
  constructor(message: string, public details: string[] = []) {
    super(message)
  }
}

const MAX_UTTERANCES = 5000
const MAX_REPORTED_ERRORS = 8

const EMOTION_ALIASES: Record<string, Emotion> = {
  neutral: 'neutral', neu: 'neutral', calm: 'neutral', 'bình thường': 'neutral', 'binh thuong': 'neutral', trung: 'neutral', 'trung tính': 'neutral',
  happy: 'happy', hap: 'happy', joy: 'happy', happiness: 'happy', vui: 'happy', 'vui vẻ': 'happy',
  sad: 'sad', sadness: 'sad', 'buồn': 'sad', buon: 'sad',
  angry: 'angry', ang: 'angry', anger: 'angry', 'tức giận': 'angry', 'giận': 'angry', 'tuc gian': 'angry',
}

const SPEAKER_ALIASES: Record<string, Speaker> = {
  agent: 'agent', operator: 'agent', staff: 'agent', 'nhân viên': 'agent', 'nhan vien': 'agent', tdv: 'agent', cskh: 'agent',
  customer: 'customer', client: 'customer', caller: 'customer', 'khách hàng': 'customer', 'khach hang': 'customer', kh: 'customer',
}

export function parseEmotion(v: unknown): Emotion | null {
  if (typeof v !== 'string' || v === '') return null
  const key = v.trim().toLowerCase()
  if ((EMOTIONS as readonly string[]).includes(key)) return key as Emotion
  return Object.hasOwn(EMOTION_ALIASES, key) ? EMOTION_ALIASES[key] : null
}

export function parseSpeaker(v: unknown): Speaker {
  if (typeof v !== 'string' || v === '') return 'unknown'
  const key = v.trim().toLowerCase()
  return Object.hasOwn(SPEAKER_ALIASES, key) ? SPEAKER_ALIASES[key] : 'unknown'
}

/** Accepts seconds (12.5), mm:ss(.ms) or hh:mm:ss(.ms). Returns null when invalid. */
export function parseTime(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v !== 'string') return null
  const s = v.trim().replace(',', '.')
  if (s === '') return null
  if (/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(s)) { const n = Number(s); return Number.isFinite(n) ? n : null }
  const m = s.match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/)
  if (!m || Number(m[3]) >= 60 || (m[1] != null && Number(m[2]) >= 60)) return null
  const n = Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3])
  return Number.isFinite(n) ? n : null
}

function parseConfidence(v: unknown): number | null {
  if (v == null || v === '') return null
  if (typeof v === 'number') return !Number.isFinite(v) || v < 0 || v > 100 ? null : v > 1 ? v / 100 : v
  if (typeof v !== 'string') return null
  const str = String(v).trim().replace(',', '.')
  if (!/^\d+(?:\.\d+)?(?:e[+-]?\d+)?%?$/i.test(str)) return null
  const n = Number(str.replace('%', ''))
  if (!Number.isFinite(n) || n < 0) return null
  const c = str.endsWith('%') || n > 1 ? n / 100 : n
  return c > 1 ? null : c
}

function parseUnitFloat(v: unknown, field: string, row: number, errors: string[]): number | null {
  if (v === undefined || v === null || v === '') return null
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() && /^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(v.trim().replace(',', '.')) ? Number(v.trim().replace(',', '.')) : NaN
  if (!Number.isFinite(n) || n < 0 || n > 1) {
    errors.push(`Dòng ${row}: trường "${field}" phải thuộc [0, 1], nhận "${describe(v)}".`)
    return null
  }
  return n
}

function parseBoolOrNull(v: unknown, field: string, row: number, errors: string[]): boolean | null {
  if (v === undefined || v === null || v === '') return null
  if (typeof v === 'boolean') return v
  const s = typeof v === 'string' || typeof v === 'number' ? String(v).trim().toLowerCase() : ''
  if (s === 'true' || s === '1') return true
  if (s === 'false' || s === '0') return false
  errors.push(`Dòng ${row}: trường "${field}" phải là boolean (true/false/1/0).`)
  return null
}

function parseProbs(raw: unknown, label: string, row: number, errors: string[]): EmotionProbs | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined
  let obj: unknown = raw
  if (typeof raw === 'string') {
    try { obj = JSON.parse(raw) } catch {
      errors.push(`Dòng ${row}: probs (${label}) không phải JSON hợp lệ.`)
      return undefined
    }
  }
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) {
    errors.push(`Dòng ${row}: probs (${label}) phải là object 4 cảm xúc.`)
    return undefined
  }
  const rec = obj as Record<string, unknown>
  const out = {} as EmotionProbs
  if (Object.keys(rec).length !== 4) {
    errors.push(`Dòng ${row}: probs (${label}) cần đúng 4 nhãn.`)
    return undefined
  }
  let sum = 0
  for (const e of EMOTIONS) {
    const val = rec[e]
    if (typeof val !== 'number' || !Number.isFinite(val) || val < 0 || val > 1) {
      errors.push(`Dòng ${row}: probs.${e} (${label}) không hợp lệ.`)
      return undefined
    }
    out[e] = val
    sum += val
  }
  if (Math.abs(sum - 1) > 0.001) {
    errors.push(`Dòng ${row}: tổng xác suất probs (${label}) = ${sum.toFixed(3)}, cần ≈ 1.0.`)
    return undefined
  }
  return out
}

function parseConformalSet(raw: unknown, row: number, errors: string[]): Emotion[] | null {
  if (raw === undefined || raw === null || raw === '') return null
  let arr: unknown = raw
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (trimmed === '[]') return []
    if (trimmed.startsWith('[')) {
      try { arr = JSON.parse(trimmed) } catch {
        errors.push(`Dòng ${row}: conformalSet JSON không hợp lệ.`)
        return null
      }
    } else {
      arr = trimmed.split('|').map((s) => s.trim()).filter(Boolean)
    }
  }
  if (!Array.isArray(arr)) {
    errors.push(`Dòng ${row}: conformalSet phải là mảng cảm xúc.`)
    return null
  }
  const out: Emotion[] = []
  for (const item of arr) {
    const emo = parseEmotion(item)
    if (!emo) {
      errors.push(`Dòng ${row}: cảm xúc "${describe(item)}" trong conformalSet không hợp lệ.`)
      return null
    }
    if (out.includes(emo)) { errors.push(`Dòng ${row}: conformalSet có nhãn trùng.`); return null }
    out.push(emo)
  }
  return out
}

function parseDecision(raw: unknown, row: number, errors: string[]): Decision | null {
  if (raw === undefined || raw === null || raw === '') return null
  const s = typeof raw === 'string' ? raw.trim().toUpperCase() : ''
  if (s === 'AUTO_ACCEPT' || s === 'ABSTAIN') return s
  errors.push(`Dòng ${row}: decision "${describe(raw)}" không hợp lệ (dùng AUTO_ACCEPT hoặc ABSTAIN).`)
  return null
}

function makePred(
  emotionRaw: unknown,
  confRaw: unknown,
  probsRaw: unknown,
  label: string,
  row: number,
  errors: string[],
): Prediction | null {
  if ((emotionRaw == null || emotionRaw === '') && (confRaw == null || confRaw === '') && (probsRaw == null || probsRaw === '')) return null
  const probs = parseProbs(probsRaw, label, row, errors)
  const emotion = parseEmotion(emotionRaw)
  if (!emotion) {
    errors.push(`Dòng ${row}: cảm xúc "${describe(emotionRaw)}" (${label}) không hợp lệ. Dùng: neutral, happy, sad, angry.`)
    return null
  }
  // Only derive confidence from a supplied distribution; never default to 100%.
  const confidence = confRaw == null || confRaw === '' ? probs?.[emotion] ?? null : parseConfidence(confRaw)
  if (confidence == null) {
    errors.push(`Dòng ${row}: thiếu hoặc sai độ tin cậy (${label}).`)
    return null
  }
  if (probs && (Math.abs(probs[emotion] - confidence) > 0.001 || probs[emotion] + 1e-8 < Math.max(...EMOTIONS.map(e => probs[e])))) {
    errors.push(`Dòng ${row}: nhãn/độ tin cậy (${label}) không nhất quán với probs.`)
    return null
  }
  return probs ? { emotion, confidence, probs } : { emotion, confidence }
}

type Raw = Record<string, unknown>

const pick = (o: Raw, ...keys: string[]): unknown => {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k]
  return undefined
}

const pickPresent = (o: Raw, ...keys: string[]): unknown => {
  for (const k of keys) if (o[k] !== undefined) return o[k]
  return undefined
}

const describe = (v: unknown): string => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v).slice(0, 120) : v === null ? 'null' : typeof v
function optStr(v: unknown, field: string, row: number, errors: string[]): string | null {
  if (v == null || v === '') return null
  if (typeof v !== 'string' || !v.trim() || v.length > 500) { errors.push(`Dòng ${row}: ${field} không hợp lệ.`); return null }
  return v
}

function normalizeRows(rows: Raw[], requireFused: boolean): NewUtterance[] {
  const errors: string[] = []
  const out: NewUtterance[] = []
  if (rows.length > MAX_UTTERANCES) throw new ImportError(`Tệp có quá nhiều câu nói (tối đa ${MAX_UTTERANCES}).`)
  rows.forEach((r, i) => {
    const row = i + 1
    if (!r || typeof r !== 'object' || Array.isArray(r)) return void errors.push(`Dòng ${row}: cần object câu nói.`)
    const start = parseTime(pick(r, 'start', 'start_time', 'startTime', 'begin'))
    const end = parseTime(pick(r, 'end', 'end_time', 'endTime', 'stop'))
    const rawText = pickPresent(r, 'text', 'transcript', 'content', 'utterance')
    if (typeof rawText !== 'string') return void errors.push(`Dòng ${row}: thiếu hoặc sai kiểu transcript.`)
    const text = rawText
    if (text.length > 4000) return void errors.push(`Dòng ${row}: transcript quá dài.`)
    if (start == null || end == null) return void errors.push(`Dòng ${row}: thiếu hoặc sai định dạng thời gian bắt đầu/kết thúc.`)
    if (start < 0 || end <= start) return void errors.push(`Dòng ${row}: thời gian không hợp lệ (cần 0 ≤ bắt đầu < kết thúc).`)

    // Transcript-only imports carry timestamps/text/speaker, not claims from prior models.
    if (!requireFused) {
      const asrConf = parseUnitFloat(pickPresent(r, 'asrConf', 'asr_conf'), 'asrConf', row, errors)
      out.push({ speaker: parseSpeaker(pick(r, 'speaker', 'role', 'channel')), text, start, end, acoustic: null, lexical: null, fused: null, asrConf })
      return
    }

    const nested = (k: string) => {
      if (r[k] != null && (typeof r[k] !== 'object' || Array.isArray(r[k]))) errors.push(`Dòng ${row}: ${k} phải là object hoặc null.`)
      return typeof r[k] === 'object' && r[k] !== null && !Array.isArray(r[k]) ? r[k] as Raw : null
    }
    const ac = nested('acoustic')
    const lx = nested('lexical')
    const fu = nested('fused')

    const acoustic = makePred(
      ac ? ac.emotion : pick(r, 'acoustic_emotion'),
      ac ? ac.confidence : pick(r, 'acoustic_confidence'),
      ac ? ac.probs : pick(r, 'acoustic_probs', 'ac_probs'),
      'âm thanh', row, errors,
    )
    const lexical = makePred(
      lx ? lx.emotion : pick(r, 'lexical_emotion'),
      lx ? lx.confidence : pick(r, 'lexical_confidence'),
      lx ? lx.probs : pick(r, 'lexical_probs', 'lx_probs'),
      'văn bản', row, errors,
    )
    const fused = makePred(
      fu ? fu.emotion : pick(r, 'fused_emotion', 'emotion'),
      fu ? fu.confidence : pick(r, 'fused_confidence', 'confidence'),
      fu ? fu.probs : pick(r, 'fused_probs', 'fu_probs'),
      'tổng hợp', row, errors,
    )
    if (requireFused && !fused) errors.push(`Dòng ${row}: thiếu cảm xúc tổng hợp (fused_emotion hoặc emotion).`)

    const gateBeta = parseUnitFloat(pickPresent(r, 'gateBeta', 'gate_beta'), 'gateBeta', row, errors)
    const jsdCrossModal = parseUnitFloat(pickPresent(r, 'jsdCrossModal', 'jsd_cross_modal'), 'jsdCrossModal', row, errors)
    const jsdBasis = optStr(pickPresent(r, 'jsdBasis', 'jsd_basis'), 'jsdBasis', row, errors)
    const asrConf = parseUnitFloat(pickPresent(r, 'asrConf', 'asr_conf'), 'asrConf', row, errors)
    const reliabilityScore = parseUnitFloat(pickPresent(r, 'reliabilityScore', 'reliability_score'), 'reliabilityScore', row, errors)
    const conformalSet = parseConformalSet(pickPresent(r, 'conformalSet', 'conformal_set'), row, errors)
    const decision = parseDecision(pickPresent(r, 'decision', 'model_decision'), row, errors)
    const abstainReason = optStr(pickPresent(r, 'abstainReason', 'abstain_reason'), 'abstainReason', row, errors)
    const conflictAlert = parseBoolOrNull(pickPresent(r, 'conflictAlert', 'conflict_alert'), 'conflictAlert', row, errors)
    const statusRaw = pickPresent(r, 'metadataStatus', 'metadata_status')
    const metadataStatus: Utterance['metadataStatus'] = statusRaw === 'mock' || statusRaw === 'complete' || statusRaw === 'incomplete' ? statusRaw : null
    if (statusRaw != null && statusRaw !== '' && metadataStatus === null) errors.push(`Dòng ${row}: metadataStatus không hợp lệ.`)
    const originalTextRaw = pickPresent(r, 'originalText', 'original_text')
    const originalSpeakerRaw = pickPresent(r, 'originalSpeaker', 'original_speaker')
    if (originalTextRaw != null && (typeof originalTextRaw !== 'string' || originalTextRaw.length > 4000)) errors.push(`Dòng ${row}: originalText không hợp lệ.`)
    if (originalSpeakerRaw != null && originalSpeakerRaw !== '' && (typeof originalSpeakerRaw !== 'string' || !['agent', 'customer', 'unknown'].includes(originalSpeakerRaw))) errors.push(`Dòng ${row}: originalSpeaker không hợp lệ.`)
    const originalText = originalTextRaw === null ? null : typeof originalTextRaw === 'string' ? originalTextRaw : text
    const originalSpeaker = originalSpeakerRaw === null || originalSpeakerRaw === '' ? null : originalSpeakerRaw === undefined ? parseSpeaker(pick(r, 'speaker', 'role', 'channel')) : parseSpeaker(originalSpeakerRaw)
    const modelHasText = (originalText ?? text).trim().length > 0
    // Edited current text is allowed, but evidence always refers to original input.
    if (!modelHasText && (!acoustic || lexical || jsdCrossModal != null || conflictAlert === true || (gateBeta != null && gateBeta !== 0)))
      errors.push(`Dòng ${row}: audio-only phải có acoustic, không có lexical/JSD/conflict hoặc text gate khác 0.`)
    if (!lexical && (jsdCrossModal != null || conflictAlert === true || (gateBeta != null && gateBeta !== 0)))
      errors.push(`Dòng ${row}: thiếu lexical nhưng có metadata phụ thuộc văn bản.`)
    if (decision === 'AUTO_ACCEPT' && (!fused?.probs || !acoustic?.probs || (lexical && !lexical.probs) || conformalSet?.length !== 1 || conformalSet[0] !== fused.emotion || gateBeta == null || reliabilityScore == null || metadataStatus === 'incomplete' || abstainReason != null || conflictAlert == null))
      errors.push(`Dòng ${row}: AUTO_ACCEPT thiếu metadata hoặc singleton hợp lệ.`)
    if (decision === 'ABSTAIN' && !abstainReason) errors.push(`Dòng ${row}: ABSTAIN cần abstainReason.`)
    if (conformalSet?.length === 0 && (decision !== 'ABSTAIN' || !['CONFORMAL_EMPTY', 'MODEL_METADATA_UNAVAILABLE'].includes(abstainReason ?? ''))) errors.push(`Dòng ${row}: empty conformal set cần ABSTAIN với lý do phù hợp.`)
    if ((metadataStatus === 'complete' || metadataStatus === 'mock') && (!decision || !fused?.probs || !acoustic?.probs || (lexical && !lexical.probs) || conflictAlert == null || gateBeta == null || reliabilityScore == null || conformalSet == null)) errors.push(`Dòng ${row}: metadata complete nhưng thiếu trường contract.`)

    if (conformalSet?.length === 1 && fused && conformalSet[0] !== fused.emotion) errors.push(`Dòng ${row}: singleton không khớp fused argmax.`)
    if (metadataStatus === 'incomplete' && decision !== 'ABSTAIN') errors.push(`Dòng ${row}: metadata incomplete cần ABSTAIN.`)
    out.push({
      speaker: parseSpeaker(pick(r, 'speaker', 'role', 'channel')),
      text,
      originalText,
      originalSpeaker,
      start,
      end,
      acoustic,
      lexical,
      fused,
      gateBeta,
      jsdCrossModal,
      jsdBasis,
      asrConf,
      reliabilityScore,
      conformalSet,
      decision,
      abstainReason,
      conflictAlert,
      metadataStatus,
    })
  })

  if (errors.length) {
    throw new ImportError(
      `Tệp có ${errors.length} lỗi dữ liệu.`,
      errors.slice(0, MAX_REPORTED_ERRORS).concat(errors.length > MAX_REPORTED_ERRORS ? [`… và ${errors.length - MAX_REPORTED_ERRORS} lỗi khác.`] : []),
    )
  }
  if (out.length === 0) throw new ImportError('Tệp không chứa câu nói nào.')
  if (out.length > MAX_UTTERANCES) throw new ImportError(`Tệp có quá nhiều câu nói (tối đa ${MAX_UTTERANCES}).`)
  return out.sort((a, b) => a.start - b.start)
}

export interface ParsedFile {
  utterances: NewUtterance[]
  meta: { title?: string; agentName?: string; customerName?: string; callDate?: string }
}

export function parseUtteranceFile(buf: Buffer, filename: string, requireFused: boolean): ParsedFile {
  const text = buf.toString('utf8').replace(/^\uFEFF/, '')
  const lower = filename.toLowerCase()
  if (lower.endsWith('.csv')) {
    let rows: Raw[]
    try {
      rows = parse(text, { columns: (h: string[]) => {
        const keys = h.map((x) => x.trim().replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase())
        if (keys.some(k => !k || ['__proto__', 'constructor', 'prototype'].includes(k)) || new Set(keys).size !== keys.length) throw new ImportError('CSV có tiêu đề cột trống, trùng hoặc không hợp lệ.')
        return keys
      }, skip_empty_lines: true, trim: true, relax_column_count: false, bom: true }) as Raw[]
    } catch (e) {
      throw new ImportError(`Không đọc được tệp CSV: ${(e as Error).message}`)
    }
    if (new Set(rows.map(r => r.call_id).filter(Boolean)).size > 1) throw new ImportError('CSV chứa nhiều cuộc gọi; hãy tách theo call_id hoặc dùng JSON từng cuộc gọi.')
    return { utterances: normalizeRows(rows, requireFused), meta: {} }
  }
  if (lower.endsWith('.json')) {
    let data: unknown
    try {
      data = JSON.parse(text)
    } catch {
      throw new ImportError('Tệp JSON không hợp lệ (không phân tích được cú pháp).')
    }
    if (!data || typeof data !== 'object') throw new ImportError('Tệp JSON cần object hoặc mảng câu nói.')
    const obj = (Array.isArray(data) ? { utterances: data } : data) as Raw
    const list = (obj.utterances ?? obj.segments) as unknown
    if (!Array.isArray(list)) throw new ImportError('Tệp JSON cần có mảng "utterances".')
    const call = (typeof obj.call === 'object' && obj.call ? obj.call : obj) as Raw
    const s = (k: string) => (typeof call[k] === 'string' && call[k] ? (call[k] as string) : undefined)
    return {
      utterances: normalizeRows(list as Raw[], requireFused),
      meta: { title: s('title'), agentName: s('agentName'), customerName: s('customerName'), callDate: s('callDate') },
    }
  }
  throw new ImportError('Chỉ hỗ trợ tệp .json hoặc .csv.')
}