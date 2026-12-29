import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@shared': resolve('src/shared'), '@protocol': resolve('packages/protocol/src') } },
  test: {
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/setup-child-processes.ts', 'tests/setup-locale.ts'],
    environment: 'node',
    pool: 'forks',
    testTimeout: 30000,
    // Like a test instance: harness CLIs only as substitute harness; real live tests only with LEITSTAND_ALLOW_REAL_HARNESS=1
    env: { LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: resolve('scripts/fake-harness') }
  }
})
