import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@shared': resolve('src/shared'), '@protocol': resolve('packages/protocol/src') } },
  test: {
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/setup-locale.ts'],
    environment: 'node',
    pool: 'forks',
    testTimeout: 30000,
    // Wie eine Test-Instanz: Harness-CLIs nur als Ersatz-Harness; echte Live-Tests nur mit LEITSTAND_ALLOW_REAL_HARNESS=1
    env: { LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: resolve('scripts/fake-harness') }
  }
})
