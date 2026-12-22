import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

const here = import.meta.dirname

export default defineConfig({
  resolve: {
    alias: [
      { find: '@alraune/protocol', replacement: resolve(here, '../packages/protocol/src/index.ts') },
      // packages/protocol has no node_modules of its own – the packages come from server/node_modules
      { find: /^libsodium-wrappers-sumo$/, replacement: resolve(here, 'node_modules/libsodium-wrappers-sumo') },
      { find: /^@scure\/bip39(.*)$/, replacement: resolve(here, 'node_modules/@scure/bip39') + '$1' },
    ],
  },
  test: {
    root: here,
    include: ['test/**/*.test.ts'],
    environment: 'node',
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
})
