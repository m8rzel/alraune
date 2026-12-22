// Inkognito-Chat: nichts landet in der Datenbank oder auf dem Bus, Folge-Nachrichten setzen die Sitzung fort,
// Verlassen und der Start nach einem Absturz löschen genau die Sitzungsdateien der Harness (Temp-HOME, Ersatz-Harness).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { HarnessId, UiEvent } from '@shared/types'
import { addUiSink, addWindowSink, internal } from '../src/main/bus'
import { getCtx, getRepo, initContext } from '../src/main/context'
import { setAdapterForTests } from '../src/main/harness/registry'
import type { HarnessAdapter, HarnessEvent, HarnessRun, HarnessRunInput } from '../src/main/harness/types'
import { AsyncQueue } from '../src/main/harness/util'
import {
  cleanupLeftoverIncognito,
  endIncognito,
  getIncognito,
  incognitoCount,
  readPending,
  sendIncognito,
  setIncognitoForTests,
  startIncognito
} from '../src/main/incognito/chat'
import { claudeProjectDirName, incognitoLeftoverPaths, isIncognitoCwd, removeIncognitoLeftovers } from '../src/main/incognito/session-files'

/** Ersatz-Harness: meldet je Lauf eine Sitzung, schreibt wie Claude Code eine Sitzungsdatei ins Temp-HOME und antwortet. */
class FakeAdapter implements HarnessAdapter {
  inputs: HarnessRunInput[] = []
  constructor(
    readonly id: HarnessId,
    private home: string
  ) {}
  async detect() {
    return { id: this.id, label: 'Fake', installed: true, binaryPath: null, version: '1', loggedIn: true, plan: null, status: 'connected' as const, detail: null, models: [] }
  }
  start(input: HarnessRunInput): HarnessRun {
    this.inputs.push(input)
    const sid = input.resumeSessionId ?? `sess-${this.inputs.length}-aaaaaaaa`
    const dir = join(this.home, '.claude', 'projects', claudeProjectDirName(input.location.cwd))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `${sid}.jsonl`), `{"prompt":${JSON.stringify(input.prompt)}}\n`, { flag: 'a' })
    const q = new AsyncQueue<HarnessEvent>()
    const script: HarnessEvent[] = [
      { type: 'session', sessionId: sid },
      { type: 'text', text: 'Ant', partial: true },
      { type: 'text', text: 'wort', partial: true },
      { type: 'text', text: `Antwort auf ${input.prompt}` },
      { type: 'result', text: `Antwort auf ${input.prompt}` },
      { type: 'exit', code: 0 }
    ]
    void (async () => {
      for (const e of script) {
        await new Promise((r) => setTimeout(r, 2))
        q.push(e)
      }
      q.close()
    })()
    return {
      events: q,
      stop: async () => {
        q.push({ type: 'exit', code: null })
        q.close()
      }
    }
  }
}

const IDS: HarnessId[] = ['claude-code', 'codex', 'gemini', 'grok', 'opencode']

/** Zeilen aller Tabellen der Datenbank */
function rowCounts(): Record<string, number> {
  const db = getRepo().db
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]
  return Object.fromEntries(tables.map((t) => [t.name, (db.prepare(`SELECT COUNT(*) AS n FROM "${t.name}"`).get() as { n: number }).n]))
}

const waitIdle = async (id: string) => {
  for (let i = 0; i < 400; i++) {
    const c = getIncognito(id)
    if (c && c.status !== 'running') return c
    await new Promise((r) => setTimeout(r, 5))
  }
  throw new Error('Lauf endet nicht')
}

let home: string
let fake: FakeAdapter
let bus: UiEvent[]
let windows: UiEvent[]
let offs: Array<() => void>

beforeEach(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-ink-data-')), deviceName: 'test' })
  home = mkdtempSync(join(tmpdir(), 'leitstand-ink-home-'))
  setIncognitoForTests({ cleanup: { home, env: {} }, tmpBase: mkdtempSync(join(tmpdir(), 'leitstand-ink-tmp-')) })
  fake = new FakeAdapter('claude-code', home)
  for (const id of IDS) setAdapterForTests(id, id === 'claude-code' ? fake : new FakeAdapter(id, home))
  bus = []
  windows = []
  const onInternal = (e: UiEvent) => bus.push(e)
  internal.on('ui', onInternal)
  offs = [addUiSink((e) => bus.push(e)), addWindowSink((e) => windows.push(e)), () => internal.off('ui', onInternal)]
})

afterEach(() => {
  for (const off of offs) off()
  for (const id of IDS) setAdapterForTests(id, null)
  setIncognitoForTests({})
})

describe('Inkognito-Chat', () => {
  it('zwei Nachrichten: nichts in der Datenbank, nichts auf dem Bus, zweite Nachricht setzt die Sitzung fort', async () => {
    const before = rowCounts()
    const c = await startIncognito({ prompt: 'Hallo' })
    expect(c.harness).toBe('claude-code')
    expect(isIncognitoCwd(fake.inputs[0].location.cwd)).toBe(true)
    await waitIdle(c.id)
    sendIncognito(c.id, 'Und weiter?')
    const after2 = await waitIdle(c.id)

    // Lesender Lauf ohne Leitstand-MCP, Connectors, Skills
    expect(fake.inputs[0]).toMatchObject({ role: 'coordinator', mcp: { url: '' }, extraMcp: [], skills: [], resumeSessionId: null })
    expect(fake.inputs[1].resumeSessionId).toBe('sess-1-aaaaaaaa')
    expect(fake.inputs[1].location.cwd).toBe(fake.inputs[0].location.cwd)
    expect(after2.messages.map((m) => [m.role, m.text])).toEqual([
      ['user', 'Hallo'],
      ['assistant', 'Antwort auf Hallo'],
      ['user', 'Und weiter?'],
      ['assistant', 'Antwort auf Und weiter?']
    ])

    expect(rowCounts()).toEqual(before)
    // Einzig erlaubt: die Harness-Erkennung beim Auswählen (kein Inhalt des Chats)
    expect(bus.filter((e) => e.type !== 'harness.updated')).toEqual([])
    expect(windows.length).toBeGreaterThan(0)
    expect(windows.every((e) => e.type === 'incognito.updated')).toBe(true)
    // Für den Absturzfall nur IDs und Ordner, keine Inhalte
    const pending = readFileSync(join(getCtx().dataDir, 'incognito-pending.json'), 'utf8')
    expect(readPending()).toEqual([{ chatId: c.id, harness: 'claude-code', cwd: fake.inputs[0].location.cwd, sessionIds: ['sess-1-aaaaaaaa'] }])
    expect(pending).not.toContain('Hallo')
    expect(pending).not.toContain('Antwort')

    await endIncognito(c.id)
    expect(rowCounts()).toEqual(before)
  })

  it('Verlassen löscht Sitzungsdatei, Ablage-Ordner und Arbeitsordner, sonst nichts', async () => {
    const other = join(home, '.claude', 'projects', '-Users-x-projekt')
    mkdirSync(other, { recursive: true })
    writeFileSync(join(other, 'fremd.jsonl'), 'x')
    const c = await startIncognito({ prompt: 'Geheim' })
    await waitIdle(c.id)
    const cwd = fake.inputs[0].location.cwd
    const sessionFile = join(home, '.claude', 'projects', claudeProjectDirName(cwd), 'sess-1-aaaaaaaa.jsonl')
    expect(existsSync(sessionFile)).toBe(true)
    expect(existsSync(cwd)).toBe(true)

    await endIncognito(c.id)
    expect(existsSync(sessionFile)).toBe(false)
    expect(existsSync(join(home, '.claude', 'projects', claudeProjectDirName(cwd)))).toBe(false)
    expect(existsSync(cwd)).toBe(false)
    expect(existsSync(join(other, 'fremd.jsonl'))).toBe(true)
    expect(readPending()).toEqual([])
    expect(getIncognito(c.id)).toBeNull()
    expect(incognitoCount()).toBe(0)
    expect(() => sendIncognito(c.id, 'noch da?')).toThrow(/beendet/)
  })

  it('Gemini und OpenCode sind nicht wählbar (Gemini lädt Nutzer-MCP und Hooks, OpenCode speichert in einer Datenbank)', async () => {
    for (const h of ['opencode', 'gemini'] as HarnessId[]) await expect(startIncognito({ prompt: 'x', harness: h })).rejects.toThrow(/nicht verfügbar/)
    expect(readPending()).toEqual([])
  })

  it('Grok ist wählbar und bekommt ein eigenes HOME im Arbeitsordner, das beim Verlassen verschwindet', async () => {
    const grok = new FakeAdapter('grok', home)
    setAdapterForTests('grok', grok)
    const c = await startIncognito({ prompt: 'Hallo', harness: 'grok' })
    await waitIdle(c.id)
    sendIncognito(c.id, 'Und weiter?')
    await waitIdle(c.id)
    const { cwd } = grok.inputs[0].location as { cwd: string }
    // Beide Nachrichten im selben HOME, sonst fände --resume die Sitzung nicht
    expect(grok.inputs.map((i) => i.isolatedHome)).toEqual([join(cwd, '.leitstand-home'), join(cwd, '.leitstand-home')])
    mkdirSync(join(cwd, '.leitstand-home', '.grok', 'sessions'), { recursive: true })
    await endIncognito(c.id)
    expect(existsSync(cwd)).toBe(false)
    expect(readPending()).toEqual([])
  })

  it('Start nach Absturz: offene Einträge werden aufgeräumt und aus der Liste genommen', async () => {
    const c = await startIncognito({ prompt: 'Vor dem Absturz' })
    await waitIdle(c.id)
    const entry = readPending()[0]
    // Absturz simulieren: Zustand im Arbeitsspeicher weg, Liste und Dateien bleiben
    const cwd = entry.cwd
    const file = join(home, '.claude', 'projects', claudeProjectDirName(cwd), 'sess-1-aaaaaaaa.jsonl')
    expect(existsSync(file)).toBe(true)
    // Neuer „Prozess“: Liste mit einem fremden Chat-Eintrag (nicht im Speicher)
    writeFileSync(join(getCtx().dataDir, 'incognito-pending.json'), JSON.stringify({ entries: [{ ...entry, chatId: 'ink_abgestuerzt1' }] }))
    expect(cleanupLeftoverIncognito()).toBe(1)
    expect(existsSync(file)).toBe(false)
    expect(existsSync(cwd)).toBe(false)
    expect(readPending().filter((e) => e.chatId === 'ink_abgestuerzt1')).toEqual([])
    await endIncognito(c.id)
  })
})

describe('Aufräumen der Harness-Sitzungsdateien', () => {
  const cwdIn = (base: string) => {
    const root = join(base, 'leitstand-incognito')
    mkdirSync(root, { recursive: true })
    return realpathSync(mkdtempSync(join(root, 'ink_')))
  }
  const touch = (p: string, body = 'x') => {
    mkdirSync(join(p, '..'), { recursive: true })
    writeFileSync(p, body)
    return p
  }

  it('Claude Code: nur Dateien der Sitzungs-ID und der Ordner des eigenen Arbeitsordners', () => {
    const h = mkdtempSync(join(tmpdir(), 'ink-h-'))
    const cwd = cwdIn(mkdtempSync(join(tmpdir(), 'ink-t-')))
    const id = '11111111-2222-3333-4444-555555555555'
    const mine = [
      touch(join(h, '.claude/projects', claudeProjectDirName(cwd), `${id}.jsonl`)),
      touch(join(h, '.claude/projects/-Users-x-anderes', `${id}.jsonl`)),
      touch(join(h, '.claude/projects/-Users-x-anderes', id, 'subagents/a.jsonl')),
      touch(join(h, '.claude/file-history', id, 'f')),
      touch(join(h, '.claude/session-env', id, 'e')),
      touch(join(h, '.claude/todos', `${id}-agent-${id}.json`)),
      touch(join(h, '.claude/debug', `${id}.txt`))
    ]
    const foreign = [
      touch(join(h, '.claude/projects/-Users-x-anderes/99999999-0000-0000-0000-000000000000.jsonl')),
      touch(join(h, '.claude/history.jsonl')),
      touch(join(h, '.claude/todos', `x${id}-agent.json`)),
      touch(join(h, '.claude/debug', `${id}.txt.bak`))
    ]
    const r = removeIncognitoLeftovers({ chatId: 'c', harness: 'claude-code', cwd, sessionIds: [id] }, { home: h, env: {} })
    expect(r.failed).toEqual([])
    for (const p of mine) expect(existsSync(p), p).toBe(false)
    for (const p of foreign) expect(existsSync(p), p).toBe(true)
    expect(existsSync(cwd)).toBe(false)
    expect(existsSync(join(h, '.claude/projects/-Users-x-anderes'))).toBe(true)
  })

  it('Codex: nur rollout-Dateien mit genau dieser ID', () => {
    const h = mkdtempSync(join(tmpdir(), 'ink-h-'))
    const cwd = cwdIn(mkdtempSync(join(tmpdir(), 'ink-t-')))
    const id = '01a2881f-0103-7ab2-aba9-7b8cf3814ee6'
    const mine = touch(join(h, '.codex/sessions/2026/12/21', `rollout-2026-12-21T08-47-43-${id}.jsonl`))
    const archived = touch(join(h, '.codex/archived_sessions', `rollout-2026-12-20T08-00-00-${id}.jsonl`))
    const foreign = touch(join(h, '.codex/sessions/2026/12/21', 'rollout-2026-12-21T08-47-45-01a2881f-09af-79c1-9197-98751b93b1b1.jsonl'))
    const prefix = touch(join(h, '.codex/sessions/2026/12/21', `rollout-x-${id}0.jsonl`))
    removeIncognitoLeftovers({ chatId: 'c', harness: 'codex', cwd, sessionIds: [id] }, { home: h, env: {} })
    expect(existsSync(mine)).toBe(false)
    expect(existsSync(archived)).toBe(false)
    expect(existsSync(foreign)).toBe(true)
    expect(existsSync(prefix)).toBe(true)
    expect(existsSync(join(h, '.codex/sessions/2026/12/21'))).toBe(true)
  })

  it('Gemini: Ordner mit .project_root = eigener Arbeitsordner und Chat-Datei mit passender sessionId', () => {
    const h = mkdtempSync(join(tmpdir(), 'ink-h-'))
    const cwd = cwdIn(mkdtempSync(join(tmpdir(), 'ink-t-')))
    const id = 'abcdef12-3456-7890-abcd-ef1234567890'
    touch(join(h, '.gemini/tmp/ink-slug/.project_root'), cwd)
    touch(join(h, '.gemini/tmp/ink-slug/logs.json'), '[]')
    touch(join(h, '.gemini/history/ink-slug/.project_root'), cwd)
    touch(join(h, '.gemini/tmp/anders/.project_root'), '/Users/x/anders')
    const chat = touch(join(h, '.gemini/tmp/anders/chats', `session-2026-12-21T10-00-${id.slice(0, 8)}.json`), JSON.stringify({ sessionId: id }))
    const same8 = touch(join(h, '.gemini/tmp/anders/chats', `session-2026-12-21T11-00-${id.slice(0, 8)}.json`), JSON.stringify({ sessionId: `${id.slice(0, 8)}-ffff` }))
    removeIncognitoLeftovers({ chatId: 'c', harness: 'gemini', cwd, sessionIds: [id] }, { home: h, env: {} })
    expect(existsSync(join(h, '.gemini/tmp/ink-slug'))).toBe(false)
    expect(existsSync(join(h, '.gemini/history/ink-slug'))).toBe(false)
    expect(existsSync(chat)).toBe(false)
    expect(existsSync(same8)).toBe(true)
    expect(existsSync(join(h, '.gemini/tmp/anders/.project_root'))).toBe(true)
  })

  it('Grok: Sitzungsordner der ID und Ordner des eigenen Arbeitsordners', () => {
    const h = mkdtempSync(join(tmpdir(), 'ink-h-'))
    const cwd = cwdIn(mkdtempSync(join(tmpdir(), 'ink-t-')))
    const id = '01a1abae-6f8d-7100-9e91-c32ed867b067'
    touch(join(h, '.grok/sessions', encodeURIComponent(cwd), id, 'events.jsonl'))
    touch(join(h, '.grok/sessions', encodeURIComponent(cwd), 'prompt_history.jsonl'))
    const foreign = touch(join(h, '.grok/sessions', encodeURIComponent('/Users/x'), 'prompt_history.jsonl'))
    const foreignSession = touch(join(h, '.grok/sessions', encodeURIComponent('/Users/x'), '01a1d9db-ef5f-7463-a90c-90ce557b280a', 'e.jsonl'))
    removeIncognitoLeftovers({ chatId: 'c', harness: 'grok', cwd, sessionIds: [id] }, { home: h, env: {} })
    expect(existsSync(join(h, '.grok/sessions', encodeURIComponent(cwd)))).toBe(false)
    expect(existsSync(foreign)).toBe(true)
    expect(existsSync(foreignSession)).toBe(true)
  })

  it('unsichere IDs und fremde Arbeitsordner werden nie angefasst', () => {
    const h = mkdtempSync(join(tmpdir(), 'ink-h-'))
    const projects = join(h, '.claude/projects/-x')
    touch(join(projects, 'a.jsonl'))
    const notIncognito = mkdtempSync(join(tmpdir(), 'kein-inkognito-'))
    const paths = incognitoLeftoverPaths({ chatId: 'c', harness: 'claude-code', cwd: notIncognito, sessionIds: ['..', '../..', '', 'a', '*'] }, { home: h, env: {} })
    expect(paths).toEqual([])
    expect(isIncognitoCwd('/tmp/leitstand-incognito/ink_../x')).toBe(false)
    expect(isIncognitoCwd('/tmp/leitstand-incognito')).toBe(false)
    expect(isIncognitoCwd('/tmp/anders/ink_abcdef')).toBe(false)
  })
})
