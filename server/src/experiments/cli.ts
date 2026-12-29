import { main } from './run'
main().catch((e) => {
  console.error('[STOP]', e instanceof Error ? e.message : 'Cannot run experiment')
  process.exitCode = 1
})
