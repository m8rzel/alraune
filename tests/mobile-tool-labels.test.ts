import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(__dirname, '..')
/** Ab der Zeile nach dem Brand-Import: der eigentliche Code. */
const body = (file: string) => {
  const lines = readFileSync(join(root, file), 'utf8').split('\n')
  return lines.slice(lines.findIndex((l) => l === "import { PRODUCT_NAME } from './brand'") + 1).join('\n')
}

describe('Werkzeug-Namen der iPhone-App', () => {
  it('ist dieselbe Logik wie am Desktop', () => {
    expect(body('mobile/src/lib/tool-labels.ts')).toBe(body('src/shared/tool-labels.ts'))
  })
})
