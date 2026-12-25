import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const cwd = fileURLToPath(new URL('../inference/', import.meta.url))
const venv = cwd + (process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python')
const python =
  process.env.ISEMO_PYTHON || (existsSync(venv) ? venv : process.platform === 'win32' ? 'python' : 'python3')
const args =
  process.argv[2] === 'test'
    ? ['pytest', '-q']
    : ['uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', '8001']
const result = spawnSync(python, ['-m', ...args], { cwd, stdio: 'inherit' })
if (result.error) throw result.error
process.exitCode = result.status ?? 1
