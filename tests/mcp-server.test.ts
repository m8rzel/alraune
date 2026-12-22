import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { internal } from '../src/main/bus'
import { getCtx, getRepo, initContext } from '../src/main/context'
import { peekCoordinatorNotes } from '../src/main/coordinator/chat'
import { getMcpEndpoint, MCP_TOOL_NAMES } from '../src/main/mcp/endpoint'
import { startMcpServer, type RunningMcpServer } from '../src/main/mcp/server'
import { readBoardHtml, readDesign } from '../src/main/hub/design'
import { hadArtifactWorkSince } from '../src/main/threads/artifact-activity'
import { setMcpEndpointResolver } from '../src/main/mcp/endpoint'
import { setProjectLevel } from '../src/main/permissions/store'
import { answerDecision } from '../src/main/services/decisions'
import type { Decision, UiEvent } from '@shared/types'
import { takeReactionHints, toggleUserReaction, withReactionHints } from '../src/main/messages/reactions'

let srv: RunningMcpServer
let projectId: string
let threadId: string
const ui: UiEvent[] = []

beforeAll(async () => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-mcp-')), deviceName: 'Test' })
  projectId = getRepo().createProject({ name: 'Demo', path: '/tmp' }).id
  threadId = getRepo().createThread({ projectId, title: 'Login reparieren', harness: 'claude-code', status: 'running' }).id
  srv = await startMcpServer()
  setMcpEndpointResolver(srv.endpoint)
  internal.on('ui', (e: UiEvent) => ui.push(e))
})
afterAll(async () => {
  await srv.close()
})

async function connect(scope: { projectId: string; threadId?: string } = { projectId, threadId }, token?: string): Promise<Client> {
  const ep = getMcpEndpoint(scope)
  const transport = new StreamableHTTPClientTransport(new URL(ep.url), {
    requestInit: { headers: { Authorization: `Bearer ${token ?? ep.token}` } }
  })
  const client = new Client({ name: 'test', version: '1.0.0' })
  await client.connect(transport)
  return client
}
const textOf = (r: unknown) => ((r as { content: Array<{ text: string }> }).content[0]?.text ?? '')

describe('Leitstand-MCP-Server', () => {
  it('lauscht nur auf 127.0.0.1 und verlangt das Token', async () => {
    expect(srv.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
    const ep = getMcpEndpoint({ projectId, threadId })
    expect(ep.url).toContain(`thread=${threadId}`)
    expect(ep.url).toContain(`project=${projectId}`)
    const res = await fetch(ep.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    expect(res.status).toBe(401)
    await expect(connect(undefined, 'falsch')).rejects.toThrow()
    // Token eines Bezugs gilt nicht für einen anderen (Thread kann sich nicht als Projekt/anderer Thread ausgeben)
    const projectOnly = getMcpEndpoint({ projectId })
    await expect(connect({ projectId, threadId }, projectOnly.token)).rejects.toThrow()
    expect(projectOnly.token).not.toBe(ep.token)
  })

  it('listet alle Werkzeuge', async () => {
    const c = await connect()
    const names = (await c.listTools()).tools.map((t) => t.name).sort()
    // The simulator tools exist only on macOS
    expect(names).toEqual(Object.values(MCP_TOOL_NAMES).filter((n) => process.platform === 'darwin' || !n.startsWith('sim_')).sort())
    await c.close()
  })

  it('Kernwerkzeuge lädt Claude Code sofort (alwaysLoad), der Rest bleibt hinter der Werkzeugsuche', async () => {
    const c = await connect()
    const tools = (await c.listTools()).tools
    const upfront = tools.filter((t) => t._meta?.['anthropic/alwaysLoad'] === true).map((t) => t.name)
    expect(upfront).toEqual(expect.arrayContaining(['artifact_publish', 'design_create', 'checklist_set', 'result_attach']))
    expect(upfront).not.toContain('browser_open')
    expect(upfront.length).toBeLessThan(tools.length / 2)
    await c.close()
  })

  it('checklist_set speichert, meldet und setzt den aktuellen Schritt', async () => {
    const c = await connect()
    ui.length = 0
    const r = await c.callTool({
      name: 'checklist_set',
      arguments: {
        items: [
          { text: 'Fehler nachstellen', state: 'done' },
          { text: 'Fix schreiben', state: 'doing' },
          { text: 'Tests', state: 'todo' }
        ]
      }
    })
    expect(r.isError).toBeFalsy()
    expect(getRepo().getChecklist(threadId).map((i) => [i.text, i.state])).toEqual([
      ['Fehler nachstellen', 'done'],
      ['Fix schreiben', 'doing'],
      ['Tests', 'todo']
    ])
    expect(getRepo().getThread(threadId)!.stepText).toBe('Fix schreiben')
    expect(ui.some((e) => e.type === 'checklist.updated' && e.threadId === threadId)).toBe(true)
    await c.close()
  })

  it('memory_write versioniert mit author thread:<id>, memory_read liest', async () => {
    const c = await connect()
    await c.callTool({ name: 'memory_write', arguments: { slug: 'memory', content: '# Memory\n\nLogin nutzt JWT.' } })
    const r = await c.callTool({ name: 'memory_write', arguments: { slug: 'Entscheidungen', content: '# Entscheidungen\n- SQLite', title: 'Entscheidungen' } })
    expect(textOf(r)).toContain('entscheidungen')
    const doc = getRepo().getDocBySlug(projectId, 'memory')!
    expect(doc.version).toBe(2)
    expect(getRepo().listVersions(doc.id)[0].author).toBe(`thread:${threadId}`)
    expect(textOf(await c.callTool({ name: 'memory_read', arguments: { slug: 'memory' } }))).toContain('Login nutzt JWT.')
    const all = textOf(await c.callTool({ name: 'memory_read', arguments: {} }))
    expect(all).toContain('Zielbild')
    expect(all).toContain('entscheidungen: Entscheidungen')
    const bad = await c.callTool({ name: 'memory_write', arguments: { slug: 'routing', content: 'x' } })
    expect(bad.isError).toBe(true)
    await c.close()
  })

  it('decision_request wartet auf die Antwort (parallel beantwortet)', async () => {
    const c = await connect()
    const call = c.callTool({
      name: 'decision_request',
      arguments: { question: 'Welche Datenbank?', options: ['SQLite', 'Postgres'], recommendation: 'SQLite' }
    })
    // warten, bis die Entscheidung angelegt ist
    let dec: Decision[] = []
    for (let i = 0; i < 100; i++) {
      dec = getRepo().listThreadDecisions(threadId).filter((d) => d.status === 'open')
      if (dec.length) break
      await new Promise((r) => setTimeout(r, 20))
    }
    expect(dec).toHaveLength(1)
    const d = dec[0]
    expect(d.options.map((o) => o.label)).toEqual(['SQLite', 'Postgres'])
    expect(d.options[0].recommended).toBe(true)
    expect(getRepo().getThread(threadId)!.status).toBe('needs_you')
    expect(getRepo().listMessages(projectId, threadId).some((m) => m.kind === 'decision_card' && m.meta.decisionId === d.id)).toBe(true)
    answerDecision(d.id, d.options[1].id)
    const r = await call
    expect(textOf(r)).toBe("User's answer: Postgres")
    expect(getRepo().getThread(threadId)!.status).toBe('running')
    await c.close()
  })

  it('permission_request antwortet im Format von --permission-prompt-tool und merkt sich „Immer“ in den Projekt-Rechten', async () => {
    // Stufe „Nachfragen“: in der Standardstufe „Frei im Arbeitsordner“ liefe „make deploy“ ohne Karte
    setProjectLevel(projectId, 'ask')
    const c = await connect()
    const ask = () => c.callTool({ name: 'permission_request', arguments: { tool_name: 'Bash', input: { command: 'make deploy' }, tool_use_id: 'tu_1' } })
    const waitOpen = async () => {
      for (let i = 0; i < 100; i++) {
        const open = getRepo().listThreadDecisions(threadId).filter((d) => d.status === 'open' && d.kind === 'permission')
        if (open.length) return open[0]
        await new Promise((r) => setTimeout(r, 20))
      }
      throw new Error('keine Rechte-Anfrage')
    }
    // Ablehnen
    let p = ask()
    let d = await waitOpen()
    expect(d.options.map((o) => o.label)).toEqual(['Erlauben', '„make deploy“ in diesem Projekt immer erlauben', '„make deploy“ überall immer erlauben', 'Ablehnen'])
    expect(d.question).toContain('make deploy')
    answerDecision(d.id, d.options[3].id)
    expect(JSON.parse(textOf(await p))).toEqual({ behavior: 'deny', message: 'Denied by the user.' })
    // Immer erlauben
    p = ask()
    d = await waitOpen()
    answerDecision(d.id, d.options[1].id)
    expect(JSON.parse(textOf(await p))).toEqual({ behavior: 'allow', updatedInput: { command: 'make deploy' } })
    // jetzt ohne Rückfrage
    const before = getRepo().listThreadDecisions(threadId).length
    expect(JSON.parse(textOf(await ask()))).toEqual({ behavior: 'allow', updatedInput: { command: 'make deploy' } })
    expect(getRepo().listThreadDecisions(threadId).length).toBe(before)
    await c.close()
    setProjectLevel(projectId, null)
  })

  it('message_coordinator schreibt in den Projekt-Chat und informiert den Koordinator', async () => {
    const c = await connect()
    await c.callTool({ name: 'message_coordinator', arguments: { text: 'Fix ist drin, Tests grün.' } })
    const m = getRepo().listMessages(projectId, null).find((x) => x.content === 'Fix ist drin, Tests grün.')!
    expect(m).toMatchObject({ role: 'thread', threadId: null, meta: { threadId, threadTitle: 'Login reparieren' } })
    expect(peekCoordinatorNotes(projectId).some((n) => n.includes('Fix ist drin'))).toBe(true)
    await c.close()
  })

  it('artifact_publish legt Datei, Eintrag und Kachel an', async () => {
    const c = await connect()
    const r = await c.callTool({ name: 'artifact_publish', arguments: { title: 'Bericht', html: '<!DOCTYPE html><h1>Hallo</h1>' } })
    expect(r.isError).toBeFalsy()
    const art = getRepo().listArtifacts(projectId)[0]
    expect(art).toMatchObject({ title: 'Bericht', kind: 'html', threadId, path: join(projectId, art.id, 'index.html') })
    const file = join(getCtx().dataDir, 'artifacts', art.path)
    expect(existsSync(file)).toBe(true)
    expect(readFileSync(file, 'utf8')).toContain('<h1>Hallo</h1>')
    expect(getRepo().listMessages(projectId, null).some((m) => m.kind === 'artifact' && m.meta.artifactId === art.id)).toBe(true)
    await c.close()
  })

  it('design_create bettet lokales CSS aus dem Arbeitsordner ein und warnt bei fehlenden Dateien', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'design-css-'))
    writeFileSync(join(dir, 'dyno.css'), '.hero{font-size:72px}')
    const pid = getRepo().createProject({ name: 'Design', path: dir }).id
    const tid = getRepo().createThread({ projectId: pid, title: 'Hero', harness: 'claude-code', status: 'running' }).id
    const c = await connect({ projectId: pid, threadId: tid })
    const page = (css: string) => `<!DOCTYPE html><html><head><link rel="stylesheet" href="${css}"></head><body><h1 class="hero">Hi</h1></body></html>`
    const r = await c.callTool({ name: 'design_create', arguments: { title: 'Hero', boards: [{ name: 'Hell', html: page('dyno.css') }] } })
    expect(r.isError).toBeFalsy()
    expect(textOf(r)).not.toContain('Achtung')
    const art = getRepo().listArtifacts(pid)[0]
    const board = readDesign(art.id).manifest.boards[0]
    expect(readBoardHtml(art.id, board.id)).toContain('.hero{font-size:72px}')
    expect(hadArtifactWorkSince(tid, Date.now() - 60_000)).toBe(true)
    const r2 = await c.callTool({ name: 'design_add_board', arguments: { artifact_id: art.id, name: 'Dunkel', html: page('fehlt.css') } })
    expect(r2.isError).toBeFalsy()
    expect(textOf(r2)).toContain('Warning')
    expect(textOf(r2)).toContain('fehlt.css')
    await c.close()
  })

  it('Artefakt-Karte im Thread und im Projekt-Chat, eine je Artefakt und Antwort, Verweis in der Antwort', async () => {
    const c = await connect()
    const r = await c.callTool({ name: 'artifact_publish', arguments: { title: 'Karte', markdown: '# Eins', new_artifact: true } })
    const art = getRepo().listArtifacts(projectId).find((a) => a.title === 'Karte')!
    expect(JSON.stringify(r.content)).toContain(`leitstand://artifact/${art.id}`)
    await c.callTool({ name: 'artifact_update', arguments: { artifact_id: art.id, markdown: '# Zwei' } })
    await c.callTool({ name: 'artifact_update', arguments: { artifact_id: art.id, markdown: '# Drei' } })
    const inThread = getRepo().listMessages(projectId, threadId).filter((m) => m.kind === 'artifact' && m.meta.artifactId === art.id)
    expect(inThread).toHaveLength(1)
    expect(inThread[0].content).toBe('Karte · Version 3')
    const inChat = getRepo().listMessages(projectId, null).filter((m) => m.kind === 'artifact' && m.meta.artifactId === art.id)
    expect(inChat).toHaveLength(1)
    expect(inChat[0].meta).toMatchObject({ threadId, changes: 3 })
    // neue Nutzer-Nachricht im Thread → neue Antwort → neue Karte im Thread und im Projekt-Chat
    await new Promise((r) => setTimeout(r, 5))
    getRepo().addMessage({ projectId, threadId, role: 'user', kind: 'text', content: 'Nochmal', meta: {} })
    await c.callTool({ name: 'artifact_update', arguments: { artifact_id: art.id, markdown: '# Vier' } })
    expect(getRepo().listMessages(projectId, threadId).filter((m) => m.kind === 'artifact' && m.meta.artifactId === art.id)).toHaveLength(2)
    expect(getRepo().listMessages(projectId, null).filter((m) => m.kind === 'artifact' && m.meta.artifactId === art.id)).toHaveLength(2)
    await c.close()
  })

  it('Reaktionen: Nutzer schaltet um, Harness reagiert per Werkzeug, 👍/👎 geht einmal als Hinweis mit', async () => {
    const repo = getRepo()
    const ask = repo.addMessage({ projectId, threadId, role: 'user', kind: 'text', content: 'Bitte prüfen', meta: {} })
    const answer = repo.addMessage({ projectId, threadId, role: 'thread', kind: 'text', content: 'Erledigt: Login geht wieder.', meta: {} })
    // Harness reagiert ohne message_id → auf die letzte Nutzernachricht; doppelt bleibt einmal
    const c = await connect()
    await c.callTool({ name: 'message_react', arguments: { emoji: '👀' } })
    await c.callTool({ name: 'message_react', arguments: { emoji: '👀' } })
    expect(repo.getMessage(ask.id)!.meta.reactions).toEqual([{ emoji: '👀', by: 'agent', name: 'Claude Code' }])
    expect((await c.callTool({ name: 'message_react', arguments: { emoji: 'gut' } })).isError).toBe(true)
    await c.close()
    // Nutzer: an, aus, an
    toggleUserReaction(answer.id, '👎')
    toggleUserReaction(answer.id, '👎')
    expect(repo.getMessage(answer.id)!.meta.reactions).toBeUndefined()
    toggleUserReaction(answer.id, '👎')
    toggleUserReaction(answer.id, '🎉')
    // Hinweis beim nächsten Zug genau einmal, nur für 👍/👎
    const prompt = withReactionHints(projectId, threadId, 'Weiter')
    expect(prompt).toMatch(/<notes>[\s\S]*with 👎 \(not good\)[\s\S]*<\/notes>\n\nWeiter$/)
    expect(prompt).not.toContain('🎉')
    expect(takeReactionHints(projectId, threadId)).toEqual([])
    expect(() => toggleUserReaction(answer.id, '<b>')).toThrow()
  })

  it('ohne Thread-Bezug: Thread-Werkzeuge melden einen Fehler, Memory geht', async () => {
    const c = await connect({ projectId })
    const r = await c.callTool({ name: 'checklist_set', arguments: { items: [{ text: 'a', state: 'todo' }] } })
    expect(r.isError).toBe(true)
    expect((await c.callTool({ name: 'memory_read', arguments: { slug: 'zielbild' } })).isError).toBeFalsy()
    await c.close()
  })

  it('unbekannter Thread → 400', async () => {
    const ep = getMcpEndpoint({ projectId, threadId: 'thr_gibtsnicht' })
    const res = await fetch(ep.url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ep.token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    })
    expect(res.status).toBe(400)
  })
})
