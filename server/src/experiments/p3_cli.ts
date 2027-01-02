import { readFileSync } from 'node:fs'
import { summarizeCall, type Sample } from './p3'
const calls: Sample[] = JSON.parse(readFileSync(0, 'utf8'))
process.stdout.write(JSON.stringify(calls.map(summarizeCall)))
