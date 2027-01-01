import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { samples, preview } from '../../../shared/tone'
import { HttpInferenceClient } from '../inference/client'
import { originalTurns } from './metrics'
import { check, digest } from './corpus'
async function main() {
  process.umask(0o077)
  const home = process.env.HOME!
  const key = fs.readFileSync(path.join(home, '.config/isemotalk/inference.key'), 'utf8').trim()
  check(key, 'Missing worker credential')
  const client = new HttpInferenceClient('http://127.0.0.1:18801', key)
  const health = await client.health()
  check(
    health.mode === 'real' &&
      health.components.ser.ready &&
      health.components.ser.verified &&
      health.components.asr.ready,
    'Need verified worker',
  )
  const rows: Record<string, unknown> = {}
  for (const [name, hash] of Object.entries(samples)) {
    const filePath = path.resolve('public/tone-' + name + '.wav')
    check(digest(fs.readFileSync(filePath)) === hash, 'Unexpected tone file')
    const response = await client.analyze({
      jobId: randomUUID().replaceAll('-', ''),
      filePath,
      fileName: 'sample.wav',
      mimeType: 'audio/wav',
      agentChannel: 0,
    })
    check(response.provenance === 'real', 'No mock results')
    const turns = originalTurns(response)
    check(turns.length, 'No detected voice')
    const top = turns[0].fused?.emotion
    rows[name] = {
      hash,
      label:
        top && turns.every((t) => t.decision === 'AUTO_ACCEPT' && t.fused?.emotion === top) ? top : 'abstain',
    }
  }
  check(preview(rows), 'Invalid prediction')
  const dst = path.join(home, 'isemotalk-prod-data', 'demo-tones-v1.json')
  const file = dst + '.' + randomUUID()
  fs.writeFileSync(file, JSON.stringify(rows), { flag: 'wx', mode: 0o600 })
  fs.renameSync(file, dst)
  console.log('[PASS] Static results for two synthetic examples', preview(rows))
}
main().catch((e) => {
  console.error('[STOP]', e instanceof Error ? e.message : 'Failed tone experiment')
  process.exitCode = 1
})
