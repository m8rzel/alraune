import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { UiEvent } from '@shared/types'
import { appControlStatus, axPress, axTree, describeAppControl, listApps, NotBuiltError, setTrustCheck } from '../src/main/accessibility/app-control'
import { internal } from '../src/main/bus'
import { getRepo, initContext } from '../src/main/context'
import { answerDecision } from '../src/main/services/decisions'

let projectId: string
let threadId: string
let answers: string[] = []
const questions: string[] = []

beforeAll(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-ax-')), deviceName: 'Test' })
  projectId = getRepo().createProject({ name: 'Demo', path: '/tmp' }).id
  threadId = getRepo().createThread({ projectId, title: 'Mail sortieren', harness: 'claude-code', status: 'running' }).id
  internal.on('ui', (e: UiEvent) => {
    if (e.type !== 'decision.updated') return
    const d = getRepo().getDecision(e.decisionId)
    if (!d || d.status !== 'open') return
    questions.push(d.question)
    const a = answers.shift()
    if (a) setTimeout(() => answerDecision(d.id, a), 0)
  })
})
afterAll(() => setTrustCheck(null))

describe('App-Steuerung (Gerüst)', () => {
  it('beschreibt, was fehlt', () => {
    expect(describeAppControl({ platform: 'linux', trusted: null })).toMatchObject({ supported: false, trusted: false, actionsBuilt: false })
    const no = describeAppControl({ platform: 'darwin', trusted: false })
    expect(no.trusted).toBe(false)
    expect(no.missing[0]).toMatch(/Bedienungshilfen/)
    const yes = describeAppControl({ platform: 'darwin', trusted: true })
    expect(yes.trusted).toBe(true)
    expect(yes.missing).toEqual(['Die Aktionen (Apps auflisten, Bedienbaum lesen, Knöpfe drücken) sind noch nicht gebaut.'])
  })

  it('prüft nur – die Prüffunktion bekommt kein "fragen"', () => {
    let calls = 0
    setTrustCheck(() => {
      calls++
      return false
    }, 'darwin')
    expect(appControlStatus().trusted).toBe(false)
    expect(calls).toBe(1)
  })

  it('ohne Berechtigung: keine Karte, klare Meldung', async () => {
    setTrustCheck(() => false, 'darwin')
    await expect(axTree({ projectId, threadId }, 'Mail')).rejects.toThrow(/Berechtigung fehlt/)
    expect(questions).toHaveLength(0)
  })

  it('mit Berechtigung: erst Rechte-Karte, dann "noch nicht gebaut"', async () => {
    setTrustCheck(() => true, 'darwin')
    answers = ['o3']
    await expect(axPress({ projectId, threadId }, 'Mail', '0/1')).rejects.toThrow(/abgelehnt/)
    expect(questions[0]).toBe('Thread „Mail sortieren“ will die App „Mail“ steuern: Element 0/1 drücken')
    answers = ['o2']
    await expect(axTree({ projectId, threadId }, 'Mail')).rejects.toThrow(NotBuiltError)
    // "für diesen Thread" gemerkt: keine zweite Karte
    await expect(axTree({ projectId, threadId }, 'Mail')).rejects.toThrow(/noch nicht gebaut/)
    expect(questions).toHaveLength(2)
    await expect(listApps()).rejects.toThrow(/noch nicht gebaut/)
  })
})
