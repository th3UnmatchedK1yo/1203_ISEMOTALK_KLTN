// Operator-only CLI. No endpoint, inference, uploads, transcript or per-call identifiers in output.
import Database from 'better-sqlite3'
import { readFileSync } from 'node:fs'
import { getCallDetail } from './repo'
import { studyPacket } from './studyPacket'
import { trialExposure } from '../../shared/study'

function empty() {
  return {
    total: 0,
    excluded: 0,
    eligible: 0,
    added: 0,
    extended: 0,
    keywordsOnly: 0,
    neither: 0,
    unknownRole: 0,
    fallback: 0,
    noCustomer: 0,
  }
}

function census(path: string, calls?: string) {
  const db = new Database(path, { readonly: true, fileMustExist: true })
  try {
    db.pragma('query_only = ON')
    const ids = calls
      ? readFileSync(calls, 'utf8')
          .split(/\r?\n/)
          .map((x) => x.trim())
          .filter(Boolean)
      : (db.prepare('SELECT id FROM calls ORDER BY id').all() as { id: string }[]).map((x) => x.id)
    if (new Set(ids).size !== ids.length || ids.some((id) => !/^\w[\w-]{0,79}$/.test(id)))
      throw Error('Invalid codes')
    const cohorts = new Map<string, ReturnType<typeof empty>>()
    let missing = 0
    const load = db.transaction((id: string) => getCallDetail(db, id))
    for (const id of ids) {
      const c = load(id)
      if (!c) {
        missing++
        continue
      }
      const source = c.provenance ?? 'unknown'
      const stats = cohorts.get(source) ?? empty()
      cohorts.set(source, stats)
      stats.total++
      const trial = studyPacket(c, 'D', true)
      if (!trial) {
        stats.excluded++
        continue
      }
      const counts = trialExposure(trial)!
      stats.eligible++
      if (counts.emotion) stats.added++
      else if (counts.text) stats.keywordsOnly++
      else stats.neither++
      if (counts.extra_seconds > 0) stats.extended++
      if (counts.unknown) stats.unknownRole++
      if (counts.unassigned_text) stats.fallback++
      if (!counts.customers) stats.noCustomer++
    }
    return {
      requested: ids.length,
      missing,
      cohorts: Object.fromEntries(
        Array.from(cohorts, ([key, s]) => [
          key,
          { ...s, added_pct: s.eligible ? Number(((100 * s.added) / s.eligible).toFixed(2)) : null },
        ]),
      ),
    }
  } finally {
    db.close()
  }
}
try {
  if (process.argv.length < 3 || process.argv.length > 4) throw Error()
  console.log(JSON.stringify(census(process.argv[2], process.argv[3]), null, 2))
} catch {
  console.error(
    'Check database path, read access and unique call codes. Usage: node --import tsx server/src/study-census.ts DATABASE [calls.txt]',
  )
  process.exitCode = 1
}
