import fs from 'node:fs'
import path from 'node:path'

const inside = (root: string, file: string): boolean => {
  const rel = path.relative(root, file)
  return !!rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

/** Resolve only a regular file contained in the actual uploads root, including symlink checks. */
export function resolveStoredAudio(uploadsDir: string, storedPath: string): string | null {
  try {
    const root = fs.realpathSync(uploadsDir)
    const candidate = path.resolve(root, storedPath)
    if (!inside(root, candidate)) return null
    const actual = fs.realpathSync(candidate)
    if (!inside(root, actual) || !fs.statSync(actual).isFile()) return null
    return actual
  } catch { return null }
}

/** Best effort: only remove the directory owned by this call, never the uploads root or another call. */
export function removeCallAudioDirectory(uploadsDir: string, callId: string, storedPath: string): void {
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(callId)) return
    const root = fs.realpathSync(uploadsDir)
    const dir = path.resolve(root, callId)
    const candidate = path.resolve(root, storedPath)
    if (!inside(root, dir) || path.dirname(candidate) !== dir) return
    if (!fs.existsSync(dir)) return
    if (fs.lstatSync(dir).isSymbolicLink() || fs.realpathSync(dir) !== dir) return
    fs.rmSync(dir, { recursive: true, force: true })
  } catch (error) { console.error('[audio cleanup]', error) }
}
