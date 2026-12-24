// Images and videos attached directly to the chat: copy, project chat, access, playback in parts, iPhone.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { INBOX_PROJECT_ID } from '@shared/types'
import { mediaUrl, type ResultFilesMeta } from '@shared/result-files'
import { getRepo, initContext } from '../src/main/context'
import { buildCoordinatorHistory } from '../src/main/coordinator/coordinator'
import { collectAttachmentRoots } from '../src/main/handoff/bundle'
import { startPeerServer } from '../src/main/handoff/peer-server'
import { createRemoteBridge } from '../src/main/handoff/remote'
import { countLocalFiles } from '../src/main/sync/local-files'
import { fileMenuItems } from '../src/main/threads/file-menu'
import { mediaPath, openMedia, parseRange, phoneMediaPath } from '../src/main/threads/media'
import { attachedText, attachToProjectChat, attachToThread, filesInText, filesOfProject, forgetAccessCache, mayAccess } from '../src/main/threads/result-files'

const base = realpathSync(mkdtempSync(join(tmpdir(), 'leitstand-media-')))
const dataDir = join(base, '.config', 'data')
const worktree = join(base, 'wt')
let projectId = ''
let threadId = ''

const metaOf = (thread: string | null) =>
  getRepo()
    .listMessages(projectId, thread, 50)
    .filter((m) => m.kind === 'result_files')
    .map((m) => ({ m, meta: m.meta as unknown as ResultFilesMeta & { threadId?: string } }))
const read = async (s: NodeJS.ReadableStream | null) => {
  let out = ''
  if (s) for await (const c of s) out += String(c)
  return out
}

beforeEach(() => {
  rmSync(worktree, { recursive: true, force: true })
  mkdirSync(join(worktree, '.geheim'), { recursive: true })
  writeFileSync(join(worktree, 'clip.mp4'), '0123456789')
  writeFileSync(join(worktree, 'bericht.pdf'), 'pdf')
  writeFileSync(join(worktree, '.geheim', 'a.png'), 'x')
  initContext({ dataDir, deviceName: 'Test' })
  const repo = getRepo()
  projectId = repo.createProject({ name: 'P', path: worktree }).id
  threadId = repo.createThread({ projectId, title: 'Video', harness: 'claude-code' }).id
  forgetAccessCache()
})

describe('images and videos directly in the chat', () => {
  it('appear in the thread and in the project chat, other files only in the thread', async () => {
    const r = await attachToThread(threadId, ['clip.mp4', 'bericht.pdf'], 'Zwischenstand')
    expect(r.missing).toEqual([])
    const [inThread] = metaOf(threadId)
    expect(inThread.meta.attached).toBe(true)
    expect(inThread.meta.files.map((f) => f.kind)).toEqual(['video', 'pdf'])
    const [inChat] = metaOf(null)
    expect(inChat.m.content).toBe('Zwischenstand')
    expect(inChat.meta.threadId).toBe(threadId)
    expect(inChat.meta.files.map((f) => f.source)).toEqual([join(worktree, 'clip.mp4')])
    // one file, not two: in the list of the project and when sharing
    expect(filesOfProject(projectId).map((f) => [f.kind, f.threadId])).toEqual(expect.arrayContaining([['video', threadId], ['pdf', threadId]]))
    expect(filesOfProject(projectId)).toHaveLength(2)
    expect(countLocalFiles(getRepo(), projectId).resultFiles).toBe(2)
    expect(buildCoordinatorHistory([inChat.m])).toContain('(files attached by thread "Video") clip.mp4 – Zwischenstand')
  })

  it('stay visible after the worktree is gone or the file was overwritten', async () => {
    const { files } = await attachToThread(threadId, ['clip.mp4'])
    writeFileSync(join(worktree, 'clip.mp4'), 'neu')
    rmSync(worktree, { recursive: true })
    expect(readFileSync(files[0].path, 'utf8')).toBe('0123456789')
    expect(mayAccess(files[0].path)).toBe(true)
    expect(mediaPath(files[0].path)).toBe(files[0].path)
  })

  it('takes images and videos from the temp folder, but nothing else and nothing hidden', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'rec-'))
    for (const f of ['aufnahme.mov', 'notiz.txt', '.versteckt.png']) writeFileSync(join(tmp, f), 'x')
    symlinkSync(join(tmp, 'notiz.txt'), join(tmp, 'link.png'))
    const r = await attachToThread(threadId, ['aufnahme.mov', 'notiz.txt', '.versteckt.png', 'link.png'].map((f) => join(tmp, f)).concat('.geheim/a.png'))
    expect(r.files.map((f) => f.source)).toEqual([join(tmp, 'aufnahme.mov')])
    expect(r.missing).toHaveLength(4)
    expect(attachedText(r)).toMatch(/^1 file\(s\) attached – not attached: .*notiz\.txt/)
  })

  it('no project chat for chats without a project', async () => {
    const repo = getRepo()
    if (!repo.getProject(INBOX_PROJECT_ID)) repo.db.prepare("INSERT INTO projects (id, name, path, created_at, updated_at) VALUES (?, 'Ohne Projekt', ?, '', '')").run(INBOX_PROJECT_ID, worktree)
    const t = repo.createThread({ projectId: INBOX_PROJECT_ID, title: 'Lose', harness: 'claude-code' })
    await attachToThread(t.id, [join(worktree, 'clip.mp4')])
    expect(repo.listMessages(INBOX_PROJECT_ID, t.id, 10)).toHaveLength(1)
    expect(repo.listMessages(INBOX_PROJECT_ID, null, 10)).toHaveLength(0)
  })

  it('the coordinator shows files of the project itself', async () => {
    await attachToProjectChat(projectId, ['clip.mp4', 'fehlt.png'])
    expect(metaOf(null).map((x) => x.m.role)).toEqual(['coordinator'])
  })

  it('a file named in the answer is not shown a second time', async () => {
    await attachToThread(threadId, ['clip.mp4'])
    getRepo().addMessage({ projectId, threadId, role: 'thread', kind: 'text', content: 'Fertig: `clip.mp4`' })
    expect(filesInText(threadId)).toEqual([])
  })

  it('copies travel along to another device', async () => {
    const { files } = await attachToThread(threadId, ['clip.mp4'])
    const messages = getRepo().db.prepare('SELECT * FROM messages WHERE project_id = ?').all(projectId)
    const roots = collectAttachmentRoots({ messages } as never, dataDir, [])
    expect(roots.map((r) => files[0].path.startsWith(r.sourcePath))).toEqual([true])
  })
})

describe('playback', () => {
  it('understands the ranges a player asks for', () => {
    expect(parseRange(null, 10)).toBeNull()
    expect(parseRange('bytes=0-', 10)).toEqual({ start: 0, end: 9 })
    expect(parseRange('bytes=2-4', 10)).toEqual({ start: 2, end: 4 })
    expect(parseRange('bytes=8-99', 10)).toEqual({ start: 8, end: 9 })
    expect(parseRange('bytes=-3', 10)).toEqual({ start: 7, end: 9 })
    expect(parseRange('bytes=10-', 10)).toBe('invalid')
    expect(parseRange('bytes=0-', 0)).toBe('invalid')
  })

  it('delivers exactly the requested part', async () => {
    const r = await openMedia(join(worktree, 'clip.mp4'), 'bytes=2-4')
    expect(r).toMatchObject({ status: 206, headers: { 'content-range': 'bytes 2-4/10', 'content-length': '3', 'content-type': 'video/mp4' } })
    expect(await read(r!.stream)).toBe('234')
    expect((await openMedia(join(worktree, 'clip.mp4'), 'bytes=20-'))?.status).toBe(416)
  })

  it('plays only what the chat may access', () => {
    expect(mediaPath(join(worktree, 'clip.mp4'))).toBe(join(worktree, 'clip.mp4'))
    expect(mediaPath(join(worktree, 'bericht.pdf'))).toBeNull()
    writeFileSync(join(base, 'fremd.mp4'), 'x')
    expect(mediaPath(join(base, 'fremd.mp4'))).toBeNull()
  })

  it('the phone gets the original of an image too, but nothing else', async () => {
    writeFileSync(join(worktree, 'bild.jpg'), 'jpg')
    writeFileSync(join(base, 'fremd.jpg'), 'x')
    expect(mediaPath(join(worktree, 'bild.jpg'))).toBeNull()
    expect(phoneMediaPath(join(worktree, 'bild.jpg'))).toBe(join(worktree, 'bild.jpg'))
    expect(phoneMediaPath(join(worktree, 'clip.mp4'))).toBe(join(worktree, 'clip.mp4'))
    for (const p of [join(worktree, 'bericht.pdf'), join(worktree, '.geheim', 'a.png'), join(base, 'fremd.jpg')]) expect(phoneMediaPath(p)).toBeNull()
    const r = await openMedia(join(worktree, 'bild.jpg'), null)
    expect(r?.headers['content-type']).toBe('image/jpeg')
    expect(await read(r!.stream)).toBe('jpg')
  })

  it('addresses keep umlauts and spaces', () => {
    const seg = new URL(mediaUrl('/a/Über uns.mp4', 5)).pathname.split('/')[1]
    expect(Buffer.from(seg, 'base64url').toString('utf8')).toBe('/a/Über uns.mp4')
  })

  it('iPhone: only with a token, only on the device that fetched it', async () => {
    const bridge = createRemoteBridge({ handler: () => null, subscribe: () => () => undefined, status: () => ({}) as never, media: { file: mediaPath, open: openMedia } })
    const who = { login: 'a', nodeId: 'n1', nodeName: 'iPhone' } as never
    const ask = (path: string) => bridge.handle('POST', '/leitstand/remote/media-token', new URLSearchParams(), async () => ({ path }), who)
    expect((await ask('/etc/hosts')).status).toBe(404)
    const { path } = ((await ask(join(worktree, 'clip.mp4'))).body as { result: { path: string } }).result
    expect(path).toMatch(/\/media\.mp4$/)
    expect(await read((await bridge.media(path, 'bytes=0-1', who)).stream)).toBe('01')
    expect((await bridge.media(path, null, { login: 'a', nodeId: 'n2' } as never)).status).toBe(403)
    expect((await bridge.media('/leitstand/media/falsch/media.mp4', null, who)).status).toBe(403)
    bridge.close()
  })

  it('iPhone: the player gets the parts over HTTP without the header, everything else still needs it', async () => {
    const remote = createRemoteBridge({ handler: () => null, subscribe: () => () => undefined, status: () => ({}) as never, media: { file: mediaPath, open: openMedia } })
    const server = await startPeerServer({ host: '127.0.0.1', port: 0, repo: getRepo(), dataDir, home: base, deviceName: 'Mac', verifier: async () => ({ loginName: 'a', nodeId: 'n1', nodeName: 'iPhone' }), remote })
    const url = `http://127.0.0.1:${server.port}`
    try {
      const post = (headers: Record<string, string>) => fetch(`${url}/leitstand/remote/media-token`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ path: join(worktree, 'clip.mp4') }) })
      expect((await post({})).status).toBe(403)
      const { result } = (await (await post({ 'x-leitstand': '1' })).json()) as { result: { path: string } }
      const part = await fetch(url + result.path, { headers: { range: 'bytes=3-5' } })
      expect([part.status, part.headers.get('content-range'), await part.text()]).toEqual([206, 'bytes 3-5/10', '345'])
      expect(await (await fetch(url + result.path)).text()).toBe('0123456789')
    } finally {
      await server.close()
      remote.close()
    }
  })
})

describe('right-click menu of a file', () => {
  const act = { copyImage: () => undefined, save: () => undefined, reveal: () => undefined }
  const labels = (kind: 'image' | 'video' | 'pdf', platform: NodeJS.Platform) => fileMenuItems({ path: '/a/b', kind }, platform, act).map((i) => i.label ?? '-')

  it('copies, saves and shares the file', () => {
    expect(labels('image', 'darwin')).toEqual(['Bild kopieren', 'Bild sichern unter …', 'Teilen', '-', 'Im Finder zeigen'])
    expect(labels('video', 'darwin')).toEqual(['Video sichern unter …', 'Teilen', '-', 'Im Finder zeigen'])
    expect(fileMenuItems({ path: '/a/b', kind: 'image' }, 'darwin', act)[2]).toMatchObject({ role: 'shareMenu', sharingItem: { filePaths: ['/a/b'] } })
  })

  it('the share menu exists only on the Mac', () => {
    expect(labels('pdf', 'win32')).toEqual(['Sichern unter …', '-', 'Im Finder zeigen'])
  })
})
