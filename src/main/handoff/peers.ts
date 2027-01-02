// Projects of the user's other computers in this app: the counterpart to remote.ts. One connection per reachable computer
// keeps its projects and chats at hand and passes on its live events; calls from the UI that concern one of them are answered
// over there (setPeerRoute in ipc/handle.ts). The other computer decides what is allowed, exactly as with the phone.
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'
import type { AttachmentImport } from '@shared/api/ui'
import { SCHEDULE_HERE, type ScheduleDevice, type ScheduleDeviceState, type ScheduleHost } from '@shared/api/hub'
import { peerInboxDevice, peerInboxId, type PeerChat, type PeerProject } from '@shared/api/peers'
import { splitAttachments } from '@shared/attachments'
import { PRODUCT_NAME } from '@shared/brand'
import { t } from '@shared/i18n'
import type { ThreadDetail } from '@shared/ipc'
import { INBOX_PROJECT_ID, type Device, type Message, type PeerDevice, type Project, type Thread, type UiEvent } from '@shared/types'
import type { ProjectDevice, ProjectSetUp } from '@shared/api/project-tools'
import { NOT_THERE } from '../ipc/handle'
import { fetchLock } from './transfer'
import { isListedHere, runsThere, type LocalProject, type PeerPin, type PeerPins } from './peer-pins'
import { PEER_VIEWS, peerView } from './peer-artifacts'
import type { ScheduleCache } from './peer-schedules'
import { ARTIFACT_PREVIEW_PREFIX, ATTACHMENT_CHUNK_BYTES, type EventsResponse, type PeerChannel, type RemoteStatus } from './remote'

export interface PeerDeps {
  /** This computer's own state decides who a project belongs to: active here = here, handed off = there. */
  localProject: (id: string) => LocalProject | null
  localThread: (id: string) => Pick<Thread, 'lockedByDevice'> | null
  /** Projects of the other computers pinned here */
  pins: PeerPins
  /** Last known scheduled tasks of the other computers */
  schedules: ScheduleCache
  /** The user's other computers the app has been seen on, also while they are off */
  computers?: () => PeerDevice[]
  /** The project has a row of its own here by now: pin that one */
  pinOwn: (id: string) => void
  /** Only to the windows: these events must not reach the phone, sync or listeners of this computer */
  emit: (e: UiEvent) => void
  url: (d: Device) => string
  /** Waiting times in ms (shorter in tests) */
  retryMs?: number
  offMs?: number
  graceMs?: number
  lostMs?: number
}

/** Answered by the other computer when the project, chat or file belongs to it */
const FORWARD: ReadonlySet<string> = new Set([
  'chat.list',
  'chat.send',
  'chat.stop',
  'threads.list',
  'threads.get',
  'threads.start',
  'threads.send',
  'threads.stop',
  'threads.resume',
  'threads.markRead',
  'threads.setModel',
  'threads.setStatus',
  'threads.setReminder',
  'threads.diff',
  'threads.diffFile',
  'threads.mergePreview',
  'threads.merge',
  'threads.discard',
  'threads.costs',
  'threads.sessions',
  'accounts.thread',
  'accounts.project',
  'accounts.setThread',
  'accounts.setProject',
  'coordinator.effective',
  'coordinator.set',
  'messages.react',
  'messages.delete',
  'messages.edit',
  'decisions.list',
  'decisions.answer',
  'memory.list',
  'memory.versions',
  'memory.save',
  'memory.create',
  'routing.rules',
  'harness.list',
  'quota.list',
  'artifacts.list',
  'hub.artifacts.card',
  'hub.artifacts.thumbnail',
  'files.ofThread',
  'files.inText',
  'files.ofProject',
  'files.info',
  'files.thumbnail',
  'files.textHead',
  'attachments.info',
  'attachments.preview',
  'attachments.dataStart',
  'attachments.dataFinish',
  'attachments.dataAbort'
] satisfies PeerChannel[])

/** Only speeds things up here; over there it isn't needed */
const QUIET: ReadonlySet<string> = new Set(['chat.prewarm', 'threads.prewarm', 'threads.prewarmNew'])

/** Everything else under these names works on a chat, thread or file: never on the copy of a handed-off project here */
const REFUSE = /^(chat|threads|messages|decisions|memory|files|attachments|artifacts|coordinator|accounts|pty|sim|routing\.preview|hub\.(artifacts|design|docs|runtime|workdir|models|connectors\.(forPick|setForPick)|skills\.(forPick|setForPick)|plugins\.(forPick|setForPick)))(\.|$)/

/** Named by the ID of a thread */
const BY_THREAD = /^(threads\.(?!list$|start$|prewarmNew$)|accounts\.(thread|setThread)$|files\.(ofThread|inText)$)/

/** These name a file by its path instead of an ID */
const BY_PATH = /^(files\.(info|thumbnail|textHead|fetch|reveal|open|menu|saveTo|copyToProject)|attachments\.(info|preview|open|reveal))$/

const PASS_ON: ReadonlySet<UiEvent['type']> = new Set<UiEvent['type']>(['project.updated', 'chat.changed', 'message.created', 'message.delta', 'thread.updated', 'checklist.updated', 'decision.updated', 'coordinator.busy'])

const MAX_IDS = 50_000
const CALL_MS = 60_000
/** Applying changes or a slow preview may take longer */
const LONG_CALL_MS = 5 * 60_000
const LONG_CALLS: ReadonlySet<string> = new Set(['threads.merge', 'threads.discard', 'threads.mergePreview', 'chat.send', 'threads.send', 'threads.start', 'hub.schedules.runNow'])
/** Tokens for previews and videos are valid for 10 min over there */
const TOKEN_MS = 8 * 60_000

class PeerCallError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

interface Session {
  device: PeerDevice
  url: string
  projects: Project[]
  chats: Thread[]
  icons: Record<string, string>
  /** null = not loaded yet, false = version over there doesn't know the call */
  schedules: ScheduleHost | false | null
  /** Projects can be created there from here; null and false as above */
  newProjects: boolean | null
  /** Number of the last request for the projects, and of the one the list is from */
  asked: number
  loaded: number
  /** Failed attempts in a row */
  failed: number
  /** Control by other computers is turned off over there */
  off: boolean
  lastOk: number
  closed: boolean
  abort: AbortController
  wake: () => void
  timers: Map<string, NodeJS.Timeout>
}

interface Owner {
  deviceId: string
  projectId: string
  threadId: string | null
}

export type ScheduleChannel = Extract<PeerChannel, `hub.schedules.${string}`>

export type ProjectChannel = Extract<PeerChannel, 'projects.folders' | 'projects.makeFolder' | 'projects.setUp' | 'projects.settle' | `github.${string}`>

export interface PeerHub {
  /** Current device list: connects to new computers and lets go of those that are gone */
  sync(devices: Device[]): void
  projects(): PeerProject[]
  chats(): PeerChat[]
  /** Pin on this computer, only for projects without an own row here */
  pin(projectId: string, pinned: boolean): void
  icons(): Record<string, string>
  /** Scheduled tasks of the other computers, unreachable ones with their last known state */
  schedules(): ScheduleDevice[]
  /** Change a scheduled task over there; the list is up to date again afterwards. Throws if that isn't possible right now. */
  schedule<T>(deviceId: string, channel: ScheduleChannel, args: unknown[]): Promise<T>
  /** Ask that computer for its tasks again; false = no answer, what is known here may be outdated */
  reloadSchedules(deviceId: string): Promise<boolean>
  /** Where a new project can be created, unreachable computers included */
  projectDevices(): ProjectDevice[]
  /** Ask that computer something for a new project there */
  ask<T>(deviceId: string, channel: ProjectChannel, args: unknown[]): Promise<T>
  /** Create a project there; it is in projects() afterwards. null = the connection broke off, nobody knows how it ended. */
  createProject(deviceId: string, input: ProjectSetUp): Promise<Project | null>
  /** After that: stop it if it is still running, and say whether the project exists */
  settleProject(deviceId: string, id: string): Promise<Project | null>
  /** Forget the last known tasks of all computers that aren't among these */
  keepSchedulesOf(deviceIds: string[]): void
  /** Address and name of the computer a project runs on, null = not on another one */
  whereIs(projectId: string): { url: string; device: PeerDevice } | null
  /** null = the call belongs to this computer */
  route(channel: string, args: unknown[]): Promise<unknown> | null
  /** File of an artifact over there for the preview; null = the artifact isn't there */
  artifact(id: string, rel: string): Promise<Response> | null
  /** Video or audio of a chat over there; null = the file isn't from there */
  media(path: string, range: string | null): Promise<Response> | null
  close(): void
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** "No project" exists on every computer under the same ID: tell them apart in everything that comes from there */
function inboxIn<T>(v: T, to: string): T {
  if (Array.isArray(v)) return v.map((x) => inboxIn(x, to)) as T
  if (!isObj(v)) return v
  const out: Record<string, unknown> = {}
  for (const [k, x] of Object.entries(v)) out[k] = k === 'projectId' && x === INBOX_PROJECT_ID ? to : typeof x === 'object' ? inboxIn(x, to) : x
  return out as T
}

/** And back again in the arguments */
function inboxOut(v: unknown): unknown {
  if (typeof v === 'string') return peerInboxDevice(v) ? INBOX_PROJECT_ID : v
  if (!isObj(v)) return v
  return typeof v.projectId === 'string' && peerInboxDevice(v.projectId) ? { ...v, projectId: INBOX_PROJECT_ID } : v
}

export function createPeerHub(deps: PeerDeps): PeerHub {
  const retryMs = deps.retryMs ?? 5000
  const offMs = deps.offMs ?? 60_000
  const graceMs = deps.graceMs ?? 90_000
  const lostMs = deps.lostMs ?? 30_000
  const sessions = new Map<string, Session>()
  /** Threads, messages, decisions, artifacts … seen from there */
  const ids = new Map<string, Owner>()
  /** Projects seen from there, also while the computer is unreachable: then say so instead of showing an empty project */
  const known = new Map<string, PeerDevice>()
  const paths = new Map<string, string>()
  const tokens = new Map<string, { path: string; until: number }>()
  /** Computer whose chat is open. The same path can exist on both; only the open chat tells which file is meant. */
  let focus: string | null = null

  const remember = <V>(map: Map<string, V>, key: string, value: V): void => {
    map.delete(key)
    map.set(key, value)
    if (map.size > MAX_IDS) map.delete(map.keys().next().value as string)
  }

  // ---------- What belongs to whom ----------

  const projectThere = (id: string, d: PeerDevice): boolean => runsThere(deps.localProject(id), d)
  const threadThere = (id: string, d: PeerDevice): boolean => {
    const here = deps.localThread(id)
    return !here || here.lockedByDevice === d.name
  }
  /** Event or ID from there: shown only if this computer doesn't have the project (or chat) itself */
  const visible = (projectId: string, threadId: string | null, d: PeerDevice): boolean =>
    projectId === INBOX_PROJECT_ID ? !threadId || threadThere(threadId, d) : projectThere(projectId, d)

  /** Same project on two other computers: the first one wins, so that a call always goes where the list says */
  const projectsBy = (): Map<string, { s: Session; p: Project }> => {
    const out = new Map<string, { s: Session; p: Project }>()
    for (const s of sessions.values()) for (const p of s.projects) if (!out.has(p.id) && projectThere(p.id, s.device)) out.set(p.id, { s, p })
    return out
  }

  /** ID of the computer an ID belongs to, null = this one */
  function ownerOf(id: unknown): string | null {
    if (typeof id !== 'string' || !id || id === INBOX_PROJECT_ID) return null
    const inbox = peerInboxDevice(id)
    if (inbox) return inbox
    const there = projectsBy().get(id)
    if (there) return there.s.device.id
    const before = known.get(id) ?? deps.pins.get(id)?.device
    // A handed-off project stays visible here as a locked copy when the other computer is gone
    if (before && !deps.localProject(id)) return before.id
    const o = ids.get(id)
    if (!o) return null
    const d = sessions.get(o.deviceId)?.device ?? known.get(o.projectId)
    if (d && visible(o.projectId, o.threadId, d)) return o.deviceId
    ids.delete(id)
    return null
  }

  const pathOwner = (path: unknown): string | null => (typeof path === 'string' && focus && paths.get(path) === focus ? focus : null)

  function ownerOfCall(channel: string, args: unknown[]): string | null {
    const [a, b] = args
    if (channel === 'attachments.dataStart' || channel === 'attachments.import') return ownerOf(b)
    if (BY_PATH.test(channel)) return pathOwner(Array.isArray(a) ? a[0] : a)
    if (isObj(a)) return ownerOf(a.projectId) ?? ownerOf(a.threadId)
    return ownerOf(a)
  }

  /**
   * A thread opened before the list it is in has arrived (link, recently opened): ask who has it. Only for IDs that this
   * computer doesn't know either; several views ask at the same time, one question is enough.
   */
  const searches = new Map<string, Promise<boolean>>()
  function find(threadId: string): Promise<boolean> {
    const running = searches.get(threadId)
    if (running) return running
    const search = Promise.all(
      [...sessions.values()].map(async (s) => {
        const d = await call<ThreadDetail | null>(s, 'threads.get', [threadId]).catch(() => null)
        if (!d?.thread || !visible(d.thread.projectId, threadId, s.device)) return false
        learn(s, 'threads.get', [threadId], d)
        return true
      })
    ).then((hits) => hits.includes(true))
    searches.set(threadId, search)
    void search.finally(() => searches.delete(threadId))
    return search
  }

  // ---------- What we learn from answers and events ----------

  function learnMessage(s: Session, m: Message): void {
    const own = { deviceId: s.device.id, projectId: m.projectId, threadId: m.threadId }
    remember(ids, m.id, own)
    if (typeof m.meta?.artifactId === 'string') remember(ids, m.meta.artifactId, own)
    if (typeof m.meta?.threadId === 'string') remember(ids, m.meta.threadId, { ...own, threadId: m.meta.threadId })
    if (typeof m.meta?.decisionId === 'string') remember(ids, m.meta.decisionId, own)
    learnFiles(s, m.meta?.files)
    if (m.role === 'user') for (const at of splitAttachments(m.content).attachments) if (at.kind !== 'doc') remember(paths, at.path, s.device.id)
  }
  function learnFiles(s: Session, list: unknown): void {
    if (Array.isArray(list)) for (const f of list) if (isObj(f) && typeof f.path === 'string') remember(paths, f.path, s.device.id)
  }

  function learn(s: Session, channel: string, args: unknown[], r: unknown): void {
    const deviceId = s.device.id
    const threads = (list: Thread[]): void => list.forEach((x) => remember(ids, x.id, { deviceId, projectId: x.projectId, threadId: x.id }))
    const items = (list: { id: string; projectId: string | null; threadId?: string | null }[]): void =>
      list.forEach((x) => x.projectId && remember(ids, x.id, { deviceId, projectId: x.projectId, threadId: x.threadId ?? null }))
    if (Array.isArray(r)) {
      if (channel === 'threads.list') threads(r as Thread[])
      else if (channel === 'chat.list') (r as Message[]).forEach((m) => learnMessage(s, m))
      else if (channel === 'decisions.list' || channel === 'artifacts.list' || channel === 'memory.list') items(r as { id: string; projectId: string | null }[])
      else if (channel === 'files.ofThread' || channel === 'files.ofProject') learnFiles(s, r)
      else if (channel === 'files.inText') r.forEach((g) => learnFiles(s, (g as { files?: unknown }).files))
      return
    }
    if (!isObj(r)) return
    if (channel === 'threads.start') threads([r as unknown as Thread])
    else if (channel === 'threads.get') {
      if (isObj(r.thread)) threads([r.thread as unknown as Thread])
      if (Array.isArray(r.messages)) (r.messages as Message[]).forEach((m) => learnMessage(s, m))
      if (Array.isArray(r.decisions)) items(r.decisions as { id: string; projectId: string }[])
    } else if (channel === 'memory.create' || channel === 'memory.save') items([r as { id: string; projectId: string | null }])
    else if (channel === 'attachments.dataStart' && typeof r.id === 'string') remember(ids, r.id, { deviceId, projectId: String(args[1]), threadId: null })
    else if (channel === 'attachments.dataFinish') learnFiles(s, [r])
  }

  // ---------- Connection ----------

  const tooOld = (device: string): string => t('{product} on {device} is too old for this. Please update it there.', { product: PRODUCT_NAME, device })
  const unreachable = (name: string): Error => new Error(t("{device} isn’t reachable right now", { device: name }))

  async function http(s: Session, path: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    try {
      return await fetch(s.url + path, { ...init, headers: { 'x-leitstand': '1', ...(init.headers ?? {}) }, signal: AbortSignal.any([s.abort.signal, AbortSignal.timeout(timeoutMs)]) })
    } catch {
      throw unreachable(s.device.name)
    }
  }

  async function json<T>(s: Session, path: string, body: unknown, timeoutMs: number): Promise<T> {
    const res = await http(s, path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, timeoutMs)
    const out = (await res.json().catch(() => ({}))) as Record<string, unknown>
    if (!res.ok) throw new PeerCallError(res.status, String(out.error ?? `HTTP ${res.status}`))
    return out as T
  }

  async function call<T>(s: Session, channel: PeerChannel, args: unknown[] = [], timeoutMs = LONG_CALLS.has(channel) ? LONG_CALL_MS : CALL_MS): Promise<T> {
    try {
      return (await json<{ result: T }>(s, '/leitstand/remote/call', { channel, args }, timeoutMs)).result
    } catch (err) {
      // Version over there doesn't know this call from another computer yet
      if (err instanceof PeerCallError && err.status === 403) throw new PeerCallError(403, tooOld(s.device.name))
      throw err
    }
  }

  async function loadProjects(s: Session): Promise<void> {
    const turn = ++s.asked
    const [list, icons] = await Promise.all([call<Project[]>(s, 'projects.list'), call<Record<string, string>>(s, 'projects.icons').catch(() => null)])
    // Overtaken by a newer request: the older answer may not know a project that was just created
    if (turn < s.loaded) return
    s.loaded = turn
    // Archived, or itself only a locked copy of a project that runs elsewhere
    s.projects = list.filter((p) => !p.archived && !p.lockedByDevice)
    s.icons = icons ?? s.icons
    for (const p of s.projects) remember(known, p.id, s.device)
    if (s.closed) return
    await refreshPins(s, !!icons)
  }
  /** Pinned here: keep up with name, image and device, and with projects that are no longer in the list over there */
  async function refreshPins(s: Session, iconsLoaded: boolean): Promise<void> {
    const there = projectsBy()
    const missing: string[] = []
    // Everything known is saved before asking about the rest: a pin removed meanwhile must not come back
    for (const { project, device } of deps.pins.all()) {
      const hit = there.get(project.id)
      if (hit?.s === s) deps.pins.save({ project: hit.p, device: s.device }, iconsLoaded ? (s.icons[project.id] ?? null) : deps.pins.icon(project.id))
      else if (!hit && device.id === s.device.id) missing.push(project.id)
    }
    // Not in the list: deleted, archived or moved on. Without a clear answer the pin stays as it is
    await Promise.all(
      missing.map(async (id) => {
        const state = await fetchLock(s.url, id, { timeoutMs: 10_000 }).catch(() => null)
        const pin = deps.pins.get(id)
        if (!state || s.closed || !pin || pin.device.id !== s.device.id || projectsBy().has(id)) return
        if (!state.exists) {
          deps.pins.remove(id)
          known.delete(id)
        } else if (state.lockedByDevice) deps.pins.save({ project: { ...pin.project, archived: false }, device: { id: s.device.id, name: state.lockedByDevice } }, deps.pins.icon(id))
        else deps.pins.save({ ...pin, project: { ...pin.project, archived: true } }, deps.pins.icon(id))
      })
    )
  }

  /** Pins without a reachable computer. One that has an own row here by now (brought here, shared) hands its pin over to that. */
  function offlinePins(online: ReadonlyMap<string, unknown>): PeerPin[] {
    return deps.pins.all().filter(({ project, device }) => {
      if (isListedHere(deps.localProject(project.id))) {
        deps.pins.remove(project.id)
        deps.pinOwn(project.id)
        return false
      }
      return !online.has(project.id) && !project.archived && projectThere(project.id, device)
    })
  }

  async function loadChats(s: Session): Promise<void> {
    s.chats = (await call<Thread[]>(s, 'threads.list', [INBOX_PROJECT_ID])).filter((x) => !x.lockedByDevice)
    learn(s, 'threads.list', [], s.chats)
  }

  /** Never fails: projects and chats must show even if this doesn't work */
  async function loadSchedules(s: Session): Promise<boolean> {
    try {
      const host = await call<ScheduleHost>(s, 'hub.schedules.host')
      if (s.closed) return false
      s.schedules = host
      deps.schedules.save(s.device, host)
      return true
    } catch (err) {
      if (err instanceof PeerCallError && err.status === 403) s.schedules = false
      else later(s, 'schedules', Math.max(retryMs, 100))
      return false
    }
  }

  async function loadStatus(s: Session): Promise<void> {
    try {
      s.newProjects = !!(await call<RemoteStatus>(s, 'remote.status')).newProjects
    } catch {
      later(s, 'status', Math.max(retryMs, 100))
    }
  }

  /** has: what the version there offers, false = too old, null = not known yet */
  const stateOf = (s: Session, has: unknown): ScheduleDeviceState => (s.off ? 'off' : has === false ? 'outdated' : s.failed > 1 || !has ? 'offline' : 'ready')
  const scheduleState = (s: Session): ScheduleDeviceState => stateOf(s, s.schedules)

  /** A computer that can be worked with right now, otherwise the reason */
  function ready(deviceId: string, state: (s: Session) => ScheduleDeviceState): Session {
    const s = sessions.get(deviceId)
    const now = s && state(s)
    if (!s || now === 'offline') throw unreachable(nameOf(deviceId))
    if (now === 'outdated') throw new Error(tooOld(s.device.name))
    return s
  }
  const forProjects = (deviceId: string): Session => ready(deviceId, (s) => stateOf(s, s.newProjects))

  const LOAD = { projects: loadProjects, chats: loadChats, schedules: loadSchedules, status: loadStatus }
  /** Reload shortly after an event, many events at once only one time */
  function later(s: Session, what: keyof typeof LOAD, ms: number): void {
    if (s.timers.has(what) || s.closed) return
    const timer = setTimeout(() => {
      s.timers.delete(what)
      if (s.closed) return
      void LOAD[what](s).then(
        () => !s.closed && deps.emit({ type: 'peers.updated' }),
        () => undefined
      )
    }, ms)
    timer.unref?.()
    s.timers.set(what, timer)
  }

  function onEvent(s: Session, e: UiEvent): void {
    if (e.type === 'harness.updated') return deps.emit(e)
    if (e.type === 'schedules.updated') return later(s, 'schedules', 100)
    // Tasks name their project and rest while it runs elsewhere
    if (e.type === 'projects.changed' || e.type === 'project.updated') later(s, 'schedules', 1000)
    if (e.type === 'projects.changed') return later(s, 'projects', 200)
    if (!PASS_ON.has(e.type) || !('projectId' in e) || typeof e.projectId !== 'string') return
    const threadId = 'threadId' in e && typeof e.threadId === 'string' ? e.threadId : null
    if (e.type === 'project.updated') later(s, 'projects', 200)
    // Order by last activity; not on every message
    else if (e.type === 'message.created') later(s, e.projectId === INBOX_PROJECT_ID ? 'chats' : 'projects', 2000)
    else if (e.type === 'thread.updated' && e.projectId === INBOX_PROJECT_ID) later(s, 'chats', 200)
    if (!visible(e.projectId, threadId, s.device)) return
    if (e.type === 'message.created') learnMessage(s, e.message)
    else if (threadId) remember(ids, threadId, { deviceId: s.device.id, projectId: e.projectId, threadId })
    if (e.type === 'decision.updated') remember(ids, e.decisionId, { deviceId: s.device.id, projectId: e.projectId, threadId })
    deps.emit(inboxIn(e, peerInboxId(s.device.id)))
  }

  /** After a gap nothing is certain: open views reload */
  function resync(s: Session): void {
    deps.emit({ type: 'peers.updated' })
    deps.emit({ type: 'harness.updated' })
    for (const p of s.projects) {
      if (!projectThere(p.id, s.device)) continue
      deps.emit({ type: 'project.updated', projectId: p.id })
      deps.emit({ type: 'chat.changed', projectId: p.id })
    }
    for (const [id, o] of ids)
      if (o.deviceId === s.device.id && o.threadId === id && visible(o.projectId, id, s.device))
        deps.emit({ type: 'thread.updated', projectId: o.projectId === INBOX_PROJECT_ID ? peerInboxId(s.device.id) : o.projectId, threadId: id })
  }

  const pause = (s: Session, ms: number): Promise<void> =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, ms)
      timer.unref?.()
      s.wake = () => {
        clearTimeout(timer)
        resolve()
      }
    })

  function forget(s: Session): void {
    if (!s.projects.length && !s.chats.length) return
    s.projects = []
    s.chats = []
    deps.emit({ type: 'peers.updated' })
  }

  /** Tell the windows when the scheduled tasks over there can be changed again or no longer */
  function reachable(s: Session, failed: number, off: boolean): void {
    const both = (): string => `${scheduleState(s)} ${stateOf(s, s.newProjects)}`
    const before = both()
    s.failed = failed
    s.off = off
    if (both() !== before) deps.emit({ type: 'peers.updated' })
  }

  async function run(s: Session): Promise<void> {
    let seq: number | null = null
    let boot = ''
    while (!s.closed) {
      try {
        // Without a position the answer is a reset with the current one: old events don't matter
        // After a failure without waiting: the computer counts as reachable again right away, not only with the next event
        const q = seq === null ? `after=${Number.MAX_SAFE_INTEGER}` : `after=${seq}&boot=${boot}&wait=${s.failed ? 0 : 20}`
        const r: EventsResponse = await json(s, `/leitstand/remote/events?${q}`, undefined, 40_000)
        if (s.closed) return
        if (r.reset || seq === null) {
          await Promise.all([loadProjects(s), loadChats(s), loadSchedules(s), loadStatus(s)])
          if (s.closed) return
          resync(s)
        } else for (const e of r.events) onEvent(s, e)
        seq = r.seq
        boot = r.bootId
        s.lastOk = Date.now()
        reachable(s, 0, false)
      } catch (err) {
        if (s.closed) return
        // Turned off over there: gone at once, ask again now and then
        const off = err instanceof PeerCallError && err.status === 404
        reachable(s, s.failed + 1, off)
        if (off || Date.now() - s.lastOk > graceMs) {
          forget(s)
          // The lists are gone: load them again on the next answer, even if nothing happened over there
          seq = null
        }
        await pause(s, off ? offMs : retryMs)
      }
    }
  }

  function end(s: Session): void {
    s.closed = true
    s.abort.abort()
    s.wake()
    for (const timer of s.timers.values()) clearTimeout(timer)
    sessions.delete(s.device.id)
  }

  // ---------- Special calls ----------

  /** The other computer takes attachments in small pieces (JSON) */
  async function append(s: Session, id: string, chunk: Uint8Array): Promise<boolean> {
    const buf = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    for (let at = 0; at < buf.length; at += ATTACHMENT_CHUNK_BYTES)
      if (!(await call<boolean>(s, 'attachments.dataAppend', [id, buf.subarray(at, at + ATTACHMENT_CHUNK_BYTES).toString('base64')]))) return false
    return true
  }

  async function upload(s: Session, source: unknown, projectId: string): Promise<AttachmentImport> {
    if (typeof source !== 'string' || !isAbsolute(source)) return { source: '', name: '', error: t('Invalid') }
    const name = basename(source)
    const st = await stat(source).catch(() => null)
    if (!st) return { source, name, error: t('File not found') }
    if (!st.isFile()) return { source, name, error: t('Folders cannot be attached') }
    let id: string | null = null
    try {
      const start = await call<{ id: string } | { error: string }>(s, 'attachments.dataStart', [name, projectId])
      if ('error' in start) return { source, name, error: start.error }
      id = start.id
      for await (const chunk of createReadStream(source, { highWaterMark: ATTACHMENT_CHUNK_BYTES })) if (!(await append(s, id, chunk as Buffer))) throw new Error(t('not saved'))
      const done = await call<AttachmentImport>(s, 'attachments.dataFinish', [id])
      learnFiles(s, [done])
      return { ...done, source }
    } catch (err) {
      if (id) await call(s, 'attachments.dataAbort', [id]).catch(() => undefined)
      return { source, name, error: (err as Error).message }
    }
  }

  /** Address over there that needs no header; asked for again before it expires */
  async function address(s: Session, kind: 'artifact' | 'media', key: string): Promise<string> {
    const k = `${s.device.id}|${kind}|${key}`
    const hit = tokens.get(k)
    if (hit && hit.until > Date.now()) return hit.path
    const { result } = await json<{ result: { path: string } }>(s, `/leitstand/remote/${kind}-token`, kind === 'artifact' ? { artifactId: key } : { path: key }, CALL_MS)
    remember(tokens, k, { path: result.path, until: Date.now() + TOKEN_MS })
    return result.path
  }

  const artifactFile = (s: Session, id: string, rel: string): Promise<Response> =>
    address(s, 'artifact', id).then((base) => http(s, (base.startsWith(ARTIFACT_PREVIEW_PREFIX) ? base : ARTIFACT_PREVIEW_PREFIX) + rel, {}, CALL_MS))

  const nameOf = (deviceId: string): string => sessions.get(deviceId)?.device.name ?? deps.schedules.get(deviceId)?.device.name ?? [...known.values(), ...deps.pins.all().map((x) => x.device)].find((d) => d.id === deviceId)?.name ?? t('The other computer')

  function route(channel: string, args: unknown[]): Promise<unknown> | null {
    const forward = FORWARD.has(channel)
    const quiet = QUIET.has(channel)
    if (!forward && !quiet && !REFUSE.test(channel)) return null
    const id = ownerOfCall(channel, args)
    if (channel === 'chat.list' || channel === 'threads.get') focus = id
    if (!id) {
      const [threadId] = args
      if (!forward || !sessions.size || typeof threadId !== 'string' || !BY_THREAD.test(channel) || deps.localThread(threadId)) return null
      return find(threadId).then((hit) => (hit && route(channel, args)) || NOT_THERE)
    }
    if (quiet) return Promise.resolve(null)
    const s = sessions.get(id)
    if (!s) return Promise.reject(unreachable(nameOf(id)))
    const onlyThere = (): Promise<never> => Promise.reject(new Error(t('This only works on {device} itself.', { device: s.device.name })))
    const out = args.map(inboxOut)
    if (channel === 'artifacts.url') return Promise.resolve(`leitstand-artifact://${String(args[0])}/`)
    if (PEER_VIEWS.has(channel)) return peerView(channel, args, (rel) => artifactFile(s, String(args[0]), rel))
    if (channel === 'attachments.import') return Promise.all((Array.isArray(args[0]) ? args[0].slice(0, 20) : []).map((p) => upload(s, p, String(out[1]))))
    if (channel === 'attachments.dataAppend') return args[1] instanceof Uint8Array ? append(s, String(args[0]), args[1]) : Promise.resolve(false)
    if (!forward) return onlyThere()
    // The other computer would silently leave out a change of harness or account
    if (channel === 'threads.send' && isObj(args[2]) && (args[2].harness || args[2].accountId)) return onlyThere()
    return call<unknown>(s, channel as PeerChannel, out).then((r) => {
      learn(s, channel, out, r)
      // The PDF viewer here can only show files of this computer
      if (channel === 'attachments.preview' && isObj(r) && r.type === 'pdf') return null
      // Notes for all projects belong to each computer itself
      if (channel === 'memory.list' && Array.isArray(r)) return r.filter((d) => isObj(d) && d.projectId)
      return inboxIn(r, peerInboxId(s.device.id))
    })
  }

  return {
    sync(devices) {
      for (const d of devices) {
        const url = d.tailscaleIp ? deps.url(d) : null
        const s = sessions.get(d.id)
        if (d.isSelf || !d.online || !d.leitstandRunning || !url) {
          // One missed check is not an absence
          if (s && Date.now() - s.lastOk > graceMs) {
            end(s)
            deps.emit({ type: 'peers.updated' })
          }
          continue
        }
        if (s && s.url === url && s.device.name === d.name) continue
        if (s) end(s)
        const fresh: Session = { device: { id: d.id, name: d.name }, url, projects: s?.projects ?? [], chats: s?.chats ?? [], icons: s?.icons ?? {}, schedules: s?.schedules ?? null, newProjects: s?.newProjects ?? null, asked: 0, loaded: 0, failed: 0, off: false, lastOk: Date.now(), closed: false, abort: new AbortController(), wake: () => undefined, timers: new Map() }
        sessions.set(d.id, fresh)
        void run(fresh)
      }
    },
    projects() {
      const online = projectsBy()
      const offline = offlinePins(online)
      const pinnedHere = (id: string): boolean => {
        const own = deps.localProject(id)
        return isListedHere(own) ? !!own.pinned : !!deps.pins.get(id)
      }
      return [
        ...[...online.values()].map(({ s, p }) => ({ ...p, pinned: pinnedHere(p.id), device: s.device })),
        ...offline.map(({ project, device }) => ({ ...project, pinned: true, device: { ...device, offline: true } }))
      ]
    },
    pin(projectId, pinned) {
      if (pinned) {
        const hit = projectsBy().get(projectId)
        if (!hit) throw new Error(t('Project not found'))
        deps.pins.save({ project: hit.p, device: hit.s.device }, hit.s.icons[projectId] ?? null)
      } else deps.pins.remove(projectId)
      deps.emit({ type: 'peers.updated' })
    },
    chats: () => [...sessions.values()].flatMap((s) => s.chats.filter((x) => threadThere(x.id, s.device)).map((x) => ({ ...x, projectId: peerInboxId(s.device.id), device: s.device }))),
    icons() {
      const online = projectsBy()
      const kept = deps.pins.all().flatMap(({ project: { id } }) => {
        const icon = deps.pins.icon(id)
        return icon ? [[id, icon]] : []
      })
      return Object.fromEntries([...kept, ...[...online.values()].flatMap(({ s, p }) => (s.icons[p.id] ? [[p.id, s.icons[p.id]]] : []))])
    },
    schedules() {
      const out = [...sessions.values()].map((s) => ({ ...(s.schedules || deps.schedules.get(s.device.id)?.host || { timeZone: '', projects: [], tasks: [] }), id: s.device.id, name: s.device.name, state: scheduleState(s) }))
      // Never seen before and not reachable yet: nothing to show or choose
      const shown = out.filter((d) => d.state !== 'offline' || deps.schedules.get(d.id))
      for (const { device, host } of deps.schedules.all()) if (!sessions.has(device.id)) shown.push({ ...host, ...device, state: 'offline' })
      return shown.sort((a, b) => a.name.localeCompare(b.name))
    },
    async schedule(deviceId, channel, args) {
      const s = ready(deviceId, scheduleState)
      const r = await call(s, channel, args)
      await loadSchedules(s)
      deps.emit({ type: 'peers.updated' })
      return r as never
    },
    async reloadSchedules(deviceId) {
      const s = sessions.get(deviceId)
      return s ? loadSchedules(s) : false
    },
    projectDevices() {
      const known = new Map([...deps.schedules.all().map((x) => x.device), ...(deps.computers?.() ?? [])].map((d) => [d.id, d.name]))
      const out: ProjectDevice[] = [...sessions.values()].map((s) => ({ id: s.device.id, name: s.device.name, state: stateOf(s, s.newProjects) })).filter((d) => d.state !== 'offline' || known.has(d.id))
      for (const [id, name] of known) if (!sessions.has(id)) out.push({ id, name, state: 'offline' })
      return out.sort((a, b) => a.name.localeCompare(b.name))
    },
    ask: async (deviceId, channel, args) => call(forProjects(deviceId), channel, args),
    async createProject(deviceId, input) {
      forProjects(deviceId)
      let begun = false
      for (let answered = Date.now(); ; ) {
        // Looked up again every time: after a short absence the connection may be a new one
        const s = sessions.get(deviceId)
        try {
          if (!s) throw unreachable(nameOf(deviceId))
          const p = await call<Project | null>(s, 'projects.setUp', [input], 30_000)
          answered = Date.now()
          begun = true
          if (!p) continue
          await loadProjects(s).catch(() => undefined)
          if (!s.projects.some((x) => x.id === p.id)) s.projects = [p, ...s.projects]
          remember(known, p.id, s.device)
          deps.emit({ type: 'peers.updated' })
          return p
        } catch (err) {
          // A clear answer from there; everything else is a connection that may come back. Once it may have begun, so is being
          // turned away (Tailscale over there has no answer for a moment): the work goes on there.
          if (err instanceof PeerCallError && !(begun && (err.status === 403 || err.status === 404))) throw err
          begun = true
          if (Date.now() - answered >= lostMs) return null
          await new Promise((r) => setTimeout(r, Math.min(retryMs, 2000)))
        }
      }
    },
    settleProject: async (deviceId, id) => call(forProjects(deviceId), 'projects.settle', [id], 20_000),
    keepSchedulesOf: (deviceIds) => deps.schedules.keep(deviceIds),
    whereIs(projectId) {
      const hit = projectsBy().get(projectId)
      return hit ? { url: hit.s.url, device: hit.s.device } : null
    },
    route,
    artifact(id, rel) {
      const owner = ownerOf(id)
      const s = owner ? sessions.get(owner) : undefined
      if (!s) return owner ? Promise.reject(unreachable(nameOf(owner))) : null
      return artifactFile(s, id, rel)
    },
    media(path, range) {
      const owner = pathOwner(path)
      const s = owner ? sessions.get(owner) : undefined
      if (!s) return owner ? Promise.reject(unreachable(nameOf(owner))) : null
      return address(s, 'media', path).then((at) => http(s, at, range ? { headers: { range } } : {}, LONG_CALL_MS))
    },
    close() {
      for (const s of [...sessions.values()]) end(s)
    }
  }
}

let current: PeerHub | null = null
export const setPeers = (hub: PeerHub | null): void => void (current = hub)
/** Connections to the other computers; null before the start and in tests */
export const peers = (): PeerHub | null => current

/** A question for a new project: answered by the computer it is meant for. Without a device ID, always so for calls from outside, by this one. */
export async function onDevice<T>(deviceId: string | undefined, channel: ProjectChannel, args: unknown[], here: () => T | Promise<T>): Promise<T> {
  if (!deviceId || deviceId === SCHEDULE_HERE) return here()
  if (!current) throw new Error(t('Unknown device', undefined, 'handoff'))
  return current.ask<T>(deviceId, channel, args)
}

