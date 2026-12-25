// Share an artifact from the phone: formats, the file with its short-lived address, the read link
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { HubArtifact } from '../src/shared/api/hub'
import type { ShareLink } from '../src/shared/api/share'
import { getRepo, initContext } from '../src/main/context'
import { createArtifactShare, PHONE_LINK_DAYS } from '../src/main/handoff/artifact-share'
import { startPeerServer } from '../src/main/handoff/peer-server'
import { createRemoteBridge, type RemoteBridge } from '../src/main/handoff/remote'
import { downloadFileName, writeDownload } from '../src/main/hub/download'
import { getHubArtifact } from '../src/main/hub/library'
import { publishArtifact } from '../src/main/mcp/tools'
import { openMedia } from '../src/main/threads/media'
import { INBOX_PROJECT_ID } from '../src/shared/types'

let dataDir: string
let page: HubArtifact
const bridges: RemoteBridge[] = []
const phone = { loginName: 'a', nodeId: 'n1', nodeName: 'iPhone' }

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'alraune-share-'))
  initContext({ dataDir, deviceName: 'Mac' })
  const folder = join(dataDir, 'projekt')
  mkdirSync(folder)
  const projectId = getRepo().createProject({ name: 'App', path: folder }).id
  const a = await publishArtifact({ projectId, threadId: null }, { title: 'Übersicht 2026', html: '<!doctype html><h1>Hallo</h1>' })
  page = getHubArtifact(a.id)
  return () => rmSync(dataDir, { recursive: true, force: true })
})
afterEach(() => {
  while (bridges.length) bridges.pop()!.close()
  vi.useRealTimers()
})

type Handlers = Record<string, (...a: never[]) => unknown>
const share = (handlers: Handlers = {}, artifact = getHubArtifact) =>
  createArtifactShare({ artifact, handler: (c) => (handlers[c] as ((...a: unknown[]) => unknown) | undefined) ?? null, fileName: downloadFileName, write: writeDownload })
function bridgeWith(artifactShare = share()) {
  const audited: string[] = []
  const bridge = createRemoteBridge({ handler: () => null, subscribe: () => () => undefined, status: () => ({}) as never, media: { file: () => null, open: openMedia }, artifactShare, audit: (c) => audited.push(c) })
  bridges.push(bridge)
  const post = (path: string, body: unknown, who = phone) => bridge.handle('POST', `/leitstand/remote/${path}`, new URLSearchParams(), async () => body, who)
  return { bridge, post, audited }
}

const ready = () => ({ phase: 'ready' })
const DAY = 86_400_000
const link = (over: Partial<ShareLink> = {}): ShareLink => ({
  id: 'l1', url: 'https://cloud/l/1#k', hasPassword: false, createdAt: '', updatedAt: new Date(Date.now() + 1000).toISOString(),
  expiresAt: new Date(Date.now() + 5 * DAY).toISOString(), target: { kind: 'artifact', id: page.id, title: null }, ...over,
})

describe('artifact as a file', () => {
  it('arrives over HTTP with its real name, only on the same device', async () => {
    const { bridge } = bridgeWith()
    const server = await startPeerServer({ host: '127.0.0.1', port: 0, repo: getRepo(), dataDir, home: dataDir, deviceName: 'Mac', verifier: async () => phone, remote: bridge })
    try {
      const url = `http://127.0.0.1:${server.port}`
      const res = await fetch(`${url}/leitstand/remote/artifact-download`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-leitstand': '1' }, body: JSON.stringify({ artifactId: page.id, format: 'html' }) })
      const { result } = (await res.json()) as { result: { path: string; name: string } }
      expect(result.name).toBe(downloadFileName(page.id, 'html'))
      expect(result.path).toMatch(/^\/leitstand\/media\/[\w-]+\/media\.html$/)
      const file = await fetch(url + result.path)
      expect([file.status, await file.text()]).toEqual([200, expect.stringContaining('<h1>Hallo</h1>')])
      expect((await bridge.media(result.path, null, { ...phone, nodeId: 'n2' })).status).toBe(403)
    } finally {
      await server.close()
    }
  })

  it('is removed when the address expires and when remote control ends', async () => {
    const made: string[] = []
    const real = share()
    const { bridge, post } = bridgeWith({ ...real, file: async (...a) => { const f = await real.file(...a); made.push(f.file); return f } })
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
    await post('artifact-download', { artifactId: page.id, format: 'zip' })
    expect(existsSync(made[0])).toBe(true)
    vi.advanceTimersByTime(11 * 60_000)
    vi.useRealTimers()
    await vi.waitFor(() => expect(existsSync(made[0])).toBe(false))
    await post('artifact-download', { artifactId: page.id, format: 'html' })
    expect(existsSync(made[1])).toBe(true)
    bridge.close()
    await vi.waitFor(() => expect(existsSync(made[1])).toBe(false))
  })

  it('refuses unknown formats, versions and artifacts', async () => {
    const { post } = bridgeWith()
    for (const body of [{ artifactId: page.id, format: 'md' }, { artifactId: page.id, format: '../x' }, { artifactId: 'nope', format: 'html' }, { artifactId: page.id, format: 'html', version: 0 }, { format: 'html' }])
      expect((await post('artifact-download', body)).status).toBe(400)
    expect((await post('artifact-download', { artifactId: page.id, format: 'html' }, { ...phone, nodeId: undefined } as never)).status).toBe(403)
  })
})

describe('what can be shared', () => {
  it('lists the formats of the download menu and says why there is no link', async () => {
    const o = await share({ 'sync.status': () => ({ phase: 'off' }) }).options(page.id)
    expect(o.formats.map((f) => f.format)).toEqual(['html', 'zip', 'pdf', 'png', 'png2x'])
    expect(o.link.blocked).toContain('Speicherort')
    const live = await share({ 'sync.status': ready, 'share.artifactLinkInfo': () => ({ type: 'html', reason: null, live: true, runtime: true }) }).options(page.id)
    expect(live.link).toEqual({ blocked: null, external: false, days: PHONE_LINK_DAYS, live: true })
  })

  it('a link artifact shares its own address, but only web addresses', async () => {
    const at = (path: string) => share({}, () => ({ ...page, kind: 'link', path }))
    expect(await at('https://example.com/a').link('x')).toEqual({ url: 'https://example.com/a', expiresAt: null })
    expect((await at('https://example.com/a').options('x')).link).toMatchObject({ blocked: null, external: true })
    expect((await at('file:///etc/passwd').options('x')).link.blocked).toBeTruthy()
  })
})

describe('read link', () => {
  const versions = () => [{ createdAt: new Date(Date.now() - 1000).toISOString() }]
  const setup = (links: ShareLink[]) => {
    const create = vi.fn((..._a: unknown[]) => link({ id: 'new', url: 'https://cloud/l/new#k' }))
    return { create, s: share({ 'sync.status': ready, 'share.get': () => ({ links }), 'hub.artifacts.versions': versions, 'share.linkCreate': create }) }
  }

  it('creates one for the artifact alone, with an expiry', async () => {
    const { s, create } = setup([])
    expect((await s.link(page.id)).url).toBe('https://cloud/l/new#k')
    expect(create).toHaveBeenCalledWith(page.projectId, PHONE_LINK_DAYS, { kind: 'artifact', id: page.id }, null, { scripts: true })
  })

  it('reuses one that shows the current version', async () => {
    const { s, create } = setup([link()])
    expect((await s.link(page.id)).url).toBe('https://cloud/l/1#k')
    expect(create).not.toHaveBeenCalled()
  })

  it.each([
    ['of another artifact', { target: { kind: 'artifact' as const, id: 'other', title: null } }],
    ['of the whole project', { target: null }],
    ['with a password', { hasPassword: true }],
    ['of another device', { url: null }],
    ['that ends soon', { expiresAt: new Date(Date.now() + DAY / 2).toISOString() }],
    ['with an older version', { updatedAt: new Date(Date.now() - DAY).toISOString() }],
  ])('leaves a link %s alone', async (_n, over) => {
    const { s, create } = setup([link(over)])
    await s.link(page.id)
    expect(create).toHaveBeenCalledOnce()
  })

  it('two taps make one link', async () => {
    const { s, create } = setup([])
    const [a, b] = await Promise.all([s.link(page.id), s.link(page.id)])
    expect(a).toEqual(b)
    expect(create).toHaveBeenCalledOnce()
  })

  it('without a project: own shell, given back if it fails', async () => {
    const release = vi.fn()
    const loose = (create: () => unknown) =>
      share({ 'sync.status': ready, 'share.pieceStart': () => ({ projectId: 'hull' }), 'share.pieceRelease': release, 'share.linkCreate': create }, () => ({ ...page, projectId: INBOX_PROJECT_ID }))
    const ok = vi.fn(() => link())
    await loose(ok).link(page.id)
    expect(ok.mock.calls[0]).toEqual(['hull', PHONE_LINK_DAYS, { kind: 'artifact', id: page.id }, null, { scripts: true }])
    expect(release).not.toHaveBeenCalled()
    await expect(loose(() => { throw new Error('offline') }).link(page.id)).rejects.toThrow('offline')
    expect(release).toHaveBeenCalledWith('hull')
  })

  it('goes through the remote channel and is logged', async () => {
    const { s } = setup([])
    const { post, audited } = bridgeWith(s)
    expect(await post('call', { channel: 'remote.artifact.link', args: [page.id] })).toMatchObject({ status: 200, body: { result: { url: 'https://cloud/l/new#k' } } })
    expect(audited).toEqual(['remote.artifact.link'])
  })
})
