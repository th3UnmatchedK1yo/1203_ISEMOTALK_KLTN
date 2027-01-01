import path from 'node:path'
import fs from 'node:fs'
import { audit } from './pilot'
try {
  const [dir, out, truth] = process.argv.slice(2)
  if (!dir || !out) throw Error('Need pilot directory and new output directory')
  const base = path.join(process.env.HOME!, '.cache/huggingface/hub/datasets--nhatminh--OneVoice/snapshots')
  const rev = fs.readdirSync(base).filter((p) => /^efda4f27a33e[a-f0-9]*$/.test(p))
  if (rev.length !== 1) throw Error('Missing pinned OneVoice revision')
  audit(path.join(base, rev[0]), path.resolve(dir), path.resolve(out), truth)
} catch (e) {
  console.error('[STOP]', e instanceof Error ? e.message : 'Invalid pilot')
  process.exitCode = 1
}
