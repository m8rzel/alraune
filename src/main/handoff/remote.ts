// Remote control for the iPhone app (mobile/) and the user's other computers (peers.ts) via the peer server in the tailnet.
// The app only calls channels from REMOTE_CHANNELS; the same handlers as the UI (src/main/ipc/handle.ts),
// but with checked and trimmed arguments. It fetches live notices via long poll from a ring buffer
// of the UiEvents. The peer server decides who may make requests (same Tailscale login, x-leitstand header).
// Contract for the app: mobile/src/api/contract.ts – keep changes there in sync.
import { randomUUID } from 'node:crypto'
import type { ApiChannel } from '@shared/ipc'
import { pluginRunsCommands, type PluginView, type ScheduleInput } from '@shared/api/hub'
import { HARNESS_IDS, THREAD_STATUS_LABELS, type HarnessId, type MemoryDocKind, type Thread, type UiEvent } from '@shared/types'
import { RUNA_RIGHTS, RUNA_ROLES, RUNA_TONES } from '@shared/api/runa'
import type { SimInput, SimOrientation } from '@shared/api/simulator'
import { SIM_STREAM_PREFIX, type PictureSink, type SimulatorRemote } from '../simulator/remote'
import { TAGGED_LOGIN, type PeerIdentity } from './types'
import type { MediaPart } from '../threads/media'
import type { ArtifactShareRemote } from './artifact-share'
import { t } from '@shared/i18n'

/** Channels the app may call. Everything else (terminal, settings, files …) is reserved for the Mac. */
export const REMOTE_CHANNELS = [
  'remote.status',
  'projects.list',
  // Order, symbols and own images of the projects as in this Mac's sidebar (projects/sidebar.ts); read only
  'sidebar.view',
  'sidebar.images',
  // Own images in full size: for computers and for a newer phone app on a Mac without the two above
  'projects.icons',
  // New project: browse folders, create one, use it. projects/folders.ts decides which folders are allowed
  'projects.folders',
  'projects.makeFolder',
  'projects.addFolder',
  'inbox.ensure',
  'chat.list',
  'chat.send',
  'chat.stop',
  'threads.list',
  'threads.get',
  'threads.start',
  'threads.send',
  'threads.stop',
  'threads.markRead',
  // Interrupted threads that do not continue by themselves
  'threads.resume',
  'threads.interruptedNotice',
  'threads.resumeInterrupted',
  'threads.dismissInterrupted',
  // Delete a thread: the preview says what would be lost, the handler refuses if it is more than was confirmed
  'threads.deletePreview',
  'threads.delete',
  // Long press on a message in the app: react, delete or edit your own (the main process checks role and locks)
  'messages.react',
  'messages.delete',
  'messages.edit',
  'decisions.list',
  'decisions.answer',
  'harness.list',
  'artifacts.list',
  'devices.list',
  'devices.refresh',
  'handoff.start',
  'threads.setModel',
  // Harness, model and account of a thread and of the coordinator; accounts are only chosen, never added or signed in
  'accounts.thread',
  'accounts.setThread',
  'accounts.setProject',
  'accounts.project',
  'coordinator.effective',
  'coordinator.set',
  'threads.moveTargets',
  'threads.move',
  'hub.artifacts.versions',
  'hub.artifacts.comments',
  'hub.artifacts.comment',
  'hub.artifacts.thumbnail',
  // Share an artifact (artifact-share.ts); the file itself comes via /leitstand/remote/artifact-download
  'remote.artifact.options',
  'remote.artifact.link',
  // Attached images and videos in the chat; the handler checks what the chat may access
  'files.thumbnail',
  'hub.connectors.list',
  'hub.connectors.setEnabled',
  'hub.skills.list',
  'hub.skills.setEnabled',
  'hub.plugins.list',
  'hub.plugins.setEnabled',
  'routing.rules',
  'quota.list',
  'permissions.global.get',
  // Runa (src/main/runa/): she only reads, and nothing she passes on counts as the user's approval
  'runa.overview',
  'runa.brief',
  'runa.ask',
  'runa.tell',
  'runa.handOver',
  'runa.acceptGoal',
  'runa.mandate.save',
  'runa.mandate.setActive',
  'runa.mandate.end',
  'runa.stop',
  'runa.settings.save',
  'attachments.dataStart',
  'attachments.dataAppend',
  'attachments.dataFinish',
  'attachments.dataAbort',
  'remote.sim.state',
  'remote.sim.frame',
  'remote.sim.open',
  'remote.sim.close',
  'remote.sim.ticket',
  'remote.sim.alive',
  'remote.sim.input',
  'remote.sim.text',
  'remote.sim.rotate',
  'remote.sim.repair',
  'remote.sim.photo'
] as const satisfies readonly (ApiChannel | 'remote.status' | 'remote.artifact.options' | 'remote.artifact.link' | `remote.sim.${keyof SimulatorRemote & string}`)[]

/**
 * Additionally for the user's other computers (peers.ts), which show a project like their own. The phone app doesn't use them;
 * who may call is the same question for both (same Tailscale login).
 */
export const COMPUTER_CHANNELS = [
  'threads.setStatus',
  'threads.setReminder',
  'threads.diff',
  'threads.diffFile',
  'threads.mergePreview',
  'threads.merge',
  'threads.discard',
  'threads.costs',
  'threads.sessions',
  'memory.list',
  'memory.versions',
  'memory.save',
  'memory.create',
  'hub.artifacts.card',
  'files.ofThread',
  'files.inText',
  'files.ofProject',
  'files.info',
  'files.textHead',
  'attachments.info',
  'attachments.preview',
  // New project on this computer (projects/set-up.ts), together with the folder channels above; GitHub only lists, with the sign-in here
  'projects.setUp',
  'projects.settle',
  'github.status',
  'github.repos',
  'github.owners',
  // Scheduled tasks of this computer (hub/schedule-devices.ts)
  'hub.schedules.host',
  'hub.schedules.save',
  'hub.schedules.setEnabled',
  'hub.schedules.runNow',
  'hub.schedules.delete'
] as const satisfies readonly ApiChannel[]
export type RemoteChannel = (typeof REMOTE_CHANNELS)[number]
export type PeerChannel = RemoteChannel | (typeof COMPUTER_CHANNELS)[number]

/** Look at folders and create projects: not for devices that Tailscale assigns to a tag instead of a person, they would all count as "the same login". */
const PERSON_ONLY: ReadonlySet<string> = new Set<PeerChannel>(['projects.folders', 'projects.makeFolder', 'projects.addFolder', 'projects.setUp', 'projects.settle', 'github.status', 'github.repos', 'github.owners'])

/** Relevant changes (not "read" or refreshing the device list): land in the Mac's event log (remote.call). */
const WRITE_CHANNELS = new Set<PeerChannel>([
  'projects.makeFolder',
  'projects.addFolder',
  'projects.setUp',
  'projects.settle',
  'chat.send',
  'chat.stop',
  'threads.start',
  'threads.send',
  'threads.stop',
  'threads.delete',
  'runa.ask',
  'runa.tell',
  'runa.handOver',
  'runa.acceptGoal',
  'runa.mandate.save',
  'runa.mandate.setActive',
  'runa.mandate.end',
  'runa.stop',
  'runa.settings.save',
  'decisions.answer',
  'messages.react',
  'messages.delete',
  'messages.edit',
  'handoff.start',
  'threads.setModel',
  'accounts.setThread',
  'accounts.setProject',
  'threads.move',
  'hub.artifacts.comment',
  'remote.artifact.link',
  'hub.connectors.setEnabled',
  'hub.skills.setEnabled',
  'hub.plugins.setEnabled',
  'attachments.dataFinish',
  'remote.sim.open',
  'remote.sim.close',
  // Start of watching; individual inputs are not logged
  'remote.sim.ticket',
  'remote.sim.repair',
  'remote.sim.photo',
  'coordinator.set',
  'threads.resume',
  'threads.resumeInterrupted',
  'threads.dismissInterrupted',
  'threads.setStatus',
  'threads.setReminder',
  'threads.merge',
  'threads.discard',
  'memory.save',
  'memory.create',
  'hub.schedules.save',
  'hub.schedules.setEnabled',
  'hub.schedules.runNow',
  'hub.schedules.delete'
])

/** UiEvents that go to the app (not window, menu and sync internals). */
const FORWARDED_EVENTS = new Set<UiEvent['type']>([
  'projects.changed',
  'project.updated',
  'chat.changed',
  'message.created',
  'message.delta',
  'thread.updated',
  'checklist.updated',
  'decision.updated',
  'harness.updated',
  'devices.updated',
  'coordinator.busy',
  'handoff.progress',
  'runa.updated',
  'sidebar.updated',
  // Pinned artifacts are part of the sidebar
  'library.updated',
  // Only the notice, never an image
  'sim.updated',
  // For the other computers; the phone app ignores it
  'schedules.updated'
])

export interface RemoteStatus {
  deviceName: string
  appVersion: string
  platform: string
  cpuPercent: number | null
  memUsedGb: number
  memTotalGb: number
  runningThreads: number
  activeThreads: Thread[]
  /** The harness of a running thread can be switched from the phone; older versions silently leave the switch out. */
  harnessSwitch: true
  /** Project account selection from the phone. */
  projectAccounts?: true
  /** Another computer may create a project here (projects.setUp). */
  newProjects?: true
}

export interface EventsResponse {
  /** Changes on every start of the remote control: a different value in the request = reload everything. */
  bootId: string
  seq: number
  events: UiEvent[]
  reset: boolean
}

export interface RemoteDeps {
  /** Get a registered IPC handler (localHandler from ipc/handle.ts); null = not registered. */
  handler: (channel: string) => ((...args: unknown[]) => unknown) | null
  /** Subscribe to UiEvents (addUiSink from bus.ts); returns the unsubscribe function. */
  subscribe: (sink: (e: UiEvent) => void) => () => void
  status: () => RemoteStatus
  /** Switch in the settings; false = everything under /leitstand/remote/ is rejected. Without it: on. */
  enabled?: () => boolean
  /** Does the call come from this computer itself (or from nobody knows where)? */
  isSelf?: (who: PeerIdentity) => boolean
  /** Schreibende Aufrufe protokollieren (wer, was). */
  audit?: (channel: string, who: PeerIdentity) => void
  /** Size of the ring buffer; default 1000. */
  bufferSize?: number
  /**
   * Read a file of an artifact (rel: path within the artifact, empty = main file). null = doesn't exist or
   * escapes the artifact folder. Without it: no preview.
   */
  artifactFile?: (artifactId: string, rel: string, runtimeVersion?: number | null) => Promise<ArtifactFile | null>
  /**
   * Live parts in the preview (runtime/broker.ts): open = current version and what the page may use (read-only),
   * null = no live page; call = run a request read-only on the Mac. Without it: preview without live parts.
   */
  artifactRuntime?: {
    open: (artifactId: string) => { version: number; capabilities: string[]; userId: string | null } | null
    call: (artifactId: string, version: number, req: unknown) => Promise<unknown>
  }
  /** Videos in the chat (threads/media.ts): file = the real path if the chat may play it, open = the requested part. Without it: no playback. */
  media?: {
    file: (path: string) => string | null
    open: (file: string, range: string | null) => Promise<MediaPart | null>
  }
  /** Share artifacts as a file or read link (artifact-share.ts). Without it: the app cannot share them. */
  artifactShare?: ArtifactShareRemote
  /** This Mac's iPhone simulator (simulator/remote.ts). Without it: the app hides it. */
  simulator?: SimulatorRemote
}

export interface ArtifactFile {
  body: Buffer
  contentType: string
  csp: string
}

export interface RemoteRawResult {
  status: number
  headers: Record<string, string>
  body: Buffer | string
}

export interface RemoteResult {
  status: number
  body: unknown
}

export interface RemoteBridge {
  /** Answer a request under /leitstand/remote/…. readJson reads the body only when it is needed. */
  handle(method: string, path: string, query: URLSearchParams, readJson: () => Promise<unknown>, who: PeerIdentity): Promise<RemoteResult>
  /**
   * Artifact preview for the app's WebView: GET /leitstand/artifact/<token>/<path>. The WebView can't set an
   * x-leitstand header; instead a short-lived token applies that the app fetched beforehand with the header.
   */
  artifact(path: string, who: PeerIdentity): Promise<RemoteRawResult>
  /** A video of the chat for the app's player: GET /leitstand/media/<token>/<name>, token as with the preview */
  media(path: string, range: string | null, who: PeerIdentity): Promise<MediaPart>
  /** Live image of the simulator: GET /leitstand/sim/<token>/, one-time token as with the preview. Writes until it ends. */
  simStream(path: string, who: PeerIdentity, out: PictureSink): Promise<void>
  close(): void
}

class RemoteError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

const MAX_WAIT_MS = 25_000
/** Validity of a preview token; the app fetches a new one for every open. */
const ARTIFACT_TOKEN_MS = 10 * 60_000
export const ARTIFACT_PREVIEW_PREFIX = '/leitstand/artifact/'
export const MEDIA_PREFIX = '/leitstand/media/'
const MAX_TOKENS = 100
/**
 * In the app all artifacts share one origin with /leitstand/remote/*: in addition to the artifact's CSP
 * no forms, no base redirection, no referrer. Framing only by the same origin: designs show their boards
 * (boards/*.html) as iframes in the overview; foreign pages still may not embed the preview.
 */
const PREVIEW_CSP_EXTRA = "; form-action 'none'; frame-ancestors 'self'; base-uri 'none'"
const MAX_TEXT = 200_000
/** Messages of the project chat per call: the app draws all of them at once and loads them again on every change. */
const REMOTE_CHAT_LIMIT = 500

const str = (v: unknown, name: string, max = 200): string => {
  if (typeof v !== 'string' || !v || v.length > max) throw new RemoteError(400, t('Invalid value for {name}', { name }))
  return v
}
const text = (v: unknown): string => {
  if (typeof v !== 'string' || !v.trim()) throw new RemoteError(400, t('Text missing'))
  if (v.length > MAX_TEXT) throw new RemoteError(413, t('Text is too long'))
  return v
}
/** Model and effort end up as CLI arguments to the harness: only plain names, nothing that looks like a flag. */
const OPTION_RE = /^[A-Za-z0-9][\w.:\[\]-]{0,79}$/
/** OpenCode names its models "provider/model" */
const MODEL_RE = /^[A-Za-z0-9][\w.:\[\]\/-]{0,119}$/
const option = (v: unknown, name: string, re = OPTION_RE): string | undefined => {
  if (v === undefined || v === null || v === '') return undefined
  if (typeof v !== 'string' || !re.test(v)) throw new RemoteError(400, t('Invalid value for {name}', { name }))
  return v
}
const HARNESSES = new Set<string>(HARNESS_IDS)
const bool = (v: unknown): boolean => {
  if (typeof v !== 'boolean') throw new RemoteError(400, t('Switch must be on or off'))
  return v
}
const harnessId = (v: unknown): string => {
  if (typeof v !== 'string' || !HARNESSES.has(v)) throw new RemoteError(400, t('Unknown harness'))
  return v
}
const record = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const int = (v: unknown, name: string): number => {
  if (!Number.isInteger(v)) throw new RemoteError(400, t('Invalid value for {name}', { name }))
  return v as number
}
const oneOf = <T extends string>(list: readonly T[], v: unknown, name: string): T => {
  if (!list.includes(v as T)) throw new RemoteError(400, t('Invalid value for {name}', { name }))
  return v as T
}
const pathList = (v: unknown): string[] => {
  if (!Array.isArray(v) || v.length > 200) throw new RemoteError(400, t('Invalid value for {name}', { name: 'paths' }))
  return v.map((p) => str(p, 'path', 4096))
}
const idList = (v: unknown, name: string): string[] => {
  // Empty would mean "all" for the interrupted threads: whoever wants all leaves the list out
  if (!Array.isArray(v) || !v.length || v.length > 200) throw new RemoteError(400, t('Invalid value for {name}', { name }))
  return v.map((id) => str(id, name))
}
/** ID for a new project; the built-in ones are shorter */
const projectId = (v: unknown): string => {
  if (typeof v !== 'string' || !/^prj_[A-Za-z0-9]{12,64}$/.test(v)) throw new RemoteError(400, t('Invalid project ID'))
  return v
}
const THREAD_STATUSES = new Set<unknown>(Object.keys(THREAD_STATUS_LABELS))
const MEMORY_KINDS = new Set<unknown>(['memory', 'goal', 'instructions', 'routing'] satisfies MemoryDocKind[])
const ORIENTATIONS = new Set<unknown>(['portrait', 'landscape-left', 'landscape-right', 'portrait-upside-down'] satisfies SimOrientation[])
const EDGES = new Set<unknown>(['left', 'top', 'right', 'bottom'])
const SIM_KEYS = new Set<unknown>(['Enter', 'Backspace'])
const SIM_BUTTONS = new Set<unknown>(['home', 'back', 'app-switcher'])
const MAX_INPUTS = 60
/** Inputs for the simulator: only known kinds, only their fields, only finite numbers. */
function simInputs(v: unknown): SimInput[] {
  const bad = (): never => {
    throw new RemoteError(400, t('Invalid value for {name}', { name: 'input' }))
  }
  if (!Array.isArray(v) || !v.length || v.length > MAX_INPUTS) return bad()
  return v.map((raw: unknown): SimInput => {
    const o = (raw && typeof raw === 'object' ? raw : bad()) as Record<string, unknown>
    const num = (k: string): number => (typeof o[k] === 'number' && Number.isFinite(o[k]) ? (o[k] as number) : bad())
    switch (o.type) {
      case 'down':
      case 'move':
      case 'up':
        return { type: o.type, x: num('x'), y: num('y'), ...(EDGES.has(o.edge) ? { edge: o.edge as 'left' } : {}) }
      case 'down2':
      case 'move2':
      case 'up2':
        return { type: o.type, x1: num('x1'), y1: num('y1'), x2: num('x2'), y2: num('y2') }
      case 'key':
        return SIM_KEYS.has(o.code) ? { type: 'key', code: o.code as string, modifiers: [] } : bad()
      case 'button':
        return SIM_BUTTONS.has(o.name) ? { type: 'button', name: o.name as string } : bad()
      default:
        return bad()
    }
  })
}
/** Only the known fields; ranges and combinations are checked by saveSchedule. */
function scheduleInput(v: unknown): ScheduleInput {
  const o = record(v)
  const optional = (k: string): string | undefined => (o[k] === undefined || o[k] === null ? undefined : str(o[k], k))
  if (!Array.isArray(o.weekdays) || o.weekdays.length > 7) throw new RemoteError(400, t('Invalid value for {name}', { name: 'weekdays' }))
  return {
    id: optional('id'),
    newId: optional('newId'),
    projectId: str(o.projectId, 'projectId'),
    title: str(o.title, 'title', 300),
    frequency: oneOf(['daily', 'weekly', 'interval'], o.frequency, 'frequency'),
    time: optional('time') ?? '00:00',
    weekdays: o.weekdays.map((d) => int(d, 'weekdays')),
    intervalMinutes: o.intervalMinutes === undefined || o.intervalMinutes === null ? null : int(o.intervalMinutes, 'intervalMinutes'),
    mode: oneOf(['coordinator', 'thread', 'followup'], o.mode, 'mode'),
    targetThreadId: optional('targetThreadId') ?? null,
    prompt: text(o.prompt),
    harness: o.harness === undefined || o.harness === null ? null : (harnessId(o.harness) as HarnessId),
    model: option(o.model, 'model', MODEL_RE) ?? null,
    enabled: o.enabled === undefined ? true : bool(o.enabled)
  }
}
/** Raw size of an attachment chunk; as Base64 including the JSON wrapper it stays safely below the body limit of 256 KiB. */
export const ATTACHMENT_CHUNK_BYTES = 128 * 1024
const MAX_CHUNK_B64 = Math.ceil(ATTACHMENT_CHUNK_BYTES / 3) * 4

/**
 * Trim results that contain more than the iPhone needs (commands, environment variables, connector URLs, list
 * of shared folders) before sending.
 */
export function trimResult(channel: PeerChannel, result: unknown): unknown {
  if (channel === 'hub.connectors.list' && Array.isArray(result))
    return result.map((c: Record<string, unknown>) => ({
      id: c.id,
      name: c.name,
      ...(c.account ? { account: c.account, service: c.service } : {}),
      enabled: c.enabled,
      status: c.status,
      // Error texts of the check can contain URLs including keys, or command lines
      statusDetail: typeof c.statusDetail === 'string' ? c.statusDetail.replace(/\b[a-z][\w+.-]*:\/\/\S+/gi, '<URL>').replace(/\s+/g, ' ').slice(0, 120) : null,
      toolCount: Array.isArray(c.tools) ? c.tools.length : 0
    }))
  if (channel === 'hub.connectors.setEnabled' && result && typeof result === 'object') return (trimResult('hub.connectors.list', [result]) as unknown[])[0]
  if (channel === 'permissions.global.get' && result && typeof result === 'object') {
    const p = result as Record<string, unknown>
    return { level: p.level, sensitive: p.sensitive, updatedAt: p.updatedAt ?? null }
  }
  return result
}

/** Check arguments per channel and trim them to what the app may set. */
export function sanitizeArgs(channel: PeerChannel, args: unknown[]): unknown[] {
  switch (channel) {
    case 'remote.status':
    case 'projects.list':
    case 'inbox.ensure':
    case 'harness.list':
    case 'devices.list':
    case 'devices.refresh':
    case 'hub.connectors.list':
    case 'hub.skills.list':
    case 'hub.plugins.list':
    case 'quota.list':
    case 'permissions.global.get':
    case 'projects.icons':
    case 'sidebar.view':
    case 'threads.interruptedNotice':
    case 'runa.overview':
    case 'hub.schedules.host':
    // Without the device ID, as with the scheduled tasks below
    case 'github.status':
    case 'github.owners':
      return []
    // Always this computer's own tasks: a device ID from outside is dropped, so nothing is passed on
    case 'hub.schedules.runNow':
    case 'hub.schedules.delete':
      return [str(args[0], 'id')]
    case 'hub.schedules.setEnabled':
      return [str(args[0], 'id'), bool(args[1])]
    case 'hub.schedules.save':
      return [scheduleInput(args[0])]
    case 'coordinator.effective':
    case 'accounts.project':
    case 'files.ofProject':
    case 'memory.list':
      return [str(args[0], 'projectId')]
    case 'coordinator.set': {
      const o = (args[1] && typeof args[1] === 'object' ? args[1] : {}) as Record<string, unknown>
      return [str(args[0], 'projectId'), { harness: o.harness === null || o.harness === undefined ? null : harnessId(o.harness), model: option(o.model, 'model') ?? null, effort: option(o.effort, 'effort') ?? null }]
    }
    case 'threads.resume':
    case 'threads.diff':
    case 'threads.mergePreview':
    case 'threads.discard':
    case 'threads.costs':
    case 'threads.sessions':
    case 'accounts.thread':
    case 'files.ofThread':
    case 'files.inText':
      return [str(args[0], 'threadId')]
    case 'threads.setStatus':
      if (!THREAD_STATUSES.has(args[1])) throw new RemoteError(400, t('Invalid value for {name}', { name: 'status' }))
      return [str(args[0], 'threadId'), args[1]]
    case 'threads.setReminder':
      if (args[1] !== null && (typeof args[1] !== 'string' || Number.isNaN(Date.parse(args[1])))) throw new RemoteError(400, t('Invalid value for {name}', { name: 'at' }))
      return [str(args[0], 'threadId'), args[1]]
    case 'threads.diffFile':
      return [str(args[0], 'threadId'), str(args[1], 'path', 4096), Number.isInteger(args[2]) ? Math.min(Math.max(args[2] as number, 1), 20_000) : undefined]
    case 'threads.merge':
      if (args[1] !== 'merge' && args[1] !== 'squash') throw new RemoteError(400, t('Invalid value for {name}', { name: 'mode' }))
      return [str(args[0], 'threadId'), args[1], args[2] === undefined || args[2] === null || args[2] === '' ? undefined : text(args[2])]
    case 'memory.versions':
      return [str(args[0], 'docId')]
    case 'memory.save':
      // An emptied note is fine
      if (typeof args[1] !== 'string') throw new RemoteError(400, t('Text missing'))
      if (args[1].length > MAX_TEXT) throw new RemoteError(413, t('Text is too long'))
      return [str(args[0], 'docId'), args[1]]
    case 'memory.create':
      if (args[2] !== undefined && args[2] !== null && !MEMORY_KINDS.has(args[2])) throw new RemoteError(400, t('Invalid value for {name}', { name: 'kind' }))
      return [str(args[0], 'projectId'), str(args[1], 'title', 300), args[2] ?? undefined]
    case 'sidebar.images':
      return [idList(args[0], 'projectIds')]
    case 'threads.resumeInterrupted':
    case 'threads.dismissInterrupted':
      return args[0] === undefined || args[0] === null ? [] : [idList(args[0], 'threadIds')]
    case 'files.info':
      return [pathList(args[0]), args[1] === undefined || args[1] === null ? null : str(args[1], 'root', 4096)]
    case 'attachments.info':
      return [pathList(args[0])]
    case 'files.textHead':
    case 'attachments.preview':
      return [str(args[0], 'path', 4096)]
    case 'projects.folders':
      return [args[0] === undefined || args[0] === null ? null : str(args[0], 'path', 4096)]
    case 'projects.makeFolder':
      return [str(args[0], 'path', 4096), str(args[1], 'name', 200)]
    case 'projects.addFolder': {
      const o = (args[0] && typeof args[0] === 'object' ? args[0] : {}) as Record<string, unknown>
      return [{ path: str(o.path, 'path', 4096), name: str(o.name, 'name', 200) }]
    }
    case 'projects.setUp': {
      const o = record(args[0])
      if (o.color !== undefined && o.color !== null && (typeof o.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(o.color))) throw new RemoteError(400, t('Invalid value for {name}', { name: 'color' }))
      const repo = o.repo === undefined || o.repo === null ? null : str(o.repo, 'repo')
      return [{ id: projectId(o.id), path: str(o.path, 'path', 4096), repo, color: o.color ?? null, ...(repo ? {} : { name: str(o.name, 'name') }) }]
    }
    case 'projects.settle':
      return [projectId(args[0])]
    case 'github.repos':
      return [args[0] === undefined || args[0] === null || args[0] === '' ? null : str(args[0], 'owner', 100)]
    case 'routing.rules':
      // Only global rules or those of a project
      return args[0] === undefined || args[0] === null ? [] : [str(args[0], 'projectId')]
    case 'threads.moveTargets':
      return [str(args[0], 'threadId')]
    case 'threads.move':
      return [str(args[0], 'threadId'), str(args[1], 'projectId')]
    case 'threads.setModel':
      // Fourth parameter: for another harness it is only noted for the switch with the next message
      return [str(args[0], 'threadId'), option(args[1], 'model') ?? null, option(args[2], 'effort') ?? null, ...(args[3] === undefined || args[3] === null ? [] : [harnessId(args[3])])]
    case 'accounts.setProject':
      return [str(args[0], 'projectId'), harnessId(args[1]), args[2] === null ? null : str(args[2], 'accountId')]
    case 'accounts.setThread':
      return [str(args[0], 'threadId'), harnessId(args[1]), str(args[2], 'accountId')]
    case 'hub.artifacts.versions':
    case 'hub.artifacts.comments':
    case 'hub.artifacts.card':
    case 'remote.artifact.options':
    case 'remote.artifact.link':
      return [str(args[0], 'artifactId')]
    case 'hub.artifacts.thumbnail': {
      const v = args[1]
      if (v !== undefined && v !== null && (!Number.isInteger(v) || (v as number) < 1)) throw new RemoteError(400, t('Invalid version'))
      return v === undefined || v === null ? [str(args[0], 'artifactId')] : [str(args[0], 'artifactId'), v]
    }
    case 'files.thumbnail': {
      const size = args[1]
      if (size !== undefined && size !== null && (!Number.isInteger(size) || (size as number) < 16 || (size as number) > 2000)) throw new RemoteError(400, t('Invalid value for {name}', { name: 'size' }))
      return [str(args[0], 'path', 4096), size ?? 480]
    }
    case 'hub.artifacts.comment':
      // Without a pin and without a draft: the comment goes straight to the thread or the coordinator
      return [str(args[0], 'artifactId'), text(args[1])]
    case 'hub.connectors.setEnabled':
    case 'hub.plugins.setEnabled':
      return [str(args[0], 'id'), bool(args[1])]
    case 'hub.skills.setEnabled':
      return [str(args[0], 'name'), bool(args[1])]
    case 'attachments.dataStart': {
      const name = str(args[0], 'name', 200)
      // no paths, no hidden files, no control, direction or invisible characters (…exe.pdf disguise)
      if (/[/\\\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(name) || name.startsWith('.')) throw new RemoteError(400, t('Invalid file name'))
      return [name, args[1] === undefined || args[1] === null ? null : str(args[1], 'projectId')]
    }
    case 'attachments.dataAppend': {
      // Binary data comes as Base64 (JSON has no bytes); at most one chunk per call
      if (typeof args[1] !== 'string' || args[1].length > MAX_CHUNK_B64 || args[1].length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(args[1])) throw new RemoteError(400, t('Invalid data chunk'))
      return [str(args[0], 'id'), new Uint8Array(Buffer.from(args[1], 'base64'))]
    }
    case 'remote.sim.state':
    case 'remote.sim.frame':
    case 'remote.sim.close':
    case 'remote.sim.ticket':
    case 'remote.sim.alive':
    case 'remote.sim.repair':
    case 'remote.sim.photo':
      return [str(args[0], 'threadId')]
    case 'remote.sim.open':
      return [str(args[0], 'threadId'), str(args[1], 'udid')]
    case 'remote.sim.input':
      return [str(args[0], 'threadId'), simInputs(args[1])]
    case 'remote.sim.text': {
      // Whitespace alone is allowed; without text the Mac would otherwise take its own clipboard
      if (typeof args[1] !== 'string' || !args[1] || args[1].length > 5000) throw new RemoteError(400, t('Text missing'))
      return [str(args[0], 'threadId'), args[1]]
    }
    case 'remote.sim.rotate':
      if (!ORIENTATIONS.has(args[1])) throw new RemoteError(400, t('Invalid value for {name}', { name: 'orientation' }))
      return [str(args[0], 'threadId'), args[1]]
    case 'attachments.dataFinish':
    case 'attachments.dataAbort':
      return [str(args[0], 'id')]
    case 'chat.list':
      return [str(args[0], 'projectId'), REMOTE_CHAT_LIMIT]
    case 'chat.stop':
    case 'threads.list':
    case 'decisions.list':
    case 'artifacts.list':
      return [str(args[0], 'projectId')]
    case 'threads.get':
    case 'threads.stop':
    case 'threads.markRead':
    case 'threads.deletePreview':
      return [str(args[0], 'threadId')]
    case 'threads.delete': {
      // Only what was confirmed on the phone; without it the handler refuses if something would be lost
      const o = record(args[1])
      return [str(args[0], 'threadId'), { stop: o.stop === true, discardChanges: o.discardChanges === true }]
    }
    case 'runa.brief':
    case 'runa.mandate.end':
    case 'runa.stop':
      return [str(args[0], 'projectId')]
    case 'runa.ask':
      return args[1] === undefined || args[1] === null || args[1] === '' ? [str(args[0], 'projectId')] : [str(args[0], 'projectId'), text(args[1])]
    case 'runa.tell':
      return [text(args[0])]
    case 'runa.handOver':
    case 'runa.acceptGoal':
      return [str(args[0], 'messageId')]
    case 'runa.mandate.setActive':
      return [str(args[0], 'projectId'), bool(args[1])]
    case 'runa.mandate.save': {
      // The rights stay the ones from her settings; store.ts limits lengths and rounds
      const o = record(args[0])
      if (o.done !== undefined && (!Array.isArray(o.done) || o.done.length > 50 || o.done.some((x) => typeof x !== 'string'))) throw new RemoteError(400, t('Invalid value for {name}', { name: 'done' }))
      return [
        {
          projectId: str(o.projectId, 'projectId'),
          role: oneOf(RUNA_ROLES, o.role, 'role'),
          persona: typeof o.persona === 'string' ? o.persona : '',
          tone: oneOf(RUNA_TONES, o.tone, 'tone'),
          goal: text(o.goal),
          done: o.done ?? [],
          maxRounds: int(o.maxRounds, 'maxRounds')
        }
      ]
    }
    case 'runa.settings.save': {
      // Only the fields that were sent, otherwise the others would fall back to their defaults
      const o = record(args[0])
      const patch: Record<string, unknown> = {}
      for (const k of ['intervalMinutes', 'fromHour', 'toHour', 'maxRunsPerDay'] as const) if (o[k] !== undefined) patch[k] = int(o[k], k)
      if (o.rights !== undefined) patch.rights = oneOf(RUNA_RIGHTS, o.rights, 'rights')
      if (o.harness !== undefined) patch.harness = o.harness === null ? null : harnessId(o.harness)
      for (const k of ['model', 'effort'] as const) if (o[k] !== undefined) patch[k] = option(o[k], k) ?? null
      return [patch]
    }
    case 'chat.send':
      return [str(args[0], 'projectId'), text(args[1])]
    case 'messages.react':
      return [str(args[0], 'messageId'), str(args[1], 'emoji', 32)]
    case 'messages.delete':
      return [str(args[0], 'messageId')]
    case 'messages.edit':
      return [str(args[0], 'messageId'), text(args[1])]
    case 'threads.send': {
      // Third parameter: only the harness switch; the account has its own channel
      const o = record(args[2])
      const base = [str(args[0], 'threadId'), text(args[1])]
      if (o.harness === undefined || o.harness === null) return base
      return [...base, { harness: harnessId(o.harness), switchMode: oneOf(['once', 'rule'], o.switchMode ?? 'once', 'switchMode') }]
    }
    case 'decisions.answer':
      return [str(args[0], 'decisionId'), text(args[1])]
    case 'handoff.start':
      // Only whole projects; chats without a project (threadIds) are reserved for the Mac
      return [str(args[0], 'projectId'), str(args[1], 'deviceId')]
    case 'threads.start': {
      const i = args[0]
      if (!i || typeof i !== 'object' || Array.isArray(i)) throw new RemoteError(400, t('Details for the new thread are missing'))
      const o = i as Record<string, unknown>
      const input: Record<string, unknown> = { projectId: str(o.projectId, 'projectId'), title: str(o.title, 'title', 300), prompt: text(o.prompt) }
      if (o.harness !== undefined && o.harness !== null) {
        if (typeof o.harness !== 'string' || !HARNESSES.has(o.harness)) throw new RemoteError(400, t('Unknown harness'))
        input.harness = o.harness
      }
      for (const k of ['model', 'effort'] as const) {
        const v = option(o[k], k)
        if (v !== undefined) input[k] = v
      }
      return [input]
    }
  }
}

export function createRemoteBridge(deps: RemoteDeps): RemoteBridge {
  const size = deps.bufferSize ?? 1000
  const bootId = randomUUID()
  const buffer: { seq: number; e: UiEvent }[] = []
  let seq = 0
  /** Highest sequence number that already went to an app: entries after it may still be merged. */
  let delivered = 0
  const waiters = new Set<() => void>()
  const allowed = new Set<string>([...REMOTE_CHANNELS, ...COMPUTER_CHANNELS])
  /** Preview tokens: token → artifact, expiry and the Tailscale node that fetched it. */
  const tokens = new Map<string, { artifactId: string; expires: number; node: string; version: number | null }>()
  /** The same for videos and exported artifacts: token → file; dispose removes an export again */
  const mediaTokens = new Map<string, { file: string; expires: number; node: string; dispose?: () => void }>()
  const dropMedia = (token: string): void => {
    mediaTokens.get(token)?.dispose?.()
    mediaTokens.delete(token)
  }
  /** Address for a file of this Mac, valid only for this device */
  const mediaAddress = (file: string, node: string, dispose?: () => void): string => {
    pruneTokens()
    while (mediaTokens.size >= MAX_TOKENS) dropMedia(mediaTokens.keys().next().value as string)
    const token = randomUUID()
    mediaTokens.set(token, { file, expires: Date.now() + ARTIFACT_TOKEN_MS, node, ...(dispose ? { dispose } : {}) })
    // Exports are removed even if the phone never asks again
    if (dispose) setTimeout(pruneTokens, ARTIFACT_TOKEN_MS + 1000).unref?.()
    // The player goes by the extension; the name itself stays on the Mac
    return `${MEDIA_PREFIX}${token}/media${/\.\w+$/.exec(file)?.[0] ?? ''}`
  }
  const pruneTokens = (): void => {
    const now = Date.now()
    for (const [k, v] of mediaTokens) if (v.expires <= now) dropMedia(k)
    for (const [k, v] of tokens) if (v.expires <= now) tokens.delete(k)
  }

  const unsubscribe = deps.subscribe((e) => {
    if (!FORWARDED_EVENTS.has(e.type)) return
    // Text deltas come per token: append to the last not-yet-fetched delta of the same message,
    // otherwise the buffer overflows within seconds while streaming
    const last = buffer[buffer.length - 1]
    if (e.type === 'message.delta' && last && last.seq > delivered && last.e.type === 'message.delta' && last.e.messageId === e.messageId) {
      last.e = { ...last.e, text: last.e.text + e.text }
      for (const w of [...waiters]) w()
      return
    }
    seq += 1
    buffer.push({ seq, e })
    if (buffer.length > size) buffer.splice(0, buffer.length - size)
    for (const w of [...waiters]) w()
  })

  function collect(after: number, boot: string | null): EventsResponse {
    // Different start, smaller counter or buffer overflowed: the app reloads everything
    const oldest = buffer.length ? buffer[0].seq : seq + 1
    if ((boot && boot !== bootId) || after > seq || (after > 0 && after < oldest - 1)) return { bootId, seq, events: [], reset: true }
    delivered = Math.max(delivered, seq)
    return { bootId, seq, events: buffer.filter((b) => b.seq > after).map((b) => b.e), reset: false }
  }

  async function poll(after: number, boot: string | null, waitMs: number): Promise<EventsResponse> {
    const now = collect(after, boot)
    if (now.reset || now.events.length || waitMs <= 0) return now
    await new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        waiters.delete(done)
        resolve()
      }
      const timer = setTimeout(done, waitMs)
      waiters.add(done)
    })
    return collect(after, boot)
  }

  /** Everything about the simulator needs a node ID: image and inputs are bound to the device. */
  async function callSimulator(channel: PeerChannel, args: unknown[], who: PeerIdentity): Promise<unknown> {
    const sim = deps.simulator
    if (!sim) throw new RemoteError(503, t('{channel} isn’t available on this Mac right now', { channel }))
    const node = who.nodeId
    if (!node) throw new RemoteError(403, t('Device not clearly identified in the tailnet'))
    const id = args[0] as string
    switch (channel) {
      case 'remote.sim.state':
        return sim.state(id)
      case 'remote.sim.frame':
        return sim.frame(id)
      case 'remote.sim.open':
        return sim.open(id, args[1] as string)
      case 'remote.sim.close':
        return sim.close(id)
      case 'remote.sim.ticket':
        return sim.ticket(id, node)
      case 'remote.sim.alive':
        return sim.alive(id, node)
      case 'remote.sim.input':
        return sim.input(id, node, args[1] as SimInput[])
      case 'remote.sim.text':
        return sim.text(id, node, args[1] as string)
      case 'remote.sim.rotate':
        return sim.rotate(id, node, args[1] as SimOrientation)
      case 'remote.sim.repair':
        return sim.repair(id, node)
      case 'remote.sim.photo':
        return sim.photo(id)
      default:
        return null
    }
  }

  async function call(channel: string, args: unknown, who: PeerIdentity): Promise<unknown> {
    if (!allowed.has(channel)) throw new RemoteError(403, t('Not allowed from the iPhone: {channel}', { channel }))
    if (!Array.isArray(args)) throw new RemoteError(400, t('args must be a list'))
    // Not 403: to another computer that would mean "too old"
    if (PERSON_ONLY.has(channel) && who.loginName === TAGGED_LOGIN) throw new RemoteError(401, t('In Tailscale this device belongs to a tag, not to a person. New projects can then only be created on the computer itself.'))
    const clean = sanitizeArgs(channel as PeerChannel, args)
    if (channel === 'remote.status') return deps.status()
    if (channel.startsWith('remote.sim.')) {
      if (WRITE_CHANNELS.has(channel as PeerChannel)) deps.audit?.(channel, who)
      return callSimulator(channel as PeerChannel, clean, who)
    }
    if (channel === 'remote.artifact.options' || channel === 'remote.artifact.link') {
      if (!deps.artifactShare) throw new RemoteError(503, t('{channel} isn’t available on this Mac right now', { channel }))
      if (WRITE_CHANNELS.has(channel)) deps.audit?.(channel, who)
      const id = clean[0] as string
      return channel === 'remote.artifact.link' ? deps.artifactShare.link(id) : deps.artifactShare.options(id)
    }
    // All devices with a tag count as "the same login", whoever they belong to. Not 403: to another computer that would mean "too old"
    if ((channel === 'accounts.setProject' || channel === 'accounts.setThread') && who.loginName === TAGGED_LOGIN)
      throw new RemoteError(401, t('In Tailscale this device belongs to a tag, not to a person. Accounts can then only be switched on the computer itself.'))
    const fn = deps.handler(channel)
    if (!fn) throw new RemoteError(503, t('{channel} isn’t available on this Mac right now', { channel }))
    // Plugins with hooks, MCP or LSP run commands: turning on only on the Mac with its warning; turning off works
    if (channel === 'hub.plugins.setEnabled' && clean[1] === true) {
      const list = deps.handler('hub.plugins.list')
      const p = list ? ((await list()) as PluginView[]).find((x) => x.id === clean[0]) : undefined
      if (!p || pluginRunsCommands(p.components)) throw new RemoteError(403, t('Turn on plugins that run commands (hooks, MCP, LSP) on the Mac.'))
    }
    // Cards are answered by the user, on the phone or another computer. A call from this computer itself comes from a program on it.
    if (channel === 'decisions.answer' && deps.isSelf?.(who)) throw new RemoteError(403, t('Answer this card in the app.'))
    if (WRITE_CHANNELS.has(channel as PeerChannel)) deps.audit?.(channel, who)
    return trimResult(channel as PeerChannel, await fn(...clean))
  }

  return {
    async handle(method, path, query, readJson, who) {
      try {
        if (deps.enabled && !deps.enabled()) throw new RemoteError(404, t('Remote control is turned off on this Mac (Settings → Devices).'))
        if (method === 'POST' && path === '/leitstand/remote/call') {
          const body = (await readJson()) as { channel?: unknown; args?: unknown }
          if (typeof body?.channel !== 'string') throw new RemoteError(400, t('channel missing'))
          const result = await call(body.channel, body.args ?? [], who)
          return { status: 200, body: { result: result ?? null } }
        }
        if (method === 'POST' && path === '/leitstand/remote/artifact-token') {
          if (!deps.artifactFile) throw new RemoteError(503, t('Preview isn’t available on this Mac'))
          const body = (await readJson()) as { artifactId?: unknown }
          const artifactId = str(body?.artifactId, 'artifactId')
          // Without a node ID the token couldn't be bound to a device
          if (!who.nodeId) throw new RemoteError(403, t('Device not clearly identified in the tailnet'))
          pruneTokens()
          // at most MAX_TOKENS at a time; the oldest drops first (Map keeps insertion order)
          while (tokens.size >= MAX_TOKENS) tokens.delete(tokens.keys().next().value as string)
          const token = randomUUID()
          // Live page: bind the version to the token (later versions need a new token and thus a new check)
          const live = deps.artifactRuntime?.open(artifactId) ?? null
          tokens.set(token, { artifactId, expires: Date.now() + ARTIFACT_TOKEN_MS, node: who.nodeId, version: live?.version ?? null })
          const runtime = live ? { capabilities: live.capabilities, userId: live.userId } : null
          return { status: 200, body: { result: { token, path: `${ARTIFACT_PREVIEW_PREFIX}${token}/`, runtime } } }
        }
        if (method === 'POST' && path === '/leitstand/remote/media-token') {
          const body = (await readJson()) as { path?: unknown }
          const file = deps.media?.file(str(body?.path, 'path', 4096))
          if (!file) throw new RemoteError(404, t('This file can’t be played here'))
          if (!who.nodeId) throw new RemoteError(403, t('Device not clearly identified in the tailnet'))
          return { status: 200, body: { result: { path: mediaAddress(file, who.nodeId) } } }
        }
        // An artifact as a file: built in a temporary folder, fetched like a video, removed when the address expires
        if (method === 'POST' && path === '/leitstand/remote/artifact-download') {
          if (!deps.artifactShare || !deps.media) throw new RemoteError(503, t('{channel} isn’t available on this Mac right now', { channel: 'artifact-download' }))
          const body = (await readJson()) as { artifactId?: unknown; format?: unknown; version?: unknown }
          const artifactId = str(body?.artifactId, 'artifactId')
          const format = str(body?.format, 'format', 20)
          const v = body?.version
          if (v !== undefined && v !== null && (!Number.isInteger(v) || (v as number) < 1)) throw new RemoteError(400, t('Invalid version'))
          if (!who.nodeId) throw new RemoteError(403, t('Device not clearly identified in the tailnet'))
          const made = await deps.artifactShare.file(artifactId, format, (v as number | null | undefined) ?? undefined)
          return { status: 200, body: { result: { path: mediaAddress(made.file, who.nodeId, made.dispose), name: made.name } } }
        }
        // Request of a live page from the preview: only with a valid token of the same device, only read-only (the broker checks)
        if (method === 'POST' && path === '/leitstand/remote/artifact-call') {
          const body = (await readJson()) as { token?: unknown; req?: unknown }
          const token = str(body?.token, 'token')
          pruneTokens()
          const tok = tokens.get(token)
          if (!tok || !who.nodeId || tok.node !== who.nodeId) throw new RemoteError(403, t('Preview expired'))
          if (!deps.artifactRuntime || tok.version === null) throw new RemoteError(403, t('This page has no live parts'))
          return { status: 200, body: { result: await deps.artifactRuntime.call(tok.artifactId, tok.version, body?.req) } }
        }
        if (method === 'GET' && path === '/leitstand/remote/events') {
          const after = Number(query.get('after') ?? 0)
          const wait = Number(query.get('wait') ?? 0)
          if (!Number.isInteger(after) || after < 0) throw new RemoteError(400, t('Invalid value for {name}', { name: 'after' }))
          const waitMs = Number.isFinite(wait) && wait > 0 ? Math.min(wait * 1000, MAX_WAIT_MS) : 0
          return { status: 200, body: await poll(after, query.get('boot'), waitMs) }
        }
        return { status: 404, body: { error: t('Unknown endpoint') } }
      } catch (err) {
        if (err instanceof RemoteError) return { status: err.status, body: { error: err.message } }
        // Handler errors (lock, validation) as 400; keep errors with their own status (e.g. 413 from the server)
        const status = typeof (err as { status?: unknown })?.status === 'number' ? (err as { status: number }).status : 400
        console.error(`[remote] ${method} ${path}:`, err)
        return { status, body: { error: err instanceof Error ? err.message : String(err) } }
      }
    },
    async artifact(path, who) {
      const notFound: RemoteRawResult = { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' }, body: t('Not found') }
      if (deps.enabled && !deps.enabled()) return { ...notFound, body: t('Remote control is turned off on this Mac') }
      if (!deps.artifactFile || !path.startsWith(ARTIFACT_PREVIEW_PREFIX)) return notFound
      const rest = path.slice(ARTIFACT_PREVIEW_PREFIX.length)
      const slash = rest.indexOf('/')
      const token = slash < 0 ? rest : rest.slice(0, slash)
      pruneTokens()
      const tok = tokens.get(token)
      // The token applies only to the node that fetched it
      if (!tok || !who.nodeId || tok.node !== who.nodeId) return { ...notFound, status: 403, body: t('Preview expired') }
      let rel: string
      try {
        rel = slash < 0 ? '' : decodeURIComponent(rest.slice(slash + 1))
      } catch {
        return notFound
      }
      const file = await deps.artifactFile(tok.artifactId, rel, tok.version)
      if (!file) return notFound
      return {
        status: 200,
        headers: {
          'content-type': file.contentType,
          'content-security-policy': file.csp + PREVIEW_CSP_EXTRA,
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
          'cross-origin-resource-policy': 'same-origin',
          'cache-control': 'no-store'
        },
        body: file.body
      }
    },
    async media(path, range, who) {
      const refuse = (status: 403 | 404): MediaPart => ({ status, headers: { 'content-length': '0' }, stream: null })
      if (!deps.media || (deps.enabled && !deps.enabled())) return refuse(404)
      pruneTokens()
      const tok = mediaTokens.get(path.slice(MEDIA_PREFIX.length).split('/')[0])
      if (!tok || !who.nodeId || tok.node !== who.nodeId) return refuse(403)
      // The player fetches part after part: a long video must not expire in the middle
      tok.expires = Date.now() + ARTIFACT_TOKEN_MS
      return (await deps.media.open(tok.file, range)) ?? refuse(404)
    },
    async simStream(path, who, out) {
      if (!deps.simulator || !path.startsWith(SIM_STREAM_PREFIX) || (deps.enabled && !deps.enabled())) {
        out.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        out.end(t('Not found'))
        return
      }
      await deps.simulator.stream(path, who.nodeId ?? null, out)
    },
    close() {
      deps.simulator?.shutdown()
      for (const k of [...mediaTokens.keys()]) dropMedia(k)
      unsubscribe()
      for (const w of [...waiters]) w()
    }
  }
}
