import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { RunaLogEntry, RunaMandate, RunaOverview } from '../mobile/src/api/contract'
import { FIGURE_SHA } from '../mobile/src/components/runa/figurePage'
import { setLocale } from '../mobile/src/i18n'
import { beatsOf, mandateState, moodOf, runaMeta, speech, splitMentions } from '../mobile/src/lib/runa'
import { keepHeldOrder } from '../mobile/src/lib/stableOrder'
import { keepHeldOrder as desktopOrder } from '../src/renderer/src/lib/heldOrder'

const NOON = new Date(2026, 11, 27, 12, 0)
const at = (h: number, min = 0) => new Date(2026, 11, 27, h, min).toISOString()
const mandate = (m: Partial<RunaMandate> = {}): RunaMandate => ({
  projectId: 'p1', role: 'review', persona: '', tone: 'clear', goal: 'It works', done: [], met: [], rights: 'nudge', maxRounds: 6, round: 0, status: 'active', note: '', lastLookAt: null, createdAt: at(8), updatedAt: at(8), ...m,
})
const entry = (e: Partial<RunaLogEntry>): RunaLogEntry => ({ id: 'x', projectId: null, kind: 'answer', text: '', createdAt: at(11), ...e })
const overview = (o: Partial<RunaOverview> = {}): RunaOverview => ({
  settings: { intervalMinutes: 30, fromHour: 7, toHour: 22, maxRunsPerDay: 20, rights: 'nudge', harness: null }, mandates: [], log: [], busy: [], nextLookAt: null, runsToday: 0, ...o,
})

describe('Runa in the phone app', () => {
  afterEach(() => setLocale('en'))

  it('shows the same figure as the desktop', () => {
    const source = readFileSync(join(__dirname, '../src/renderer/src/components/runa/figure.js'))
    expect(FIGURE_SHA, 'run: node mobile/scripts/build-runa-figure.mjs').toBe(createHash('sha256').update(source).digest('hex'))
  })

  it('says first what needs the user', () => {
    setLocale('en')
    const o = overview({ mandates: [mandate({ status: 'waiting' })], log: [entry({ projectId: 'p1', kind: 'ask', createdAt: at(11, 30) }), entry({ text: 'Old answer' })] })
    expect(speech(o, ['Shop'], 'Kim Example', NOON).head).toBe('Hello, Kim. In Shop I need you briefly.')
    expect(moodOf(o, undefined, NOON)).toBe('need')
  })

  it('shows her answer with the question until there is news', () => {
    const o = overview({ log: [entry({ text: 'All good.\nNothing is open.' }), entry({ kind: 'question', text: 'How is it going?', createdAt: at(10, 59) })] })
    expect(speech(o, [], '', NOON)).toEqual({ head: 'All good.', text: 'Nothing is open.', question: 'How is it going?' })
  })

  it('sleeps outside her hours', () => {
    expect(moodOf(overview(), undefined, new Date(2026, 11, 27, 23, 0))).toBe('sleep')
    expect(moodOf(overview(), undefined, NOON)).toBe('idle')
  })

  it('counts rounds in the state of a task', () => {
    setLocale('en')
    expect(mandateState(mandate({ round: 2 }), false)).toEqual({ label: 'Round 2 of 6', leaf: 'work' })
  })

  it('puts every look into its slot', () => {
    const beats = beatsOf([entry({ projectId: 'p1', kind: 'back', createdAt: at(7, 31) }), entry({ projectId: 'p1', kind: 'idle', createdAt: at(8, 2) })], overview().settings)
    expect(beats).toHaveLength(31)
    expect(beats.slice(0, 4).map((b) => b.kind)).toEqual([0, 2, 1, 0])
    expect(beats[30].at).toBe('22:00')
  })

  it('finds @Runa only as a word of its own', () => {
    expect(splitMentions('Hey @Runa, look')).toEqual(['Hey ', '@Runa', ', look'])
    expect(splitMentions('a@runa.de and @Runaway')).toEqual(['a@runa.de and @Runaway'])
  })

  it('takes only complete messages of hers', () => {
    expect(runaMeta({ runa: { verdict: 'fine', objections: [] } })).not.toBeNull()
    expect(runaMeta({ runa: { verdict: 'fine' } })).toBeNull()
    expect(runaMeta(undefined)).toBeNull()
  })
})

describe('calm lists in the phone app', () => {
  it('orders like the desktop', () => {
    const held = new Set(['a', 'b'])
    expect(keepHeldOrder(['b', 'c', 'a'], ['a', 'b', 'c'], held)).toEqual(['a', 'c', 'b'])
    for (const wanted of [['b', 'c', 'a'], ['new', 'b', 'a'], ['c', 'b']]) expect(keepHeldOrder(wanted, ['a', 'b', 'c'], held)).toEqual(desktopOrder(wanted, ['a', 'b', 'c'], held))
  })
})
