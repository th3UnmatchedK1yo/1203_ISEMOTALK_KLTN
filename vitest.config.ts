import { defineConfig } from 'vitest/config'
import path from 'node:path'

export default defineConfig({
  resolve: { alias: { '@': path.resolve(__dirname, './src') } },
  test: {
    environment: 'node',
    include: ['server/tests/**/*.test.ts', 'src/**/*.test.{ts,tsx}'],
    testTimeout: 15_000,
  },
})
