import { decisionPolicy } from '../../shared/decisionPolicy'
import Database from 'better-sqlite3'
import { refreshDerived } from './repo'
import fs from 'node:fs'
import path from 'node:path'

export type DB = Database.Database

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
 id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL,
 password_hash TEXT NOT NULL, display_name TEXT NOT NULL,
 role TEXT NOT NULL CHECK(role IN ('admin','qa_reviewer')), created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
 token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 expires_at TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS calls (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  agent_name TEXT NOT NULL DEFAULT '',
  customer_name TEXT NOT NULL DEFAULT '',
  call_date TEXT NOT NULL,
  duration REAL NOT NULL DEFAULT 0,
  audio_file TEXT,
  audio_name TEXT,
  audio_mime TEXT,
  peaks TEXT,
  channels INTEGER,
  source TEXT NOT NULL,
  provenance TEXT,
  speaker_source TEXT,
  agent_channel INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'queued',
  stage TEXT,
  progress INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  stage_log TEXT NOT NULL DEFAULT '[]',
  priority TEXT NOT NULL DEFAULT 'low',
  risk_score REAL,
  dominant_emotion TEXT,
  negative_ratio REAL NOT NULL DEFAULT 0,
  moment_count INTEGER NOT NULL DEFAULT 0,
  escalation_count INTEGER NOT NULL DEFAULT 0,
  recovery_count INTEGER NOT NULL DEFAULT 0,
  disagreement_count INTEGER NOT NULL DEFAULT 0,
  abstain_count INTEGER NOT NULL DEFAULT 0,
  conflict_count INTEGER NOT NULL DEFAULT 0,
  avg_confidence REAL,
  review_status TEXT NOT NULL DEFAULT 'unreviewed',
  op_status TEXT NOT NULL DEFAULT 'unassessed',
  emo_status TEXT NOT NULL DEFAULT 'unassessed',
  overall_note TEXT NOT NULL DEFAULT '',
  reviewed_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS utterances (
  call_id TEXT NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  speaker TEXT NOT NULL DEFAULT 'unknown',
  text TEXT NOT NULL,
  start REAL NOT NULL,
  end REAL NOT NULL,
  orig_text TEXT,
  orig_speaker TEXT,
  ac_emotion TEXT, ac_conf REAL, ac_probs TEXT,
  lx_emotion TEXT, lx_conf REAL, lx_probs TEXT,
  fu_emotion TEXT, fu_conf REAL, fu_probs TEXT,
  agreement TEXT,
  gate_beta REAL,
  jsd_cross_modal REAL,
  asr_conf REAL,
  reliability_score REAL,
  conformal_set TEXT,
  decision TEXT,
  abstain_reason TEXT,
  conflict_alert INTEGER CHECK (conflict_alert IN (0, 1)),
  metadata_status TEXT,
  jsd_basis TEXT,
  review_decision TEXT,
  review_emotion TEXT,
  review_note TEXT NOT NULL DEFAULT '',
  flagged INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (call_id, id)
);

CREATE TABLE IF NOT EXISTS moment_reviews (
  call_id TEXT NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
  moment_id TEXT NOT NULL,
  relevance INTEGER,
  note TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (call_id, moment_id)
);

CREATE TABLE IF NOT EXISTS audio_budget (
  user_id INTEGER NOT NULL,
  accepted_ms INTEGER NOT NULL,
  seconds INTEGER NOT NULL CHECK (seconds>0)
);
CREATE INDEX IF NOT EXISTS idx_budget_accepted ON audio_budget(accepted_ms);
CREATE INDEX IF NOT EXISTS idx_budget_user ON audio_budget(user_id,accepted_ms);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  call_id TEXT NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
  utterance_id TEXT,
  actor TEXT NOT NULL DEFAULT 'qa_reviewer',
  action TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_calls_date ON calls(call_date);
CREATE INDEX IF NOT EXISTS idx_calls_priority ON calls(priority);
CREATE INDEX IF NOT EXISTS idx_utt_call ON utterances(call_id, idx);
CREATE INDEX IF NOT EXISTS idx_audit_call ON audit_logs(call_id, created_at);
`

function ensureColumns(db: DB, table: string, cols: Array<[string, string]>): void {
  const existing = new Set(
    (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((r) => r.name),
  )
  for (const [name, ddl] of cols) {
    if (!existing.has(name)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${ddl}`)
    }
  }
}

function migrate(db: DB): void {
  ensureColumns(db, 'calls', [
    ['risk_score', 'REAL'],
    ['customer_model_seconds', 'REAL'],
    ['customer_speech_seconds', 'REAL'],
    ['follow_up', 'TEXT'],
    ['case_sheet', 'TEXT'],
    ['abstain_count', 'INTEGER NOT NULL DEFAULT 0'],
    ['conflict_count', 'INTEGER NOT NULL DEFAULT 0'],
    ['op_status', "TEXT NOT NULL DEFAULT 'unassessed'"],
    ['emo_status', "TEXT NOT NULL DEFAULT 'unassessed'"],
  ])
  ensureColumns(db, 'utterances', [
    ['ac_probs', 'TEXT'],
    ['lx_probs', 'TEXT'],
    ['fu_probs', 'TEXT'],
    ['gate_beta', 'REAL'],
    ['jsd_cross_modal', 'REAL'],
    ['asr_conf', 'REAL'],
    ['reliability_score', 'REAL'],
    ['conformal_set', 'TEXT'],
    ['decision', 'TEXT'],
    ['abstain_reason', 'TEXT'],
    ['conflict_alert', 'INTEGER CHECK (conflict_alert IN (0, 1))'],
    ['metadata_status', 'TEXT'],
    ['jsd_basis', 'TEXT'],
  ])
}

export function openDb(file: string): DB {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true })
  const db = new Database(file)
  db.function('p2_quiet', { deterministic: true }, (raw: unknown, alert: unknown, jsd: unknown) => {
    let set: unknown
    try { set=JSON.parse(String(raw)) } catch { return 0 }
    if (!Array.isArray(set)) return 0
    return Number(decisionPolicy({decision:'ABSTAIN',conformalSet:set,conflictAlert:alert===1,
      jsdCrossModal:typeof jsd==='number'?jsd:null}).action==='quiet')
  })
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  try {
    db.transaction(() => {
      db.exec(SCHEMA)
      migrate(db)
      // A real zero is a completed calculation. NULL marks a pre-upgrade row.
      // Pre-pipeline archives have no processing status or complete evidence schema.
      const columns = new Set((db.pragma('table_info(calls)') as {name:string}[]).map(c => c.name))
      if (['status','negative_ratio','dominant_emotion','updated_at'].every(name => columns.has(name))) {
        const legacy = db.prepare("SELECT id FROM calls WHERE status='ready' AND (customer_model_seconds IS NULL OR customer_speech_seconds IS NULL)").all() as {id:string}[]
        for (const {id} of legacy) refreshDerived(db, id, true)
      }
      db.exec('CREATE INDEX IF NOT EXISTS idx_calls_risk ON calls(risk_score)')
    })()
    return db
  } catch (error) {
    db.close()
    throw error
  }
}