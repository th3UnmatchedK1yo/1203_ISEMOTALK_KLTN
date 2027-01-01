import { isHeld, metadataDigest, proposals as predictRoles } from './roles'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { parse } from 'csv-parse/sync'
import { stringify } from 'csv-stringify/sync'
import { collectCues } from '../../../shared/workflow'
import { detectMoments, type Utterance, EMOTIONS } from '../domain'
import { check, digest, readCorpus, sample } from './corpus'
import { assistedTurns, observation, summarize } from './metrics'

type Truth = { speaker: string; emotion: string; start: string; end: string }
const read = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'))
type FileData = {
  hash: string
  turns: Utterance[]
  o: { seconds: number; truth: boolean; group: string; ms: number }
}
export function funnel(ts: Utterance[]) {
  const kh = ts.filter((t) => t.speaker === 'customer'),
    ok = kh.filter((t) => t.decision === 'AUTO_ACCEPT' && t.fused)
  const moments = detectMoments(ts),
    cues = collectCues(ts, moments, true, true)
  return {
    turns: ts.length,
    assigned: ts.filter((t) => t.speaker !== 'unknown').length,
    customers: kh.length,
    usable: ok.length,
    negative: ok.filter((t) => ['sad', 'angry'].includes(t.fused!.emotion)).length,
    events: moments.filter((m) => ['escalation', 'sustained_negative'].includes(m.type)).length,
    emotion: cues.filter((t) => t.source === 'emotion').length,
    prompts: cues.filter((t) => t.reviewOnly).length,
    text: cues.filter((t) => t.source === 'text').length,
  }
}

export function calibration(rows: { turn: Utterance; gold: string }[]) {
  const data = rows.filter((r) => r.turn.fused && EMOTIONS.some((e) => e === r.gold))
  const groups = [
    ['forced', data],
    ['auto', data.filter((r) => r.turn.decision === 'AUTO_ACCEPT')],
    ['abstain', data.filter((r) => r.turn.decision === 'ABSTAIN')],
  ] as const
  return groups.map(([name, group]) => {
    const errors = group.filter((r) => r.turn.fused!.emotion !== r.gold).length
    const bins = Array.from({ length: 10 }, () => ({ total: 0, correct: 0, sum: 0 }))
    for (const { turn: t, gold } of group) {
      const p = t.fused!,
        bin = bins[Math.min(9, Math.floor(10 * p.confidence))]
      bin.total++
      bin.sum += p.confidence
      bin.correct += Number(p.emotion === gold)
    }
    return {
      name,
      n: group.length,
      errors,
      risk: group.length ? errors / group.length : null,
      ece: group.length ? bins.reduce((n, b) => n + Math.abs(b.correct - b.sum), 0) / group.length : null,
    }
  })
}

export function audit(root: string, input: string, out: string, truthFile?: string) {
  process.umask(0o077)
  const report = read(path.join(input, 'evaluation.json'))
  check(
    report.kind === 'onevoice' && report.revision === path.basename(root) && report.n <= 32,
    'Expected matching OneVoice kit',
  )
  const { data, csvHash } = readCorpus(root, 'onevoice', 'synthetic')
  if (report.holdout) check(csvHash === metadataDigest, 'Expected pinned OneVoice held-out pool')
  const pool = report.holdout ? data.filter((x) => isHeld(x.scenario ?? '')) : data
  const entries = sample(pool, report.n, report.seed)
  const source = digest(
    JSON.stringify([
      csvHash,
      entries.map((t) => [t.id, t.externalSha256 ?? digest(fs.readFileSync(t.file))]),
      'onevoice',
      'synthetic',
      report.seed,
      report.revision,
    ]),
  )
  check(source === report.fingerprint, 'Pilot fingerprint or corpus changed')
  const ids = fs.readFileSync(path.join(input, 'pilot/calls.txt'), 'utf8').trim().split(/\r?\n/)
  check(entries.map((x) => x.id).join(',') === ids.join(','), 'Pilot selection changed')
  check(!fs.existsSync(out), 'Choose a new output folder')
  const labels = new Map<string, Truth>()
  if (truthFile) {
    const rows = parse(fs.readFileSync(truthFile), {
      columns: true,
      bom: true,
      skip_empty_lines: true,
      trim: true,
    }) as {
      call: string
      turn: string
      speaker: string
      emotion: string
      run: string
      start: string
      end: string
    }[]
    for (const r of rows) {
      const key = r.call + '/' + r.turn
      check(
        !labels.has(key) &&
          r.run === report.fingerprint &&
          ['agent', 'customer', 'unknown'].includes(r.speaker) &&
          ['', 'unclear', ...EMOTIONS].includes(r.emotion),
        'Check role sheet or fingerprint',
      )
      labels.set(key, r)
    }
  }
  const python = process.env.ISEMO_LAB_PYTHON || 'python3'
  const inference = spawnSync(python, ['-I', 'scripts/mono_pilot.py', input], {
    encoding: 'utf8',
    timeout: 240000,
    maxBuffer: 16 * 1024 * 1024,
  })
  check(
    inference.status === 0,
    'Cannot process pilot WAVs. Check ISEMO_LAB_PYTHON, NumPy and pilot file hashes.',
  )
  const proposals = JSON.parse(inference.stdout) as Record<
    string,
    { cluster: number; role: Utterance['speaker'] }[]
  >
  const blank = [],
    gold: { turn: Utterance; gold: string }[] = []
  const files = entries.map((e, i) => {
    const f: FileData = read(path.join(input, e.id + '-clean.json'))
    check(
      f.turns.length === proposals[e.id].length && f.o.group === e.group && f.o.truth === e.truth,
      'Inconsistent pilot',
    )
    const worker = f.turns,
      reference = assistedTurns(worker, e.refs).mapped
    const spectral = worker.map((t, j) => ({
      ...t,
      speaker: t.speaker === 'unknown' ? proposals[e.id][j].role : t.speaker,
    }))
    const lexical = predictRoles(worker)
    const hybrid = predictRoles(
      worker,
      proposals[e.id].map((t) => t.cluster),
    )
    const verified = worker.map((t, j) => {
      const key = e.id + '/' + (j + 1)
      const row = labels.get(key)
      check(!truthFile || row, 'Missing ground truth for ' + key)
      if (row) {
        check(
          row.start !== '' && row.end !== '' && Number(row.start) === t.start && Number(row.end) === t.end,
          'Mismatched turn times',
        )
        gold.push({ turn: t, gold: row.emotion })
      }
      return { ...t, speaker: (row?.speaker ?? 'unknown') as Utterance['speaker'] }
    })
    return { e, f, i, worker, reference, spectral, lexical, hybrid, verified }
  })
  for (const { e, worker } of files)
    for (const [j, t] of worker.entries())
      blank.push({
        run: report.fingerprint,
        call: e.id,
        turn: j + 1,
        start: t.start,
        end: t.end,
        speaker: '',
        emotion: '',
      })
  check(!truthFile || labels.size === blank.length, 'Unexpected labels')
  const modes = (['worker', 'spectral', 'lexical', 'hybrid', 'reference', 'verified'] as const).filter(
    (k) => k !== 'verified' || !!truthFile,
  )
  const methods = modes.map((method) => {
    const xs = files.map((x) =>
      observation(x[method], x.e.group, x.e.truth, [], null, x.f.o.ms, x.f.o.seconds),
    )
    const diagnostics = files.map((x) => funnel(x[method]))
    const total = (k: keyof ReturnType<typeof funnel>) => diagnostics.reduce((n, r) => n + r[k], 0)
    const comparison = summarize(xs, 'clean', 'onevoice').attention!.raw
    const overlap = files
      .flatMap((x) => x[method].map((t, j) => ({ guess: t.speaker, verified: x.verified[j].speaker })))
      .filter((r) => r.verified !== 'unknown')
    const assigned = overlap.filter((r) => r.guess !== 'unknown')
    return {
      method,
      turns: total('turns'),
      assigned: total('assigned'),
      customers: total('customers'),
      usable: total('usable'),
      negative: total('negative'),
      events: total('events'),
      emotion: total('emotion'),
      prompts: total('prompts'),
      cueCalls: diagnostics.filter((x) => x.emotion > 0).length,
      roleGold: overlap.length,
      roleCompared: assigned.length,
      roleCorrect: assigned.filter((r) => r.guess === r.verified).length,
      comparison,
    }
  })
  const result = {
    schema: 'isemotalk.pilot.v1',
    base: report.build,
    build: process.env.ISEMO_LAB_BUILD ?? 'local',
    csvHash,
    source: report.fingerprint,
    n: files.length,
    methods,
    calibration: calibration(gold),
  }
  fs.mkdirSync(out, { mode: 0o700 })
  const write = (file: string, value: unknown) =>
    fs.writeFileSync(path.join(out, file), JSON.stringify(value, null, 2), { flag: 'wx' })
  write('diagnostics.json', result)
  fs.writeFileSync(path.join(out, 'roles.csv'), stringify(blank, { header: true }), { flag: 'wx' })
  const triage = files.flatMap((x) =>
    x.worker.map((t, j) => ({
      call: x.e.id,
      turn: j + 1,
      start: t.start,
      end: t.end,
      decision: t.decision,
      reason: t.abstainReason,
      conflict: t.conflictAlert === true,
      cluster: proposals[x.e.id][j].cluster,
      role: x.spectral[j].speaker,
    })),
  )
  write(
    'review-private.json',
    triage
      .filter((t) => t.conflict || t.decision === 'ABSTAIN' || t.role === 'unknown')
      .sort((a, b) => Number(b.conflict) - Number(a.conflict)),
  )
  // No reference-assisted roles or emotion gold in the study. Keep the same words on both arms.
  const mode = truthFile ? 'verified' : 'worker'
  const cases = files.map((x) => {
    const ts = x[mode],
      cues = collectCues(ts, detectMoments(ts), true, true)
    return {
      id: x.e.id,
      hash: x.f.hash,
      duration: x.f.o.seconds,
      turns: ts.map(({ id, text, start, end, speaker }) => ({ id, text, start, end, speaker })),
      cues,
    }
  })
  const studyReady = cases.length >= 2 && cases.some((x) => x.cues.some((c) => c.source === 'emotion'))
  if (studyReady) {
    const study = digest(JSON.stringify([mode, cases]))
    for (const [i, arm] of ['C', 'D'].entries()) {
      // Same call pool and sequence. Distinct reviewers per arm, one packet per reviewer.
      const items = cases.map((c) => ({ ...c, cues: c.cues.filter((h) => i === 1 || h.source === 'text') }))
      write('session-' + arm + '.json', {
        schema: 'isemotalk.session.v1',
        arm,
        study,
        roleSource: mode,
        items,
      })
    }
    write('key-private.json', {
      study,
      roleSource: mode,
      calls: cases.map(({ id, duration }) => ({ id, duration })),
    })
  }
  console.table(methods.map(({ comparison, ...m }) => ({ ...m, won: comparison.won, lost: comparison.lost })))
  console.log('Calibration', result.calibration)
  console.log(
    studyReady
      ? 'Signals differ. Check the session length before recruiting reviewers.'
      : '[HOLD] C and D expose identical hints. No session packets generated.',
  )
  return result
}
