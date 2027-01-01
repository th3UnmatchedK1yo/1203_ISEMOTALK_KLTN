import { createHash } from 'node:crypto'
import { protocol, legacyProtocol, type Arm, type Trial } from '../../shared/study'
import { collectCues } from '../../shared/workflow'
import { detectMoments } from './domain'
import type { CallDetail } from './repo'

// Use the same frozen input for viewer, experiment and offline counts. Do not copy human reviews.
export function studyPacket<T extends boolean>(c: CallDetail, arm: Arm, current: T) {
  if (c.status !== 'ready' || !c.audioUrl || !c.duration) return null
  const version = (current ? protocol : legacyProtocol) as T extends true
    ? Trial['protocol']
    : typeof legacyProtocol
  const raw = c.utterances.map((u) => ({
    ...u,
    text: u.originalText ?? u.text,
    speaker: u.originalSpeaker ?? u.speaker,
    textEdited: false,
    speakerEdited: false,
    flagged: false,
    review: { decision: null, emotion: null, note: '' },
  }))
  if (
    !raw.some((u) => u.text.trim()) ||
    c.utterances.some((u) => c.version > 1 && (u.originalText == null || u.originalSpeaker == null))
  )
    return null
  const turns =
    arm === 'A' ? [] : raw.map(({ id, start, end, text, speaker }) => ({ id, start, end, text, speaker }))
  const cues =
    arm === 'D'
      ? collectCues(raw, detectMoments(raw), current, current)
      : arm === 'C'
        ? collectCues(raw, [], current)
        : []
  const snapshot = createHash('sha256')
    .update(
      JSON.stringify([
        version,
        c.id,
        c.duration,
        c.provenance,
        raw.map((u) => [u.id, u.start, u.end, u.speaker, u.text, u.decision, u.fused]),
        ...(current
          ? [
              'review-cues-v1',
              raw.map((u) => [u.conformalSet, u.jsdCrossModal, u.conflictAlert, u.metadataStatus]),
            ]
          : []),
      ]),
    )
    .digest('hex')
  return {
    protocol: version,
    snapshot,
    arm,
    audio: c.audioUrl,
    provenance: c.provenance,
    duration: c.duration,
    turns,
    cues,
  }
}
