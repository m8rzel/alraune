// New project on another computer of the user: hub here ↔ real peer server and bridge there, real folders, gh as a dummy.
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ProjectSetUp } from '../src/shared/api/project-tools'
import type { Device, Project, UiEvent } from '../src/shared/types'
import { getRepo, initContext } from '../src/main/context'
import { cloneAsProject, cloneRepo, githubStatus, listRepos, sweepClones } from '../src/main/github/service'
import { startPeerServer, type PeerServer } from '../src/main/handoff/peer-server'
import { createPeerPins, type SettingsStore } from '../src/main/handoff/peer-pins'
import { createScheduleCache } from '../src/main/handoff/peer-schedules'
import { createPeerHub } from '../src/main/handoff/peers'
import { createRemoteBridge, sanitizeArgs, type RemoteStatus } from '../src/main/handoff/remote'
import type { PeerIdentity } from '../src/main/handoff/types'
import { createFolderTools } from '../src/main/projects/folders'
import { createSetUps } from '../src/main/projects/set-up'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'project-set-up-')))
const source = join(root, 'source')
mkdirSync(source)
execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: source })
writeFileSync(join(source, 'README.md'), '# x\n')
execFileSync('git', ['add', '.'], { cwd: source })
execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], { cwd: source })
const gh = join(root, 'gh')
// "slow": gh leaves the work to a child that goes on writing, like git does
writeFileSync(
  gh,
  `#!/bin/sh
case "$1 $2" in
  "auth status") [ -f "${root}/loggedout" ] && { echo "You are not logged into any GitHub hosts. To log in, run: gh auth login" >&2; exit 1; }; echo "Logged in to github.com account mini (keyring)"; exit 0 ;;
  "repo list") echo '[{"nameWithOwner":"mini/shop","isPrivate":true}]'; exit 0 ;;
  "repo clone") [ -f "${root}/loggedout" ] && { echo "To get started with GitHub CLI, please run:  gh auth login" >&2; exit 4; }
    case "$3" in */slow) mkdir -p "$4"; (while :; do mkdir -p "$4"; date > "$4/part"; sleep 0.05; done) & wait ;; *) git clone -q "${source}" "$4" ;; esac; exit $? ;;
esac
exit 2
`
)
chmodSync(gh, 0o755)
const before = process.env.LEITSTAND_GH_BIN
process.env.LEITSTAND_GH_BIN = gh
afterAll(() => {
  if (before === undefined) delete process.env.LEITSTAND_GH_BIN
  else process.env.LEITSTAND_GH_BIN = before
  rmSync(root, { recursive: true, force: true })
})

const cleanup: (() => unknown)[] = []
afterEach(async () => {
  rmSync(join(root, 'loggedout'), { force: true })
  while (cleanup.length) await cleanup.pop()!()
})
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(what: () => unknown, ms = 5000): Promise<void> {
  for (const end = Date.now() + ms; !what(); await sleep(15)) if (Date.now() > end) throw new Error('waited in vain: ' + what.toString())
}

const status: RemoteStatus = { deviceName: 'Mac mini', appVersion: '1', platform: 'darwin', cpuPercent: 1, memUsedGb: 1, memTotalGb: 8, runningThreads: 0, activeThreads: [], harnessSwitch: true, newProjects: true }
let n = 0
const newId = () => `prj_${'test'.repeat(3)}${++n}`
const OWN: PeerIdentity = { loginName: 'me@example.com', nodeId: 'n-book', nodeName: 'book' }

let home: string
let projects: string
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(root, 'home-')))
  projects = join(home, 'Projekte')
  mkdirSync(join(projects, 'laden'), { recursive: true })
  initContext({ dataDir: join(home, 'data'), deviceName: 'Mac mini' })
})
const entries = () => readdirSync(projects).sort()
const rows = () => getRepo().listProjects(true).filter((p) => p.id !== 'prj_inbox')

function setUps(over: Partial<Parameters<typeof createSetUps>[0]> = {}) {
  const folders = createFolderTools({ repo: getRepo(), dataDir: join(home, 'data'), home, volumes: null, start: () => projects })
  return { folders, ...createSetUps({ repo: getRepo(), folders, clone: cloneRepo, changed: () => undefined, waitMs: 80, leaseMs: 200, ...over }) }
}

/** The Mac mini behind a real server, and the hub of the MacBook */
async function connect(o: { old?: boolean; who?: PeerIdentity | null; jobs?: ReturnType<typeof setUps> } = {}) {
  const jobs = o.jobs ?? setUps()
  const calls: string[] = []
  const sinks = new Set<(e: UiEvent) => void>()
  const handlers: Record<string, (...a: never[]) => unknown> = {
    'projects.list': () => getRepo().listProjects(),
    'projects.icons': () => ({}),
    'threads.list': () => [],
    'projects.folders': (path: string | null) => jobs.folders.list(path),
    'projects.makeFolder': (parent: string, name: string) => jobs.folders.make(parent, name),
    'projects.setUp': (input: ProjectSetUp) => jobs.setUp(input),
    'projects.settle': (id: string) => jobs.settle(id),
    'github.status': () => githubStatus(),
    'github.repos': (owner: string | null) => listRepos(owner),
    'hub.schedules.host': () => ({ timeZone: 'Europe/Berlin', projects: [], tasks: [] })
  }
  const bridge = createRemoteBridge({
    handler: (ch) => (handlers[ch] ? (...a: unknown[]) => (calls.push(ch), handlers[ch](...(a as never[]))) : null),
    subscribe: (s) => (sinks.add(s), () => sinks.delete(s)),
    status: () => (o.old ? { ...status, newProjects: undefined } : status)
  })
  let port = 0
  const identity = { who: o.who === undefined ? OWN : o.who }
  const listen = (): Promise<PeerServer> => startPeerServer({ host: '127.0.0.1', port, repo: getRepo(), dataDir: join(home, 'data'), home, deviceName: 'Mac mini', verifier: async () => identity.who, remote: bridge })
  let server = await listen()
  port = server.port
  const settings = new Map<string, unknown>()
  const store = { getSetting: (k: string, f: unknown) => settings.get(k) ?? f, setSetting: (k: string, v: unknown) => void settings.set(k, structuredClone(v)), deleteSetting: (k: string) => void settings.delete(k) } as SettingsStore
  const seen: UiEvent[] = []
  const hub = createPeerHub({ pins: createPeerPins(store), schedules: createScheduleCache(store), computers: () => [{ id: 'n-mini', name: 'Mac mini' }, { id: 'n-studio', name: 'Studio' }], pinOwn: () => undefined, localProject: () => null, localThread: () => null, emit: (e) => seen.push(e), url: () => `http://127.0.0.1:${port}`, retryMs: 30, offMs: 50, graceMs: 5000, lostMs: 300 })
  const device = { id: 'n-mini', name: 'Mac mini', isSelf: false, online: true, leitstandRunning: true, tailscaleIp: '127.0.0.1' } as Device
  hub.sync([device])
  cleanup.push(() => bridge.close(), () => server.close(), () => hub.close())
  return {
    hub, jobs, calls, seen, identity, device,
    state: () => hub.projectDevices().find((d) => d.id === 'n-mini')?.state,
    cut: () => server.close(),
    back: async () => void (server = await listen())
  }
}

describe('new project on another computer', () => {
  it('folder: browse, create one, use it; it is listed here at once and exists once', async () => {
    const x = await connect()
    await until(() => x.state() === 'ready')
    const l = await x.hub.ask<{ path: string; folders: { name: string }[] }>('n-mini', 'projects.folders', [null])
    expect(l).toMatchObject({ path: projects, folders: [{ name: 'laden' }] })
    const path = await x.hub.ask<string>('n-mini', 'projects.makeFolder', [projects, 'neu'])
    const input = { id: newId(), name: 'Neu', color: '#2E7D57', path }
    const p = await x.hub.createProject('n-mini', input)
    expect(p).toMatchObject({ id: input.id, name: 'Neu', color: '#2E7D57', path })
    expect(x.hub.projects()).toMatchObject([{ id: input.id, device: { id: 'n-mini', name: 'Mac mini' } }])
    expect(x.hub.whereIs(input.id)?.device.id).toBe('n-mini')
    // The same again, as after a lost answer
    expect((await x.hub.createProject('n-mini', input))?.id).toBe(input.id)
    await expect(x.hub.createProject('n-mini', { ...input, id: newId() })).rejects.toThrow('schon das Projekt „Neu“')
    expect(rows()).toHaveLength(1)
  })

  it('checks the path over there', async () => {
    const x = await connect()
    await until(() => x.state() === 'ready')
    await expect(x.hub.createProject('n-mini', { id: newId(), name: 'x', path: '/Users/nobody/here' })).rejects.toThrow('existiert nicht')
    await expect(x.hub.createProject('n-mini', { id: newId(), name: 'x', path: '/usr/lib' })).rejects.toThrow('nur direkt am Rechner')
    await expect(x.hub.createProject('n-mini', { id: newId(), repo: 'mini/shop', path: '/usr/lib' })).rejects.toThrow('nur direkt am Rechner')
    expect(rows()).toEqual([])
  })

  it('GitHub: lists and clones over there, and says when nobody is signed in', async () => {
    const x = await connect()
    await until(() => x.state() === 'ready')
    expect(await x.hub.ask('n-mini', 'github.status', [])).toMatchObject({ loggedIn: true, account: 'mini' })
    expect(await x.hub.ask('n-mini', 'github.repos', [null])).toMatchObject([{ nameWithOwner: 'mini/shop' }])
    const p = await x.hub.createProject('n-mini', { id: newId(), repo: 'mini/shop', path: projects })
    expect(p).toMatchObject({ name: 'shop', path: join(projects, 'shop') })
    expect(existsSync(join(projects, 'shop', '.git'))).toBe(true)
    writeFileSync(join(root, 'loggedout'), '')
    expect(await x.hub.ask('n-mini', 'github.status', [])).toMatchObject({ installed: true, loggedIn: false })
    await expect(x.hub.createProject('n-mini', { id: newId(), repo: 'mini/other', path: projects })).rejects.toThrow('nicht angemeldet')
    expect(entries()).toEqual(['laden', 'shop'])
    expect(rows()).toHaveLength(1)
  })

  it('a clone longer than one answer: a short interruption does not matter', async () => {
    let go = (): void => undefined
    const jobs = setUps({ leaseMs: 3000, clone: async (repo, parent, signal) => (await new Promise<void>((r) => (go = r)), cloneRepo(repo, parent, signal)) })
    const x = await connect({ jobs })
    await until(() => x.state() === 'ready')
    const work = x.hub.createProject('n-mini', { id: newId(), repo: 'mini/shop', path: projects })
    await until(() => x.calls.filter((c) => c === 'projects.setUp').length > 2)
    await x.cut()
    await sleep(60)
    await x.back()
    go()
    expect(await work).toMatchObject({ name: 'shop' })
    expect(rows()).toHaveLength(1)
  })

  it('turned away for a moment while it is running there: goes on waiting instead of giving up', async () => {
    let go = (): void => undefined
    const jobs = setUps({ leaseMs: 3000, clone: async (repo, parent, signal) => (await new Promise<void>((r) => (go = r)), cloneRepo(repo, parent, signal)) })
    const x = await connect({ jobs })
    await until(() => x.state() === 'ready')
    const work = x.hub.createProject('n-mini', { id: newId(), repo: 'mini/shop', path: projects })
    await until(() => x.calls.filter((c) => c === 'projects.setUp').length > 1)
    x.identity.who = null
    await sleep(120)
    x.identity.who = OWN
    go()
    expect(await work).toMatchObject({ name: 'shop' })
    expect(rows()).toHaveLength(1)
  })

  it('connection gone in the middle: nothing half stays there, and the second try creates exactly one', async () => {
    const x = await connect()
    await until(() => x.state() === 'ready')
    const input = { id: newId(), repo: 'mini/slow', path: projects }
    const work = x.hub.createProject('n-mini', input)
    await until(() => readdirSync(projects).some((f) => f.startsWith('.alraune-clone-')))
    await x.cut()
    expect(await work).toBeNull()
    // Nobody asks anymore: what was running ends, its child process too, and the folder is gone for good
    await until(() => entries().length === 1)
    await sleep(200)
    expect(entries()).toEqual(['laden'])
    expect(rows()).toEqual([])
    expect(getRepo().getSetting('github.cloning', [])).toEqual([])
    await x.back()
    await until(() => x.state() === 'ready')
    expect(await x.hub.createProject('n-mini', { ...input, repo: 'mini/shop' })).toMatchObject({ id: input.id })
    expect(rows()).toHaveLength(1)
  })

  it('answer lost after creating: the same ID returns the project, clearing up finds it', async () => {
    const x = await connect()
    await until(() => x.state() === 'ready')
    const input = { id: newId(), name: 'Laden', path: join(projects, 'laden') }
    await x.jobs.setUp(input)
    expect(await x.hub.settleProject('n-mini', input.id)).toMatchObject({ id: input.id })
    const other = { id: newId(), repo: 'mini/slow', path: projects }
    const work = x.hub.createProject('n-mini', other).catch((e: Error) => e)
    await until(() => entries().length === 2)
    expect(await x.hub.settleProject('n-mini', other.id)).toBeNull()
    expect(await work).toBeInstanceOf(Error)
    expect(entries()).toEqual(['laden'])
    expect(rows().map((p: Project) => p.id)).toEqual([input.id])
  })

  it('switched off: listed with its last name, nothing can be created', async () => {
    const x = await connect()
    await until(() => x.state() === 'ready')
    await x.cut()
    await until(() => x.state() === 'offline')
    expect(x.hub.projectDevices()).toEqual([{ id: 'n-mini', name: 'Mac mini', state: 'offline' }, { id: 'n-studio', name: 'Studio', state: 'offline' }])
    await expect(x.hub.createProject('n-mini', { id: newId(), name: 'x', path: projects })).rejects.toThrow('nicht erreichbar')
    await expect(x.hub.ask('n-mini', 'projects.folders', [null])).rejects.toThrow('nicht erreichbar')
  })

  it('an older version there: shown as outdated, nothing is sent', async () => {
    const x = await connect({ old: true })
    await until(() => x.state() === 'outdated')
    await expect(x.hub.createProject('n-mini', { id: newId(), name: 'x', path: projects })).rejects.toThrow('zu alt')
    expect(x.calls).not.toContain('projects.setUp')
  })

  it('a device of somebody else, or one that only has a tag, gets nothing', async () => {
    const x = await connect()
    await until(() => x.state() === 'ready')
    const input = { id: newId(), name: 'x', path: join(projects, 'laden') }
    x.calls.length = 0
    for (const who of [null, { ...OWN, loginName: 'tagged-devices' }]) {
      x.identity.who = who
      for (const [channel, args] of [['projects.folders', [null]], ['projects.makeFolder', [projects, 'x']], ['github.repos', [null]], ['github.status', []]] as const) await expect(x.hub.ask('n-mini', channel, [...args]), channel).rejects.toThrow()
      await expect(x.hub.createProject('n-mini', input)).rejects.toThrow()
      await expect(x.hub.settleProject('n-mini', input.id)).rejects.toThrow()
    }
    expect(x.calls.filter((c) => /setUp|settle|older|makeFolder|github/.test(c))).toEqual([])
    expect(rows()).toEqual([])
    expect(entries()).toEqual(['laden'])
  })
})

describe('what comes in from outside', () => {
  it('keeps only known fields, never a device to pass it on to', () => {
    expect(sanitizeArgs('projects.folders', [null, 'n-x'])).toEqual([null])
    expect(sanitizeArgs('projects.makeFolder', ['/a', 'b', 'n-x'])).toEqual(['/a', 'b'])
    expect(sanitizeArgs('github.status', ['n-x'])).toEqual([])
    expect(sanitizeArgs('github.repos', ['firma', 'n-x'])).toEqual(['firma'])
    const id = newId()
    expect(sanitizeArgs('projects.setUp', [{ id, path: '/a', name: 'A', instructions: 'x' }])).toEqual([{ id, path: '/a', repo: null, color: null, name: 'A' }])
    for (const bad of [{ id: 'prj_inbox', path: '/a', name: 'A' }, { id, path: '/a' }, { id, path: '/a', name: 'A', color: 'url(x)' }]) expect(() => sanitizeArgs('projects.setUp', [bad])).toThrow()
  })

  it('an ID of another project is not handed out as the new one', async () => {
    const p = getRepo().createProject({ id: newId(), name: 'Alt', path: join(projects, 'laden') })
    await expect(setUps().setUp({ id: p.id, name: 'x', path: projects })).rejects.toThrow('Ungültig')
  })
})

describe('on this computer', () => {
  it('a folder and a clone', async () => {
    const { folders } = setUps()
    expect(await folders.add({ path: join(projects, 'laden'), name: 'Laden' })).toMatchObject({ name: 'Laden' })
    expect(await cloneAsProject('mini/shop', projects)).toMatchObject({ name: 'shop', path: join(projects, 'shop') })
    expect(getRepo().listProjects().filter((p) => p.name === 'shop')).toHaveLength(1)
    expect(entries()).toEqual(['laden', 'shop'])
  })

  it('the app quit during a clone: the rest is removed at the next start, nothing else', () => {
    const rest = join(projects, '.alraune-clone-0123456789ab')
    mkdirSync(rest)
    const away = join(root, 'drive', '.alraune-clone-0123456789ab')
    getRepo().setSetting('github.cloning', [rest, join(projects, 'laden'), away])
    sweepClones()
    expect(entries()).toEqual(['laden'])
    // Drive not connected: remembered for the next start
    expect(getRepo().getSetting('github.cloning', [])).toEqual([away])
  })
})
