import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { coordinatorToolDefs } from '../src/main/coordinator/tools'
import { coordinatorRole } from '../src/main/coordinator/prompt'
import { beginTurnOrigin, endTurnOrigin, queueTurnOrigin } from '../src/main/coordinator/turn-origin'
import { artifactCard, publishArtifact, updateArtifactForTool } from '../src/main/mcp/tools'
import { resolveRouting } from '../src/main/routing/service'
import { clearHarnessLimit, setHarnessInfoProvider } from '../src/main/routing/availability'

let projectId: string
beforeEach(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-kotools-')), deviceName: 'Test' })
  projectId = getRepo().createProject({ name: 'Demo', path: '/tmp/demo' }).id
  setHarnessInfoProvider(() => [])
  clearHarnessLimit()
})

const call = async (name: string, args: Record<string, unknown>) => {
  const def = coordinatorToolDefs(projectId, () => undefined).find((t) => t.name === name)!
  return (await def.handler(args as never, {})) as { content: Array<{ text: string }>; isError?: boolean }
}

describe('Coordinator tool routing_rule_save', () => {
  it('stores model and effort too, and the router applies them', async () => {
    const res = await call('routing_rule_save', { task_kind: 'code', harness: 'claude-code', model: 'haiku', effort: 'low', scope: 'project' })
    expect(res.isError).toBeFalsy()
    const rule = getRepo().listRules(projectId).find((r) => r.taskKind === 'code')!
    expect(rule).toMatchObject({ harness: 'claude-code', model: 'haiku', effort: 'low' })
    const card = getRepo().listMessages(projectId, null).find((m) => m.kind === 'routing_card')!
    expect(card.content).toContain('haiku')
    const r = await resolveRouting({ projectId, prompt: 'Baue eine Funktion', taskKind: 'code' })
    expect(r).toMatchObject({ harness: 'claude-code', model: 'haiku' })
  })

  it('rejects an effort the harness does not know', async () => {
    const res = await call('routing_rule_save', { task_kind: 'code', harness: 'claude-code', effort: 'turbo', scope: 'project' })
    expect(res.isError).toBe(true)
    expect(getRepo().listRules(projectId)).toHaveLength(0)
  })
})

describe('Coordinator tool thread_list', () => {
  it('names model, branch and worktree path so the coordinator finds the work of a thread', async () => {
    const t = getRepo().createThread({ projectId, title: 'Zählkern', harness: 'claude-code', model: 'haiku' })
    getRepo().updateThread(t.id, { worktreePath: '/data/worktrees/p/t1', branch: 'leitstand/zahlkern-1' })
    const res = await call('thread_list', {})
    expect(res.content[0].text).toContain('(haiku)')
    expect(res.content[0].text).toContain('branch leitstand/zahlkern-1')
    expect(res.content[0].text).toContain('folder /data/worktrees/p/t1')
  })
})

describe('Long work goes to threads', () => {
  it('independent tasks start next to a working thread, changes go into the running one', () => {
    const role = coordinatorRole()
    expect(role).toMatch(/belongs to that task[^\n]*thread_message[^\n]*while it is working/)
    expect(role).toMatch(/task of its own: thread_start[^\n]*still working/)
    expect(role).toContain('"The same for page B"')
    const desc = (n: string) => coordinatorToolDefs(projectId).find((d) => d.name === n)!.description
    expect(desc('thread_start')).toContain('side by side')
    expect(desc('thread_message')).toMatch(/still working – use thread_start/)
  })

  it('briefs physical things for the 3D tools instead of CAD files', () => {
    const role = coordinatorRole()
    expect(role).toMatch(/Physical things[^\n]*model_create[^\n]*from the first draft on/)
    expect(coordinatorToolDefs(projectId).map((t) => t.name)).not.toContain('model_create')
  })

  it('has no tools that write whole pages, but can still look, export and arrange', () => {
    const names = coordinatorToolDefs(projectId).map((t) => t.name)
    for (const n of ['artifact_publish', 'artifact_update', 'artifact_declare', 'design_create', 'design_set_board', 'design_add_board', 'whiteboard_create']) {
      expect(names).not.toContain(n)
      expect(coordinatorRole()).not.toContain(n)
    }
    expect(names).toEqual(expect.arrayContaining(['thread_start', 'thread_message', 'artifact_read', 'artifact_export', 'design_read', 'design_update', 'whiteboard_edit']))
  })

  it('artifact_list names the thread that made an artifact', async () => {
    const th = getRepo().createThread({ projectId, title: 'Screens', harness: 'claude-code' })
    publishArtifact({ projectId, threadId: th.id }, { title: 'App', markdown: '# Eins' })
    publishArtifact({ projectId, threadId: null }, { title: 'Alt', markdown: '# Alt' })
    const lines = (await call('artifact_list', {})).content[0].text.split('\n')
    expect(lines.find((l) => l.includes('App'))).toContain(`from thread ${th.id} "Screens"`)
    expect(lines.find((l) => l.includes('Alt'))).not.toContain('thread')
  })
})

describe('One artifact card per answer in the project chat', () => {
  const say = (threadId: string | null, role: 'user' | 'coordinator', content: string) => getRepo().addMessage({ projectId, threadId, role, kind: 'text', content, meta: {} })
  const cards = (id: string) => getRepo().listMessages(projectId, null).filter((m) => m.kind === 'artifact' && m.meta.artifactId === id)
  const tick = () => new Promise((r) => setTimeout(r, 5))

  it('thread: chat messages in between do not split the card, a follow-up task does', async () => {
    const th = getRepo().createThread({ projectId, title: 'Liste', harness: 'claude-code' })
    const scope = { projectId, threadId: th.id }
    say(th.id, 'coordinator', 'Bau die Liste')
    await tick()
    const a = publishArtifact(scope, { title: 'Liste', markdown: '# Eins' })
    say(null, 'user', 'und noch was anderes')
    await tick()
    updateArtifactForTool(scope, a.id, { markdown: '# Zwei' })
    expect(cards(a.id)).toHaveLength(1)
    expect(cards(a.id)[0].content).toBe('Liste · Version 2')
    await tick()
    say(th.id, 'coordinator', 'Bitte kürzer')
    await tick()
    updateArtifactForTool(scope, a.id, { markdown: '# Drei' })
    expect(cards(a.id)).toHaveLength(2)
  })

  it('coordinator: a message still waiting for its turn does not split the card', async () => {
    const scope = { projectId, threadId: null }
    queueTurnOrigin(projectId, say(null, 'user', 'Ordne die Seiten').id)
    beginTurnOrigin(projectId)
    const a = publishArtifact(scope, { title: 'App', markdown: '# Eins' })
    await tick()
    queueTurnOrigin(projectId, say(null, 'user', 'Und ein Projekt anlegen').id)
    await tick()
    artifactCard(scope, a, 'App · Version 2')
    expect(cards(a.id)).toHaveLength(1)
    endTurnOrigin(projectId)
    beginTurnOrigin(projectId)
    artifactCard(scope, a, 'App · Version 3')
    expect(cards(a.id)).toHaveLength(2)
    endTurnOrigin(projectId)
  })
})
