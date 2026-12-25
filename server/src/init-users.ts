import { loadConfig } from './config'
import { openDb } from './db'
import { initializeAuth } from './auth'
const config = loadConfig({ authDisabled: false })
const db = openDb(config.dbFile)
try {
  initializeAuth(db, config)
  console.log('Auth database initialized; existing credentials preserved.')
} finally { db.close() }
