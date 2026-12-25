import fs from 'node:fs'
import { createApp } from './app'
import { loadConfig } from './config'
import { openDb } from './db'
import { HttpInferenceClient } from './inference/client'
import { Pipeline } from './pipeline'
import { cleanupStaleUploads } from './startup-cleanup'

const config = loadConfig({authDisabled:false})
fs.mkdirSync(config.uploadsDir, { recursive: true })
const db = openDb(config.dbFile)
const client = new HttpInferenceClient(config.inferenceUrl, config.inferenceApiKey)
const pipeline = new Pipeline(db, config, client, (m, e) => console.error(`[pipeline] ${m}`, e ?? ''))
const app = createApp({ db, config, client, pipeline })
const server = app.listen(config.port, config.host, () => {
  // Resume only after successfully binding our port.
  cleanupStaleUploads(config.uploadsDir)
  pipeline.resume()
  console.log(`[api] http://${config.host}:${config.port}  db=${config.dbFile}  inference=${config.inferenceUrl} (${config.inferenceTransport})`)
})

let shuttingDown = false
const shutdown = () => {
  if (shuttingDown) return
  shuttingDown = true
  server.close(() => {
    // Do not close SQLite under an active asynchronous inference job.
    void pipeline.onIdle().then(() => { db.close(); process.exitCode = 0 }).catch((error) => {
      console.error('[shutdown]', error)
      process.exitCode = 1
    })
  })
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)