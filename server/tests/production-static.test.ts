import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { it, vi } from 'vitest'
import { makeApp } from './helpers'

it('serves the SPA from a release under ~/.local while keeping hidden files private', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'isemo-home-'))
  const release = path.join(home, '.local', 'share', 'isemotalk-web', 'release-test')
  const dist = path.join(release, 'dist')
  const html = '<!doctype html><title>Studio release</title>'
  let t: ReturnType<typeof makeApp> | undefined
  try {
    fs.mkdirSync(path.join(dist, 'assets'), { recursive: true })
    fs.writeFileSync(path.join(dist, 'index.html'), html)
    fs.writeFileSync(path.join(dist, 'assets', 'app.js'), 'export {}')
    fs.writeFileSync(path.join(dist, 'voice-v1.js'), 'export {}')
    fs.writeFileSync(path.join(dist, '.private.txt'), 'not public')
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('ISEMO_PUBLIC_ORIGIN', 'https://studio.example')
    vi.stubEnv('ISEMO_ADMIN_PASSWORD', randomUUID())
    vi.stubEnv('ISEMO_QA_PASSWORD', randomUUID())
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(release)
    t = makeApp()
    cwd.mockRestore()
    await t.api.get('/api/health').expect(200)
    for (const route of ['/', '/index.html', '/login', '/study', '/compare', '/live', '/calls/DEMO-0001']) {
      await t.api.get(route).set('Accept', 'text/html').expect('Cache-Control', 'no-cache').expect(200, html)
    }
    await t.api.head('/study').expect('Cache-Control', 'no-cache').expect(200)
    await t.api.get('/voice-v1.js').expect('Cache-Control', 'no-cache').expect(200)
    await t.api.get('/assets/app.js')
      .expect('Cache-Control', 'public, max-age=31536000, immutable').expect(200, 'export {}')
    await t.api.get('/assets/missing.js').set('Accept', 'text/html').expect(404)
    await t.api.get('/assets/missing').set('Accept', 'text/html').expect(404)
    await t.api.get('/.private.txt').expect(404)
    await t.api.get('/api/auth/me').expect(401)
  } finally {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    t?.cleanup()
    fs.rmSync(home, { recursive: true, force: true })
  }
})
