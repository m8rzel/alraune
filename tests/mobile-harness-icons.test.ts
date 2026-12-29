// The phone app's harness logos are a generated copy of the desktop's (mobile/scripts/build-harness-icons.mjs).
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { HARNESS_LABELS } from '../src/shared/types'
import { BRAND_ICONS } from '../src/renderer/src/lib/brand-icons'
import { HARNESS_ICONS } from '../mobile/src/lib/harnessIcons'

const shapes = (svg: string) => [...svg.matchAll(/ d="([^"]+)"/g)].map((m) => m[1])

it('every harness has the same logo on the phone as on the desktop', () => {
  expect(Object.keys(HARNESS_ICONS).sort()).toEqual(Object.keys(HARNESS_LABELS).sort())
  for (const id of Object.keys(HARNESS_ICONS)) expect(shapes(HARNESS_ICONS[id]), id).toEqual(shapes(BRAND_ICONS[id].inner))
})

it('monochrome logos take the text color', () => {
  for (const [id, svg] of Object.entries(HARNESS_ICONS)) expect(svg.includes('currentColor'), id).toBe(BRAND_ICONS[id].kind === 'mono')
})

it('the app bundle names the source of the logos', () => {
  expect(readFileSync('mobile/THIRD_PARTY_NOTICES.md', 'utf8')).toContain('@lobehub/icons-static-svg')
})
