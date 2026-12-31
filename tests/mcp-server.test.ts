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

describe('Leitstand MCP server', () => {
  it('listens only on 127.0.0.1 and requires the token', async () => {
    expect(srv.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
    const ep = getMcpEndpoint({ projectId, threadId })
    expect(ep.url).toContain(`thread=${threadId}`)
    expect(ep.url).toContain(`project=${projectId}`)
    const res = await fetch(ep.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    expect(res.status).toBe(401)
    await expect(connect(undefined, 'falsch')).rejects.toThrow()
    // A context's token does not apply to another (a thread cannot pose as a project/another thread)
    const projectOnly = getMcpEndpoint({ projectId })
    await expect(connect({ projectId, threadId }, projectOnly.token)).rejects.toThrow()
    expect(projectOnly.token).not.toBe(ep.token)
  })

  it('lists all tools', async () => {
    const c = await connect()
    const names = (await c.listTools()).tools.map((t) => t.name).sort()
    // The simulator tools exist only on macOS, the connector setup only in its own chats (connector-setup.test.ts)
    expect(names).toEqual(Object.values(MCP_TOOL_NAMES).filter((n) => (process.platform === 'darwin' || !n.startsWith('sim_')) && !n.startsWith('connector_setup_')).sort())
    await c.close()
  })

  it('core tools are loaded immediately by Claude Code (alwaysLoad), the rest stays behind tool search', async () => {
    const c = await connect()
    const tools = (await c.listTools()).tools
    const upfront = tools.filter((t) => t._meta?.['anthropic/alwaysLoad'] === true).map((t) => t.name)
    expect(upfront).toEqual(expect.arrayContaining(['artifact_publish', 'design_create', 'checklist_set', 'result_attach']))
    expect(upfront).not.toContain('browser_open')
    expect(upfront.length).toBeLessThan(tools.length / 2)
    await c.close()
  })

  it('checklist_set stores, reports and sets the current step', async () => {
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

  it('memory_write versions with author thread:<id>, memory_read reads', async () => {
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

  it('decision_request waits for the answer (answered in parallel)', async () => {
    const c = await connect()
    const call = c.callTool({
      name: 'decision_request',
      arguments: { question: 'Welche Datenbank?', options: ['SQLite', 'Postgres'], recommendation: 'SQLite' }
    })
    // wait until the decision is created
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

  it('permission_request answers in the format of --permission-prompt-tool and remembers "Always" in the project permissions', async () => {
    // Level "Ask first": in the default level "Unrestricted in the working folder" "make deploy" would run without a card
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
    // Deny
    let p = ask()
    let d = await waitOpen()
    expect(d.options.map((o) => o.label)).toEqual(['Erlauben', '„make deploy“ in diesem Projekt immer erlauben', '„make deploy“ überall immer erlauben', 'Ablehnen'])
    expect(d.question).toContain('make deploy')
    answerDecision(d.id, d.options[3].id)
    expect(JSON.parse(textOf(await p))).toEqual({ behavior: 'deny', message: 'Denied by the user.' })
    // Always allow
    p = ask()
    d = await waitOpen()
    answerDecision(d.id, d.options[1].id)
    expect(JSON.parse(textOf(await p))).toEqual({ behavior: 'allow', updatedInput: { command: 'make deploy' } })
    // now without asking
    const before = getRepo().listThreadDecisions(threadId).length
    expect(JSON.parse(textOf(await ask()))).toEqual({ behavior: 'allow', updatedInput: { command: 'make deploy' } })
    expect(getRepo().listThreadDecisions(threadId).length).toBe(before)
    await c.close()
    setProjectLevel(projectId, null)
  })

  it('message_coordinator shows the user the summary and gives the coordinator everything', async () => {
    const c = await connect()
    await c.callTool({ name: 'message_coordinator', arguments: { summary: 'Die Anmeldung geht wieder.', text: 'HEAD 6d9dd9c, 68 Tests grün.', important: true } })
    const m = getRepo().listMessages(projectId, null).find((x) => x.content === 'Die Anmeldung geht wieder.')!
    expect(m).toMatchObject({ role: 'thread', threadId: null, meta: { threadId, threadTitle: 'Login reparieren', details: 'HEAD 6d9dd9c, 68 Tests grün.', important: true } })
    expect(peekCoordinatorNotes(projectId).some((n) => n.includes('geht wieder') && n.includes('HEAD 6d9dd9c'))).toBe(true)
    // Without a short version nothing raw reaches the chat, the agent is told what is missing
    const count = getRepo().listMessages(projectId, null).length
    const r = await c.callTool({ name: 'message_coordinator', arguments: { text: 'Nur Technik.' } })
    expect(r.isError).toBe(true)
    expect(textOf(r)).toContain('summary')
    expect(getRepo().listMessages(projectId, null)).toHaveLength(count)
    await c.close()
  })

  it('artifact_publish creates file, entry and tile', async () => {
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

  it('design_create embeds local CSS from the working folder and warns about missing files', async () => {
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

  it('artifact card in the thread and in the project chat, one per artifact and answer, reference in the answer', async () => {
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
    // new user message in the thread → new answer → new card in the thread and in the project chat
    await new Promise((r) => setTimeout(r, 5))
    getRepo().addMessage({ projectId, threadId, role: 'user', kind: 'text', content: 'Nochmal', meta: {} })
    await c.callTool({ name: 'artifact_update', arguments: { artifact_id: art.id, markdown: '# Vier' } })
    expect(getRepo().listMessages(projectId, threadId).filter((m) => m.kind === 'artifact' && m.meta.artifactId === art.id)).toHaveLength(2)
    expect(getRepo().listMessages(projectId, null).filter((m) => m.kind === 'artifact' && m.meta.artifactId === art.id)).toHaveLength(2)
    await c.close()
  })

  it('reactions: user toggles, harness reacts via tool, 👍/👎 goes along once as a notice', async () => {
    const repo = getRepo()
    const ask = repo.addMessage({ projectId, threadId, role: 'user', kind: 'text', content: 'Bitte prüfen', meta: {} })
    const answer = repo.addMessage({ projectId, threadId, role: 'thread', kind: 'text', content: 'Erledigt: Login geht wieder.', meta: {} })
    // Harness reacts without message_id → on the last user message; double stays once
    const c = await connect()
    await c.callTool({ name: 'message_react', arguments: { emoji: '👀' } })
    await c.callTool({ name: 'message_react', arguments: { emoji: '👀' } })
    expect(repo.getMessage(ask.id)!.meta.reactions).toEqual([{ emoji: '👀', by: 'agent', name: 'Claude Code' }])
    expect((await c.callTool({ name: 'message_react', arguments: { emoji: 'gut' } })).isError).toBe(true)
    await c.close()
    // User: on, off, on
    toggleUserReaction(answer.id, '👎')
    toggleUserReaction(answer.id, '👎')
    expect(repo.getMessage(answer.id)!.meta.reactions).toBeUndefined()
    toggleUserReaction(answer.id, '👎')
    toggleUserReaction(answer.id, '🎉')
    // Notice on the next turn exactly once, only for 👍/👎
    const prompt = withReactionHints(projectId, threadId, 'Weiter')
    expect(prompt).toMatch(/<notes>[\s\S]*with 👎 \(not good\)[\s\S]*<\/notes>\n\nWeiter$/)
    expect(prompt).not.toContain('🎉')
    expect(takeReactionHints(projectId, threadId)).toEqual([])
    expect(() => toggleUserReaction(answer.id, '<b>')).toThrow()
  })

  it('without thread context: thread tools report an error, memory works', async () => {
    const c = await connect({ projectId })
    const r = await c.callTool({ name: 'checklist_set', arguments: { items: [{ text: 'a', state: 'todo' }] } })
    expect(r.isError).toBe(true)
    expect((await c.callTool({ name: 'memory_read', arguments: { slug: 'zielbild' } })).isError).toBeFalsy()
    await c.close()
  })

  it('unknown thread → 400', async () => {
    const ep = getMcpEndpoint({ projectId, threadId: 'thr_gibtsnicht' })
    const res = await fetch(ep.url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ep.token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    })
    expect(res.status).toBe(400)
  })
})
