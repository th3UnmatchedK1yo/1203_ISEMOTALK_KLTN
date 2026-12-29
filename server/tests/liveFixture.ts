import type { AnalyzeResult } from '../src/inference/client'
import type { Emotion } from '../src/domain'
export const human = 'Tôi đã thử khởi động máy ba lần'
export function result(label: Emotion = 'angry', abstain = false): AnalyzeResult {
  const pred = (e: Emotion) => ({
    emotion: e,
    confidence: 0.85,
    probs: { neutral: 0.05, sad: 0.05, happy: 0.05, angry: 0.05, [e]: 0.85 },
  })
  return {
    contractVersion: 'ra_alser_v2',
    provenance: 'real',
    speakerSource: 'unassigned',
    probe: { duration: 2, sampleRate: 16000, channels: 1, peaks: [] },
    utterances: [
      { id: 'a', start: 0, end: 0.8, text: 'Xin chào', speaker: 'unknown' },
      { id: 'b', start: 1, end: 1.9, text: human, speaker: 'unknown' },
    ],
    predictions: ['a', 'b'].map((id) => {
      const fused = pred(id === 'a' ? 'neutral' : label)
      return {
        id,
        fused,
        acoustic: fused,
        lexical: fused,
        gateBeta: 0.2,
        jsdCrossModal: 0.1,
        asrConf: 0.9,
        reliabilityScore: 0.6,
        metadataStatus: 'complete',
        conflictAlert: abstain,
        decision: abstain ? 'ABSTAIN' : 'AUTO_ACCEPT',
        abstainReason: abstain ? 'CONFORMAL_AMBIGUOUS_AND_MODAL_CONFLICT' : null,
        conformalSet: abstain ? ['neutral', 'angry'] : [fused.emotion],
      }
    }),
  }
}
