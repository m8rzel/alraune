// artifact_publish and design_create don't silently create another artifact in a thread that already has one: the agent
// should continue the existing one (new version), unless the user explicitly wants a second one.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { getCtx, getRepo, initContext } from '../src/main/context'
import { createDesignForTool, publishArtifact } from '../src/main/mcp/tools'
import { moveArtifact } from '../src/main/hub/library-browse'
import { createHull } from '../src/main/sync/pieces'
import { ensureInbox } from '../src/main/threads/inbox'

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p))

beforeEach(() => {
  initContext({ dataDir: tmp('publish-guard-'), deviceName: 'test' })
  ensureInbox()
})

describe('artifact_publish in the same thread', () => {
  it('second artifact only with new_artifact, otherwise points to artifact_update with the id', () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Kunde', path: tmp('publish-p-') })
    const t = repo.createThread({ projectId: p.id, title: 'Wrapped', harness: 'claude-code', status: 'review' })
    const scope = { projectId: p.id, threadId: t.id }
    const first = publishArtifact(scope, { title: 'Wrapped', html: '<!doctype html><p>eins</p>' })
    expect(() => publishArtifact(scope, { title: 'Wrapped V2', html: '<!doctype html><p>zwei</p>' })).toThrow(new RegExp(`${first.id}.*artifact_update`))
    expect(repo.listArtifacts(p.id)).toHaveLength(1)
    const second = publishArtifact(scope, { title: 'Wrapped Extra', html: '<!doctype html><p>drei</p>', newArtifact: true })
    expect(second.id).not.toBe(first.id)
    // another thread may create freely
    const other = repo.createThread({ projectId: p.id, title: 'Anderes', harness: 'claude-code', status: 'review' })
    expect(() => publishArtifact({ projectId: p.id, threadId: other.id }, { title: 'Neu', markdown: '# neu' })).not.toThrow()
  })

  it('also applies once the artifact has been shared individually', () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Kunde', path: tmp('publish-p-') })
    const t = repo.createThread({ projectId: p.id, title: 'Wrapped', harness: 'claude-code', status: 'review' })
    const scope = { projectId: p.id, threadId: t.id }
    const first = publishArtifact(scope, { title: 'Wrapped', html: '<!doctype html><p>eins</p>' })
    moveArtifact(first.id, createHull(repo, getCtx().dataDir, 'artifact', first.id, p.id, 'Wrapped'), { piece: true })
    expect(() => publishArtifact(scope, { title: 'Wrapped V2', html: '<!doctype html><p>zwei</p>' })).toThrow(new RegExp(`${first.id}.*artifact_update`))
  })
})

describe('design_create in the same thread', () => {
  const boards = [{ name: 'Start', html: '<!doctype html><h1>Hi</h1>' }]
  function scopeOf() {
    const p = getRepo().createProject({ name: 'Kunde', path: tmp('publish-p-') })
    const t = getRepo().createThread({ projectId: p.id, title: 'App', harness: 'claude-code', status: 'review' })
    return { projectId: p.id, threadId: t.id }
  }

  it('second design only with new_design, otherwise points to the board tools', () => {
    const scope = scopeOf()
    const first = createDesignForTool(scope, { title: 'App', boards })
    expect(() => createDesignForTool(scope, { title: 'App V2', boards })).toThrow(new RegExp(`${first.id}.*design_add_board`))
    expect(createDesignForTool(scope, { title: 'Anderes', boards, newDesign: true }).id).not.toBe(first.id)
    expect(() => createDesignForTool({ ...scope, threadId: null }, { title: 'Koordinator', boards })).not.toThrow()
  })

  it('pages, designs and whiteboards do not block each other', () => {
    const scope = scopeOf()
    createDesignForTool(scope, { title: 'Tafel', boards: [], mode: 'whiteboard', notes: [] })
    createDesignForTool(scope, { title: 'Tafel 2', boards: [], mode: 'whiteboard', notes: [] })
    createDesignForTool(scope, { title: 'App', boards })
    // artifact_update must never overwrite a design: a page next to it is allowed
    expect(() => publishArtifact(scope, { title: 'Bericht', markdown: '# neu' })).not.toThrow()
  })
})
