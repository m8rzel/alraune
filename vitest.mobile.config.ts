import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@': resolve('mobile/src'), react: resolve('node_modules/react'), 'react-native': resolve('mobile/node_modules/react-native'), 'lucide-react-native': resolve('mobile/node_modules/lucide-react-native') } },
  test: { include: ['tests/**/*.mobile-test.ts'], environment: 'node' }
})
