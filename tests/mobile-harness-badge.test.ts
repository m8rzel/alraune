// The phone app is in the App Store: agents are shown with neutral initials, never with vendor logos (docs/BRANDING.md).
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { BRAND_ICONS } from '../src/renderer/src/lib/brand-icons'

it('the phone app contains no vendor logo', () => {
  const root = join(__dirname, '../mobile/src')
  const code = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.tsx?$/.test(f))
    .map((f) => readFileSync(join(root, f), 'utf8'))
    .join('\n')
  for (const [id, icon] of Object.entries(BRAND_ICONS)) for (const [, d] of icon.inner.matchAll(/ d="([^"]+)"/g)) expect(code.includes(d), id).toBe(false)
})
