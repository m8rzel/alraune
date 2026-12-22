import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { coordinatorToolDefs } from '../src/main/coordinator/tools'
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
