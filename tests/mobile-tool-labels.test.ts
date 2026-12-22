import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { toolImageNote, toolLabel } from '../src/shared/tool-labels'
import { summarizeToolUse } from '../src/main/harness/util'
import { describe, expect, it } from 'vitest'

const root = join(__dirname, '..')
/** From the line after the brand import: the actual code. */
const body = (file: string) => {
  const lines = readFileSync(join(root, file), 'utf8').split('\n')
  return lines.slice(lines.findIndex((l) => l === "import { PRODUCT_NAME } from './brand'") + 1).join('\n')
}

describe('Tool names of the iPhone app', () => {
  it('is the same logic as on desktop', () => {
    expect(body('mobile/src/lib/tool-labels.ts')).toBe(body('src/shared/tool-labels.ts'))
  })
})

describe('internal server name stays invisible', () => {
  it('own tools have the same name in every spelling of the harnesses', () => {
    for (const n of ['mcp__leitstand__browser_screenshot', 'mcp_leitstand_browser_screenshot', 'leitstand__browser_screenshot', 'leitstand_browser_screenshot', 'leitstand.browser_screenshot'])
      expect(toolLabel(n)).toBe('Bildschirmfoto')
    expect(toolLabel('leitstand_neues_werkzeug')).toBe('Alraune: neues werkzeug')
    expect(summarizeToolUse('leitstand__checklist_set', {})).toBe('Alraune: checklist_set')
    expect(toolLabel('mcp__github__get_repo')).toBe('github: get repo')
  })

  it('also older lines above images', () => {
    expect(toolImageNote('Bild aus leitstand: browser_screenshot')).toBe('Bildschirmfoto')
    expect(toolImageNote('Image from leitstand: browser_screenshot')).toBe('Bildschirmfoto')
    expect(toolImageNote('Bild aus test: screenshot')).toBe('Bild aus test: screenshot')
    expect(toolImageNote('Bild aus Read')).toBe('Bild aus Read')
  })
})
