import fs from 'node:fs'
import path from 'node:path'
export function cleanupStaleUploads(uploadsDir: string): number {
  const root = fs.realpathSync(uploadsDir)
  const dir = path.join(root, '.tmp')
  if (!fs.existsSync(dir)) return 0
  if (!fs.lstatSync(dir).isDirectory() || fs.realpathSync(dir) !== dir) throw new Error('Unsafe upload temporary directory')
  let removed = 0
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.(wav|mp3|m4a|json|csv)$/i.test(entry.name)) continue
    fs.unlinkSync(path.join(dir, entry.name)); removed++
  }
  return removed
}
