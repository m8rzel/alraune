// Agents are shown with neutral initials, never with the logos of their makers (docs/BRANDING.md): desktop, extension, phone.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { HARNESS_INITIALS, HARNESS_LABELS } from '../src/shared/types'

const root = join(__dirname, '..')

it('every harness has its own initials', () => {
  expect(Object.keys(HARNESS_INITIALS).sort()).toEqual(Object.keys(HARNESS_LABELS).sort())
  expect(new Set(Object.values(HARNESS_INITIALS)).size).toBe(Object.keys(HARNESS_LABELS).length)
})

it('the phone app uses the same initials', () => {
  const block = /HARNESS_META[^=]*= \{([\s\S]*?)\n\}/.exec(readFileSync(join(root, 'mobile/src/lib/format.ts'), 'utf8'))![1]
  const phone = Object.fromEntries([...block.matchAll(/^\s*'?([\w-]+)'?: \{.*short: '([^']+)'/gm)].map((m) => [m[1], m[2]]))
  expect(phone).toEqual(HARNESS_INITIALS)
})

/** How the shapes of the removed logos begin. */
const LOGOS = {
  'claude-code': 'M20.998 10.949H24v3.102h-3v3',
  claude: 'M4.709 15.955l4.72-2.647.08-',
  codex: 'M8.086.457a6.105 6.105 0 013',
  openai: 'M9.205 8.658v-2.26c0-.19.072',
  gemini: 'M20.616 10.835a14.147 14.147',
  opencode: 'M16 6H8v12h8V6zm4 16H4V2h16v',
  grok: 'M9.27 15.29l7.978-5.897c.391',
  xai: 'M6.469 8.776L16.512 23h-4.46'
}

it('no vendor logo in the app, the extension, the server or the phone app', () => {
  for (const dir of ['src', 'extensions', 'server/src', 'server/web', 'mobile/src'])
    for (const f of readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' })) {
      if (!/\.(tsx?|js|cjs|mjs|html|css|svg)$/.test(f)) continue
      const code = readFileSync(join(root, dir, f), 'utf8')
      for (const [name, start] of Object.entries(LOGOS)) expect(code.includes(start), `${name} in ${dir}/${f}`).toBe(false)
    }
})
