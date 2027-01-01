import { createHash } from 'node:crypto'
import model from './role-vi.json'
import type { Speaker } from '../domain'

const hash = (s: string) => createHash('sha256').update(s).digest()
const scenarios = new Set(model.heldScenarios)
export const isHeld = (scenario: string) => scenarios.has(hash(scenario).toString('hex').slice(0, 16))
export const metadataDigest = model.sha256
export const roleEvaluation = model.evaluation

// Suggestions only. Never mutate a worker turn or feed proposed roles to production QA.
export function proposeRole(text: string): Speaker {
  const words =
    text
      .toLowerCase()
      .normalize('NFC')
      .match(/[\p{L}\p{N}]+/gu) ?? []
  if (words.length < 3 || words.length > 512) return 'unknown'
  const features = new Set<number>()
  const add = (s: string) => features.add(hash(s).readUInt32BE() % model.weights.length)
  words.forEach((word, i) => {
    add(word)
    if (i) add(words[i - 1] + ' ' + word)
  })
  let score = model.bias
  for (const k of features) score += model.weights[k]
  return Math.abs(score) < Math.log(9) ? 'unknown' : score > 0 ? 'customer' : 'agent'
}

export function proposals<T extends { speaker: Speaker; text: string }>(turns: T[], clusters?: number[]) {
  const guesses = turns.map((t) => (t.speaker === 'unknown' ? proposeRole(t.text) : t.speaker))
  // A spectral cluster is not an identity. Propagate only consistent, opposing
  // anchors with at least two supporting turns per voice, never across calls.
  const votes = [0, 1].map((c) => guesses.filter((v, i) => clusters?.[i] === c && v !== 'unknown'))
  const oriented =
    votes.every((list) => list.length >= 2 && new Set(list).size === 1) && votes[0][0] !== votes[1][0]
  return turns.map((t, i) => {
    const c = clusters?.[i]
    const speaker = oriented && (c === 0 || c === 1) && guesses[i] === 'unknown' ? votes[c][0] : guesses[i]
    return { ...t, speaker }
  })
}
