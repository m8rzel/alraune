// Desktop and iPhone: everything technical between two answers is one line.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Message } from '../src/shared/types'
import { groupSteps, plainStepText, stepCount, stepRows } from '../src/shared/steps'

let n = 0
const msg = (kind: string, content = '', meta: Record<string, unknown> = {}, role = 'thread') => ({ id: `m${++n}`, projectId: 'p', threadId: 't', role, kind, content, meta, createdAt: '' }) as unknown as Message
const label = (m: Message) => String(m.meta?.name ?? m.content)

/** Everything after the import of the message type. */
const body = (file: string) => {
  const lines = readFileSync(join(__dirname, '..', file), 'utf8').split('\n')
  return lines.slice(lines.findIndex((l) => l.startsWith('import type { Message }')) + 1).join('\n')
}

describe('steps line', () => {
  it('iPhone and desktop use the same logic', () => {
    expect(body('mobile/src/lib/steps.ts')).toBe(body('src/shared/steps.ts'))
  })

  const run = () => [
    msg('tool_use', '$ ls', { toolId: 1, name: 'List' }),
    msg('tool_result', 'a.ts', { toolId: 1 }),
    msg('activity', 'Tapped: iPhone 17 (4 steps)', { activity: 'simulator', steps: [1, 2, 3, 4] }),
    msg('result_files', 'Image from leitstand: sim_screenshot', { toolImages: true }),
    msg('tool_use', '$ cat', { toolId: 2, name: 'Read' }),
    msg('tool_use', '$ cat', { toolId: 3, name: 'Read' }),
    msg('tool_result', 'x', { toolId: 2 })
  ]

  it('cards and images do not break the line apart, text does', () => {
    const out = groupSteps([...run(), msg('text', 'Looks good.'), ...run()])
    expect(out.map((x) => (Array.isArray(x) ? stepCount(x) : x.content))).toEqual([3, 'Looks good.', 3])
  })

  it('errors, notes with files and other status lines stay visible; routing and work folder do not', () => {
    const out = groupSteps([
      msg('status', 'Rule', { routing: true }), msg('status', 'Folder', { workdir: 'worktree' }), 
      msg('status', 'No connection', { retry: true }), msg('error', 'Broken'), msg('result_files', 'The report', { attached: true })
    ])
    expect(out.map((x) => (x as Message).content)).toEqual(['No connection', 'Broken', 'The report'])
  })

  it('opened: plain rows, repeats counted, output with its own call', () => {
    const rows = stepRows(run(), label)
    expect(rows.map((r) => [r.label, r.count, r.details.length])).toEqual([['List', 1, 2], ['Read', 2, 3]])
  })

  it('cards alone still count and are listed', () => {
    const cards = [msg('activity', 'Clicked', { steps: [1, 2] })]
    expect(stepCount(cards)).toBe(2)
    expect(stepRows(cards, label).map((r) => r.label)).toEqual(['Clicked'])
  })

  it('progress without tool identifiers and commands', () => {
    for (const s of ['Alraune: sim_tap', 'github: get_repo', 'MCP: github → get_repo', 'ToolSearch', 'get_repo', 'Führt „npm test“ aus', 'Runs “npm test”', '', null]) expect(plainStepText(s)).toBeNull()
    for (const s of ['Schreibt …', 'Liest c.ts', 'Startet die App im Simulator', 'No connection – attempt 2 of 5']) expect(plainStepText(s)).toBe(s)
  })
})
