// Anhänge (Format und Trennen für die Kacheln), vorgewärmter Claude-Prozess und Checkliste je Durchgang.
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { imagePathsOf, joinAttachments, splitAttachments } from '@shared/attachments'
import { buildClaudeArgs, ClaudeCodeAdapter, claudeStreamJsonPrompt } from '../src/main/harness/claude-code'
import type { HarnessEvent, HarnessRunInput } from '../src/main/harness/types'

describe('Anhänge', () => {
  it('trennt Text, Dateien, Bilder und Kontext wieder sauber', () => {
    const full = joinAttachments('Was kannst du für mich tun', [
      { kind: 'file', path: '/Users/a/Downloads/Angebot 2026.pdf' },
      { kind: 'image', path: '/tmp/x/shot.png' },
      { kind: 'doc', label: 'Zielbild', content: '# Ziel\n\n- eins\n- zwei' }
    ])
    expect(full).toContain('Anhänge (lokale Pfade):')
    const s = splitAttachments(full)
    expect(s.text).toBe('Was kannst du für mich tun')
    expect(s.attachments).toEqual([
      { kind: 'file', path: '/Users/a/Downloads/Angebot 2026.pdf' },
      { kind: 'image', path: '/tmp/x/shot.png' },
      { kind: 'doc', label: 'Zielbild', content: '# Ziel\n\n- eins\n- zwei' }
    ])
  })

  it('erkennt alte Nachrichten im bisherigen Format und blendet „Siehe Anhänge.“ aus', () => {
    const old = 'Siehe Anhänge.\n\nAnhänge (lokale Pfade):\n- /Users/a/Downloads/Rechnung.pdf'
    expect(splitAttachments(old)).toEqual({ text: '', attachments: [{ kind: 'file', path: '/Users/a/Downloads/Rechnung.pdf' }] })
  })

  it('lässt normalen Text in Ruhe, auch wenn die Überschrift mitten drin steht', () => {
    const t = 'Hier ein Beispiel:\n\nAnhänge (lokale Pfade):\nkein Pfad, nur Text'
    expect(splitAttachments(t)).toEqual({ text: t, attachments: [] })
    expect(splitAttachments('Hallo')).toEqual({ text: 'Hallo', attachments: [] })
  })

  it('liefert Bilder für Harnesses, die sie nativ annehmen', () => {
    const p = joinAttachments('Schau mal', [{ kind: 'image', path: '/tmp/a.png' }, { kind: 'file', path: '/tmp/b.pdf' }, { kind: 'file', path: '/tmp/c.JPG' }])
    expect(imagePathsOf(p)).toEqual(['/tmp/a.png', '/tmp/c.JPG'])
  })
})

const input = (over: Partial<HarnessRunInput> = {}): HarnessRunInput => ({
  threadId: 'thr_warm',
  projectId: 'prj_none',
  location: { kind: 'local', cwd: tmpdir() },
  prompt: 'Hallo',
  systemContext: '',
  resumeSessionId: 'sess-1',
  mcp: { url: '', token: '' },
  ...over
})

async function collect(events: AsyncIterable<HarnessEvent>): Promise<HarnessEvent[]> {
  const out: HarnessEvent[] = []
  for await (const e of events) out.push(e)
  return out
}

describe('Vorgewärmter Claude-Prozess', () => {
  it('stream-json-Eingabe mit Rückmeldung nur mit offenem Eingabestrom (Threads nutzen ihn immer)', () => {
    expect(buildClaudeArgs(input(), [], undefined, undefined, true).join(' ')).toContain('--input-format stream-json --replay-user-messages')
    expect(buildClaudeArgs(input())).not.toContain('--input-format')
    expect(JSON.parse(claudeStreamJsonPrompt('Hi'))).toEqual({ type: 'user', message: { role: 'user', content: 'Hi' } })
    expect(JSON.parse(claudeStreamJsonPrompt('Hi', 'u-1'))).toEqual({ type: 'user', message: { role: 'user', content: 'Hi' }, parent_tool_use_id: null, uuid: 'u-1' })
  })

  // Attrappe der CLI: schreibt Argumente und die erste stdin-Zeile in Dateien und meldet ein Ergebnis (stdin bleibt bis dahin offen)
  const fake = () => {
    const dir = mkdtempSync(join(tmpdir(), 'leitstand-warm-'))
    const bin = join(dir, 'claude')
    writeFileSync(
      bin,
      `#!/bin/sh\necho "$@" > "${dir}/args"\nhead -n 1 > "${dir}/stdin"\necho '{"type":"system","subtype":"init","session_id":"sess-1"}'\necho '{"type":"result","subtype":"success","result":"OK","session_id":"sess-1"}'\n`
    )
    chmodSync(bin, 0o755)
    return { dir, adapter: new ClaudeCodeAdapter({ binary: bin }) }
  }

  it('übernimmt den vorgewärmten Prozess, wenn alles außer dem Auftrag gleich ist', async () => {
    const { dir, adapter } = fake()
    adapter.prewarm(input())
    const run = adapter.start(input({ prompt: 'Zweite Nachricht' }))
    const ev = await collect(run.events)
    expect(ev.some((e) => e.type === 'result')).toBe(true)
    expect(readFileSync(join(dir, 'args'), 'utf8')).toContain('--input-format stream-json')
    expect(JSON.parse(readFileSync(join(dir, 'stdin'), 'utf8')).message.content).toBe('Zweite Nachricht')
  })

  it('verwirft den vorgewärmten Prozess, wenn sich etwas geändert hat (z. B. Modell)', async () => {
    const { dir, adapter } = fake()
    adapter.prewarm(input())
    const run = adapter.start(input({ prompt: 'Mit anderem Modell', model: 'haiku' }))
    await collect(run.events)
    const args = readFileSync(join(dir, 'args'), 'utf8')
    expect(args).toContain('--model haiku')
    expect(JSON.parse(readFileSync(join(dir, 'stdin'), 'utf8')).message.content).toBe('Mit anderem Modell')
  })

  it('wärmt nur lokal vor', () => {
    const { adapter } = fake()
    adapter.prewarm(input({ location: { kind: 'ssh', host: 'mini', cwd: '/tmp' } as HarnessRunInput['location'] }))
    expect((adapter as unknown as { warm: Map<string, unknown> }).warm.size).toBe(0)
    adapter.discardWarm()
  })
})

describe('Checkliste je Durchgang', () => {
  it('eine fertige Checkliste bleibt beim vorigen Durchgang, die neue Nachricht beginnt leer; eine unfertige läuft weiter', async () => {
    const { getRepo, initContext } = await import('../src/main/context')
    const { closeChecklistTurn } = await import('../src/main/threads/manager')
    initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-turns-')), deviceName: 'test' })
    const repo = getRepo()
    const p = repo.createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-turns-p-')) })
    const t = repo.createThread({ projectId: p.id, title: 'Zwei Durchgänge', harness: 'claude-code', model: null, effort: null, taskKind: null })

    repo.setChecklist(t.id, [{ text: 'PDF lesen', state: 'doing' }])
    closeChecklistTurn(repo.getThread(t.id)!)
    expect(repo.getChecklist(t.id)).toHaveLength(1) // unfertig: läuft im neuen Durchgang weiter
    expect(repo.listMessages(p.id, t.id).some((m) => m.meta.checklistSnapshot)).toBe(false)

    repo.setChecklist(t.id, [{ text: 'PDF lesen', state: 'done' }, { text: 'Einordnen', state: 'done' }])
    closeChecklistTurn(repo.getThread(t.id)!)
    expect(repo.getChecklist(t.id)).toHaveLength(0)
    const snap = repo.listMessages(p.id, t.id).find((m) => m.meta.checklistSnapshot)
    expect(snap?.content).toBe('Checkliste: 2 von 2 erledigt')
    expect((snap?.meta.items as { text: string }[]).map((i) => i.text)).toEqual(['PDF lesen', 'Einordnen'])
  })
})

describe('Lesbare Werkzeugnamen', () => {
  it('benennt die Befehle aus dem Screenshot und übliche Werkzeuge', async () => {
    const { describeShell, toolLabel } = await import('@shared/tool-labels')
    expect(describeShell('ls -la /Users/demo/Projekte/x')).toBe('Dateien auflisten')
    expect(describeShell('which python3 node npx')).toBe('Programme prüfen')
    expect(describeShell('ls /Applications | grep -i chrome')).toBe('Dateien auflisten')
    expect(describeShell('cd /x && npm test')).toBe('Tests ausführen')
    expect(describeShell('irgendwas --komisch')).toBe('Befehl ausführen')
    expect(toolLabel('Bash', JSON.stringify({ command: 'git status' }))).toBe('Git-Stand ansehen')
    expect(toolLabel('Read', { file_path: '/a.ts' })).toBe('Datei lesen')
    expect(toolLabel('mcp__github__create_issue', {})).toBe('github: create issue')
    // Eigene Werkzeuge der App: deutsche Namen, unbekannte mit Produktname
    expect(toolLabel('mcp__leitstand__result_attach', {})).toBe('Ergebnis-Dateien zeigen')
    expect(toolLabel('mcp__leitstand__whiteboard_edit', {})).toBe('Whiteboard ändern')
    expect(toolLabel('mcp__leitstand__neu_hier', {})).toMatch(/: neu hier$/)
    // Jedes eigene Werkzeug braucht einen deutschen Namen (sonst steht die Kennung roh im Verlauf)
    const { MCP_TOOL_NAMES, COORDINATOR_MCP_TOOL_NAMES } = await import('../src/main/mcp/endpoint')
    const raw = [...Object.values(MCP_TOOL_NAMES), ...Object.values(COORDINATOR_MCP_TOOL_NAMES)].filter((n) => /: /.test(toolLabel(`mcp__leitstand__${n}`, {})))
    expect(raw).toEqual([])
  })
})

describe('Anhang-Pfade', () => {
  it('liest nur Kopien im Anhang-Ordner oder Pfade, die als Anhang in einer Nachricht stehen', async () => {
    const { getRepo, initContext } = await import('../src/main/context')
    const { isKnownAttachment, pdfPagesFrom } = await import('../src/main/ipc/attachments')
    const dataDir = mkdtempSync(join(tmpdir(), 'leitstand-att-'))
    initContext({ dataDir, deviceName: 'test' })
    const repo = getRepo()
    expect(isKnownAttachment(join(dataDir, 'attachments', '2026-12', 'ab12', 'x.pdf'))).toBe(true)
    expect(isKnownAttachment(join(dataDir, 'attachments', '..', 'leitstand.db'))).toBe(false)
    expect(isKnownAttachment('/Users/demo/.ssh/id_ed25519')).toBe(false)
    const p = repo.createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-att-p-')) })
    repo.addMessage({ projectId: p.id, threadId: null, role: 'user', kind: 'text', content: joinAttachments('Alt', [{ kind: 'file', path: '/Users/demo/Downloads/Rechnung.pdf' }]), meta: {} })
    expect(isKnownAttachment('/Users/demo/Downloads/Rechnung.pdf')).toBe(true)
    expect(isKnownAttachment('/Users/demo/Downloads/Andere.pdf')).toBe(false)
    // Ausgabe einer Harness gibt keinen Pfad frei; Präfix-Pfade auch nicht
    repo.addMessage({ projectId: p.id, threadId: null, role: 'thread', kind: 'text', content: 'Hier:\n- /Users/demo/.config/gh/hosts.yml', meta: {} })
    expect(isKnownAttachment('/Users/demo/.config/gh/hosts.yml')).toBe(false)
    repo.addMessage({ projectId: p.id, threadId: null, role: 'user', kind: 'text', content: joinAttachments('Env', [{ kind: 'file', path: '/x/.env.local' }]), meta: {} })
    expect(isKnownAttachment('/x/.env')).toBe(false)
    expect(isKnownAttachment('/x/.env.local')).toBe(true)
    expect(pdfPagesFrom('<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>')).toBe(2)
    expect(pdfPagesFrom('kein pdf')).toBeNull()
  })
})

describe('Anhänge ohne feste Größengrenze', () => {
  const MB = 1024 * 1024
  it('Datei über 30 MB wird angehängt (Kopie in der Ablage, gleiche Prüfsumme)', async () => {
    const { initContext } = await import('../src/main/context')
    const { importOne } = await import('../src/main/ipc/attachments')
    const dataDir = mkdtempSync(join(tmpdir(), 'leitstand-att-gross-'))
    initContext({ dataDir, deviceName: 'test' })
    const src = join(mkdtempSync(join(tmpdir(), 'leitstand-att-src-')), 'video.mov')
    const data = randomBytes(40 * MB)
    writeFileSync(src, data)
    const r = await importOne(src, 'proj_gross')
    expect(r.error).toBeUndefined()
    expect(r.size).toBe(40 * MB)
    expect(r.path!.startsWith(join(dataDir, 'attachments', 'proj_gross') + '/')).toBe(true)
    expect(createHash('sha256').update(readFileSync(r.path!)).digest('hex')).toBe(createHash('sha256').update(data).digest('hex'))
    rmSync(dataDir, { recursive: true, force: true })
    rmSync(dirname(src), { recursive: true, force: true })
  })

  it('Daten ohne Pfad (Einfügen/Ziehen) kommen in Stücken an; zu große Stücke und Abbruch lassen nichts liegen', async () => {
    const { initContext } = await import('../src/main/context')
    const { dataStart, dataAppend, dataFinish, dataAbort } = await import('../src/main/ipc/attachments')
    const { ATTACHMENT_DATA_CHUNK } = await import('@shared/attachments')
    const dataDir = mkdtempSync(join(tmpdir(), 'leitstand-att-daten-'))
    initContext({ dataDir, deviceName: 'test' })
    const data = randomBytes(35 * MB + 123)
    const s = await dataStart('eingefuegt.bin', null)
    if (!('id' in s)) throw new Error(s.error)
    for (let at = 0; at < data.length; at += ATTACHMENT_DATA_CHUNK) expect(await dataAppend(s.id, data.subarray(at, at + ATTACHMENT_DATA_CHUNK))).toBe(true)
    const r = await dataFinish(s.id)
    expect(r).toMatchObject({ name: 'eingefuegt.bin', size: data.length })
    expect(Buffer.compare(readFileSync(r.path!), data)).toBe(0)
    expect(await dataAppend(s.id, data.subarray(0, 10))).toBe(false) // abgeschlossen
    // Stück über der Stückgröße: abgelehnt, angefangene Datei wieder weg
    const s2 = await dataStart('zu-gross.bin', null)
    if (!('id' in s2)) throw new Error(s2.error)
    expect(await dataAppend(s2.id, new Uint8Array(ATTACHMENT_DATA_CHUNK + 1))).toBe(false)
    expect((await dataFinish(s2.id)).error).toBe('Übertragung nicht gefunden')
    // Abbruch räumt auf
    const s3 = await dataStart('abbruch.bin', null)
    if (!('id' in s3)) throw new Error(s3.error)
    await dataAppend(s3.id, data.subarray(0, 1000))
    await dataAbort(s3.id)
    const files = readdirSync(join(dataDir, 'attachments'), { recursive: true }).map(String).filter((f) => /\.bin$/.test(f))
    expect(files.map((f) => f.split('/').pop())).toEqual(['eingefuegt.bin'])
    rmSync(dataDir, { recursive: true, force: true })
  })
})
