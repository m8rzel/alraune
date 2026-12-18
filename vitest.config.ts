import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@shared': resolve('src/shared'), '@protocol': resolve('packages/protocol/src') } },
  test: { include: ['tests/**/*.test.ts'], environment: 'node', pool: 'forks', testTimeout: 30000 }
})
