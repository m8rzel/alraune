// Simulator logic for the tab and the sim_* tools: one device per thread, permissions, limits, live picture, cleanup.
// No Electron import (the driver sits behind SimulatorDriver); testable with a fake driver.
import type { PermissionCardView } from '@shared/permission-card'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { totalmem } from 'node:os'
import { isAbsolute, resolve } from 'node:path'
import { PRODUCT_NAME } from '@shared/brand'
import { androidReady, iosReady, SIM_TAG, simPlatform, type SimDevice, type SimElementInfo, type SimFrame, type SimInput, type SimOrientation, type SimPlatform, type SimSession, type SimSetup } from '@shared/api/simulator'
import { t } from '@shared/i18n'
import { emitUi } from '../bus'
import { getRepo } from '../context'
import { workLocationFor } from '../harness/types'
import { shq } from '../locations/remote'
import { recheckOpenPermissionCards, requestDecisionAndWait, requestPermission } from '../mcp/tools'
import { getPermissions, rememberAllSimulators } from '../permissions/store'
import { recordSimActivity, type SimStep } from './activity'
import { androidInstalled } from './android-sdk'
import { MovingScreenError, SimError, type DriverDevice, type SimulatorDriver, type StreamHandle, type UiTree } from './driver'
import { elementAtPoint, formatElements, isSecure, listElements, tapPoint, type UiElement } from './elements'
import { addSimGrant, deleteSimGrant, simAllowed } from './grants-repo'

export interface SimScope {
  projectId: string
  threadId: string
}

const STARTED_KEY = 'simulator.startedRuns'
export const IDLE_MS = 30 * 60_000
/** A released device of this app keeps running this long, in case it is needed again */
export const KEEP_MS = 5 * 60_000
/** How long the "agent is using it" hint stays after the end of a step */
const AGENT_HINT_MS = 3_000
const GB = 1024 ** 3

/** About one running device per 8 GB of memory, at least one. */
export const deviceLimit = (bytes = totalmem()): number => Math.max(1, Math.floor(bytes / (8 * GB)))

interface Viewer {
  send: (tag: number, data: Buffer) => void
}

interface Session extends SimScope {
  udid: string
  /** Run of the device this session (and "allow once") belongs to */
  boot: string | null
  name: string
  runtime: string
  family: DriverDevice['family']
  screen: { width: number; height: number }
  orientation: SimOrientation
  frame: SimFrame | null
  openedAt: string
  byAgent: boolean
  /** "Allow once": valid until the device is released */
  allowedOnce: boolean
  agentStep: string | null
  agentTimer: NodeJS.Timeout | null
  /** Agent steps in progress */
  agentBusy: number
  inputBlocked: boolean
  elements: UiElement[]
  /** Last app started with sim_run (for sim_logs) */
  process: string | null
  lastUse: number
  viewers: Map<object, Viewer>
  /** Ends the pictures that go to the iPhone app */
  previews: Set<() => void>
  stream: StreamHandle | null
  config: Buffer | null
  recording: { path: string; stop(): Promise<void> } | null
}

let driver: SimulatorDriver | null = null
const sessions = new Map<string, Session>()
/** Devices this app has started: udid → identity of exactly that run. After a restart elsewhere the device is no longer ours. */
const started = new Map<string, string>()
/** Serialises attach/boot, so that two threads cannot take the same device or exceed the limit. */
let attachQueue: Promise<unknown> = Promise.resolve()
const pendingAsks = new Map<string, Promise<void>>()

export function setSimulatorDriver(d: SimulatorDriver | null): void {
  driver = d
}
const drv = (): SimulatorDriver => {
  if (!driver) throw new SimError(t('The simulator is not available here.'))
  return driver
}

function saveStarted(): void {
  getRepo().setSetting(STARTED_KEY, Object.fromEntries(started))
}

/** Started by this app and still the same run. Unknown counts as "not ours". */
const isOwn = (d: Pick<DriverDevice, 'udid' | 'boot'>): boolean => !!d.boot && started.get(d.udid) === d.boot

/** All devices; forgets own runs that have ended in the meantime (shut down or restarted elsewhere). */
async function listDevices(): Promise<DriverDevice[]> {
  // Runs that are added while the list is being read are not in it yet
  const before = new Map(started)
  const { devices: list, unread, runs = [] } = await drv().list()
  const boots = new Map(list.map((d) => [d.udid, d.boot]))
  let ended = false
  for (const [udid, boot] of before) if (!unread.includes(simPlatform(udid)) && boots.get(udid) !== boot && !runs.includes(boot) && started.get(udid) === boot) ended = started.delete(udid)
  if (ended) saveStarted()
  return list
}

/** After a crash: devices this app had started are still its responsibility (idle shutdown, quit). */
export async function adoptStarted(): Promise<void> {
  const saved = getRepo().getSetting<Record<string, string>>(STARTED_KEY, {})
  if (!saved || typeof saved !== 'object' || !Object.keys(saved).length) return
  const { devices: list, unread, runs = [] } = await drv().list()
  for (const d of list) if (d.boot && saved[d.udid] === d.boot) started.set(d.udid, d.boot)
  // Not readable right now: keep them, the run is compared again before anything is shut down
  for (const [udid, boot] of Object.entries(saved)) if (unread.includes(simPlatform(udid)) || runs.includes(boot)) started.set(udid, boot)
  saveStarted()
}

// ── Where the tools exist ────────────────────────────────────────────────────────────────────────────────────

/**
 * Threads in Docker or over SSH do not get the tools: their app is not built on this computer. Windows and Linux only have the
 * Android emulator, so without its SDK the agent gets no tools there (the tab still explains how to set it up).
 */
export function simulatorToolsAvailable(projectId: string, platform: NodeJS.Platform = process.platform, android: () => boolean = androidInstalled): boolean {
  if (platform !== 'darwin' && !android()) return false
  try {
    return workLocationFor(getRepo().getProject(projectId)?.location ?? 'local', '/').kind === 'local'
  } catch {
    return false
  }
}

function assertAllowedHere(scope: SimScope): void {
  if (!simulatorToolsAvailable(scope.projectId)) throw new SimError('The simulator is only available for threads that work on this computer.')
  let network: string
  try {
    network = getPermissions(scope.projectId).network
  } catch {
    network = 'deny'
  }
  if (network === 'deny')
    throw new SimError('Network access is denied in this project, and apps in the simulator would use the network. The simulator tools are therefore off. Do not retry unless the user changes the project permissions.')
}

// ── Sessions ─────────────────────────────────────────────────────────────────────────────────────────────────

const changed = (s: SimScope, devices = false) => emitUi({ type: 'sim.updated', projectId: s.projectId, threadId: s.threadId, ...(devices ? { devices } : {}) })

const threadOf = (udid: string): string | null => [...sessions.values()].find((s) => s.udid === udid)?.threadId ?? null

function publicDevice({ boot, ...d }: DriverDevice): SimDevice {
  const threadId = threadOf(d.udid)
  return { ...d, threadId, threadTitle: threadId ? (getRepo().getThread(threadId)?.title ?? null) : null, startedHere: isOwn({ udid: d.udid, boot }) }
}

export async function setup(): Promise<SimSetup> {
  if (!driver) return { ios: { supported: false, xcode: false, runtime: false, helper: false, helperVersion: null }, android: { sdk: null, adb: false, emulator: false, device: false } }
  return driver.setup()
}

export async function devices(): Promise<SimDevice[]> {
  return (await listDevices()).map(publicDevice)
}

function toPublic(s: Session): SimSession {
  return {
    threadId: s.threadId,
    projectId: s.projectId,
    device: { udid: s.udid, name: s.name, runtime: s.runtime, state: 'booted', family: s.family, threadId: s.threadId, threadTitle: null, startedHere: isOwn(s) },
    screen: s.screen,
    orientation: s.orientation,
    frame: s.frame,
    openedAt: s.openedAt,
    byAgent: s.byAgent,
    agentStep: s.agentStep,
    recording: !!s.recording,
    inputBlocked: s.inputBlocked
  }
}

export const session = (threadId: string): SimSession | null => {
  const s = sessions.get(threadId)
  return s ? toPublic(s) : null
}

function need(threadId: string): Session {
  const s = sessions.get(threadId)
  if (!s) throw new SimError(t('No simulator is open in this thread.'))
  s.lastUse = Date.now()
  return s
}

/** Starts the device if necessary and ties it to the thread. A previous device of the thread is released. */
export function attach(scope: SimScope, udid: string, opts: { byAgent?: boolean; allowedOnce?: boolean; /** Foreign run the user has just agreed to */ foreignBoot?: string | null; /** Device the agent may replace in this thread */ replaces?: string; /** From the iPhone app: a device started elsewhere only if the thread already shows exactly that run */ remote?: boolean } = {}): Promise<SimSession> {
  wanted.push(udid)
  return inQueue(async () => {
    assertThread(scope)
    releasedAt.delete(udid)
    // Looked up here and not before the queue: the user's choice may still have been starting then
    const current = sessions.get(scope.threadId)?.udid
    if (opts.byAgent && current && current !== udid && current !== opts.replaces) throw new SimError('The user has opened another simulator in this thread in the meantime. Call sim_open without a device to use it.')
    const list = await settled(udid)
    const d = list.find((x) => x.udid === udid)
    if (!d) throw new SimError(t('This simulator no longer exists.'))
    const owner = threadOf(udid)
    if (owner && owner !== scope.threadId && opts.remote) throw new SimError(t('{device} is in use by another thread.', { device: d.name }))
    if (owner && owner !== scope.threadId) throw new SimError(t('{device} is in use by the thread “{title}”.', { device: d.name, title: getRepo().getThread(owner)?.title ?? owner }))
    const wasRunning = d.state !== 'shutdown'
    const elsewhere = () => new SimError(t('{device} was started elsewhere in the meantime. Open it again.', { device: d.name }))
    const shown = sessions.get(scope.threadId)
    if (opts.remote && wasRunning && !isOwn(d) && !(d.boot && shown?.udid === udid && shown.boot === d.boot))
      throw new SimError(t('{device} was started outside {product}. Open it in this thread on the Mac first.', { device: d.name, product: PRODUCT_NAME }))
    if (opts.byAgent && wasRunning && !isOwn(d) && (!d.boot || d.boot !== opts.foreignBoot)) throw elsewhere()
    let boot = d.boot
    if (!wasRunning) {
      const running = list.filter((x) => x.state === 'booted' || x.state === 'booting').length
      const limit = deviceLimit()
      if (running >= limit) throw new SimError(t('{count} simulators are already running, more would slow this computer down. Shut one down first.', { count: running }))
      const ours = await drv().boot(udid)
      boot = await freshBootId(udid)
      // Remembered at once: also a device that never gets ready is shut down again
      if (ours && boot) {
        started.set(udid, boot)
        saveStarted()
      } else if (opts.byAgent || opts.remote) throw elsewhere()
      await drv().ready(udid)
    }
    // A running device is shown at once with the size of its type; the slow element tree then corrects size and rotation.
    // After a start the tree is awaited instead: only when it answers is the device really usable.
    // Android says by itself when it is ready: a screen that keeps moving, and so hides its elements, does not hold up the start.
    let quick = wasRunning ? await drv().size(udid) : null
    const first = async (): Promise<UiTree['screen']> => {
      if (d.family !== 'android') return firstTree(udid)
      const late = new Promise<null>((r) => setTimeout(r, FIRST_TREE_MS, null))
      const seen = await Promise.race([firstTree(udid).catch(() => null), late])
      if (seen) return seen
      quick = await drv().size(udid)
      return quick ? { ...quick, orientation: 'portrait' } : firstTree(udid)
    }
    const [frame, tree, inputBlocked] = await Promise.all([
      drv().frame(udid),
      quick ? { ...quick, orientation: 'portrait' as const } : first(),
      drv().inputBlocked(udid)
    ])
    const prev = sessions.get(scope.threadId)
    if (prev && prev.udid === udid) {
      prev.lastUse = Date.now()
      if (prev.boot !== boot) prev.allowedOnce = false
      prev.boot = boot
      prev.inputBlocked = inputBlocked
      if (opts.allowedOnce) prev.allowedOnce = true
      changed(prev, true)
      return toPublic(prev)
    }
    if (prev) await release(prev)
    // Starting takes a while: the thread may have been deleted meanwhile
    assertThread(scope)
    const s: Session = {
      ...scope,
      udid,
      boot,
      name: d.name,
      runtime: d.runtime,
      family: d.family,
      screen: { width: tree.width, height: tree.height },
      orientation: tree.orientation,
      frame,
      openedAt: new Date().toISOString(),
      byAgent: !!opts.byAgent,
      allowedOnce: !!opts.allowedOnce,
      agentStep: null,
      agentTimer: null,
      agentBusy: 0,
      inputBlocked,
      elements: [],
      process: null,
      lastUse: Date.now(),
      viewers: prev?.viewers ?? new Map(),
      previews: new Set(),
      stream: null,
      config: null,
      recording: null
    }
    sessions.set(scope.threadId, s)
    if (s.viewers.size) startStream(s)
    changed(s, true)
    if (quick) void adjustScreen(s)
    return toPublic(s)
  }).finally(() => wanted.splice(wanted.indexOf(udid), 1))
}

const FIRST_TREE_MS = 20_000

/** Devices somebody is waiting for in the queue: the cleanup leaves them alone */
const wanted: string[] = []

function inQueue<T>(work: () => Promise<T>): Promise<T> {
  const job = attachQueue.then(work)
  attachQueue = job.catch(() => undefined)
  return job
}

/** Right after the start the run is visible at once, normally. Without it the device could never be shut down again. */
async function freshBootId(udid: string): Promise<string | null> {
  for (let i = 0; ; i++) {
    const boot = await drv().bootId(udid).catch(() => null)
    if (boot || i >= 9) return boot
    await new Promise((r) => setTimeout(r, 300))
  }
}

function assertThread(scope: SimScope): void {
  if (getRepo().getThread(scope.threadId)?.projectId !== scope.projectId) throw new SimError(t('This thread no longer exists.'))
}

/** Device list as soon as this device is neither starting nor shutting down. */
async function settled(udid: string): Promise<DriverDevice[]> {
  for (let i = 0; ; i++) {
    const list = await listDevices()
    const state = list.find((d) => d.udid === udid)?.state
    if (state !== 'booting' && state !== 'shutting-down') return list
    if (i >= 60) throw new SimError(t('The simulator is still starting or shutting down. Try again in a moment.'))
    await new Promise((r) => setTimeout(r, 1000))
  }
}

async function adjustScreen(s: Session): Promise<void> {
  const before = s.orientation
  const real = await firstTree(s.udid).catch(() => null)
  if (!real || sessions.get(s.threadId) !== s) return
  const same = real.width === s.screen.width && real.height === s.screen.height
  // Turned by hand in the meantime: that is newer than this reading
  const orientation = s.orientation === before ? real.orientation : s.orientation
  if (same && orientation === s.orientation) return
  s.screen = { width: real.width, height: real.height }
  s.orientation = orientation
  changed(s)
}

/** Right after the start the accessibility service needs a moment. */
async function firstTree(udid: string): Promise<UiTree['screen']> {
  for (let i = 0; ; i++) {
    try {
      return (await drv().tree(udid)).screen
    } catch (err) {
      if (i >= 12 || err instanceof MovingScreenError) throw err
      await new Promise((r) => setTimeout(r, 1000))
    }
  }
}

async function release(s: Session): Promise<void> {
  if (s.agentTimer) clearTimeout(s.agentTimer)
  s.stream?.stop()
  s.stream = null
  for (const end of [...s.previews]) end()
  drv().release(s.udid)
  if (sessions.get(s.threadId) === s) sessions.delete(s.threadId)
  // Last: closing the video file takes a moment, the device may already belong to somebody else by then
  const rec = s.recording
  s.recording = null
  await rec?.stop()
}

export async function detach(threadId: string): Promise<void> {
  const s = sessions.get(threadId)
  if (!s) return
  await release(s)
  changed(s, true)
}

/** Threads that were deleted or moved to another project give their device back. */
export function dropOrphans(): void {
  for (const s of [...sessions.values()]) if (getRepo().getThread(s.threadId)?.projectId !== s.projectId) void detach(s.threadId)
}

/** From the menu. Devices started elsewhere are never shut down by this app, only released. */
export function shutdown(udid: string): Promise<void> {
  return inQueue(async () => {
    const d = (await listDevices()).find((x) => x.udid === udid)
    if (!d || d.state === 'shutdown') return
    if (!isOwn(d)) throw new SimError(t('{device} was started outside {product}. Shut it down where it was started.', { device: d.name, product: PRODUCT_NAME }))
    const owner = threadOf(udid)
    const s = owner ? sessions.get(owner) : null
    if (owner) await detach(owner)
    await endRun(udid)
    if (s) changed(s, true)
  })
}

async function endRun(udid: string): Promise<void> {
  const boot = started.get(udid)
  if (!boot) return
  // The driver compares the run once more right before shutting down
  await drv().shutdown(udid, boot)
  started.delete(udid)
  saveStarted()
}

/** Shut down own devices that nobody has used for a while. Devices started elsewhere are only released. */
export async function reapIdle(now = Date.now()): Promise<void> {
  for (const s of [...sessions.values()]) if (now - s.lastUse > IDLE_MS && !s.recording && !s.agentBusy) await detach(s.threadId)
  for (const udid of [...releasedAt.keys()]) if (threadOf(udid) || !started.has(udid)) releasedAt.delete(udid)
  if (!started.size) return
  // In the queue of attach, and free devices are looked up again before each one: shutting down takes seconds
  await inQueue(async () => {
    await listDevices()
    for (const udid of [...started.keys()]) {
      if (threadOf(udid) || wanted.includes(udid)) continue
      const since = releasedAt.get(udid) ?? now
      releasedAt.set(udid, since)
      if (now - since < KEEP_MS) continue
      releasedAt.delete(udid)
      await endRun(udid).catch(() => undefined)
    }
  })
}
const releasedAt = new Map<string, number>()

/** App quits: only devices started here, without waiting. */
export function quit(): void {
  if (!driver) return
  for (const s of sessions.values()) {
    s.stream?.stop()
    void s.recording?.stop()
    driver.release(s.udid)
  }
  sessions.clear()
  try {
    driver.shutdownDetached([...started].map(([udid, boot]) => ({ udid, boot })))
    started.clear()
    saveStarted()
  } catch {
    /* Process list not readable or database already closed: the stored runs stay and are taken over at the next start */
  }
}

// ── Live picture ─────────────────────────────────────────────────────────────────────────────────────────────

function startStream(s: Session): void {
  s.stream?.stop()
  s.config = null
  let restarts = 0
  const open = () => {
    const begun = Date.now()
    // Throws when the helper program is missing, for example while it is being updated
    try {
      s.stream = connect(begun)
    } catch {
      void detach(s.threadId)
    }
  }
  const connect = (begun: number): StreamHandle =>
    drv().stream(
      s.udid,
      (tag, data) => {
        if (tag === SIM_TAG.config) s.config = Buffer.from(data)
        for (const v of s.viewers.values()) v.send(tag, data)
      },
      () => {
        s.stream = null
        if (Date.now() - begun > 30_000) restarts = 0
        if (sessions.get(s.threadId) !== s || !s.viewers.size) return
        if (restarts++ < 5) setTimeout(() => sessions.get(s.threadId) === s && s.viewers.size && !s.stream && open(), 700)
        // The device was shut down elsewhere: tell the tab instead of showing a frozen picture
        else void detach(s.threadId)
      }
    )
  open()
}

export function watch(threadId: string, key: object, viewer: Viewer): void {
  const s = need(threadId)
  s.viewers.set(key, viewer)
  if (!s.stream) return startStream(s)
  // Somebody is already watching: a decoder can only start with configuration + complete picture
  if (s.config) viewer.send(SIM_TAG.config, s.config)
  s.stream.keyframe()
}

export function unwatch(threadId: string, key: object): void {
  const s = sessions.get(threadId)
  if (!s?.viewers.delete(key) || s.viewers.size) return
  s.stream?.stop()
  s.stream = null
}

export function unwatchAll(key: object): void {
  for (const id of [...sessions.keys()]) unwatch(id, key)
}

export const keyframe = (threadId: string): void => void sessions.get(threadId)?.stream?.keyframe()

/** What the thread shows: changes with the device and with every restart of it */
export const runKey = (threadId: string): string | null => {
  const s = sessions.get(threadId)
  return s ? `${s.openedAt}|${s.boot}` : null
}

/** For the iPhone app, counts as use: the device must still be the run the thread shows, not one that was ended or restarted elsewhere. */
export async function shownRun(threadId: string): Promise<Session> {
  const s = need(threadId)
  const boot = await drv().bootId(s.udid)
  if (sessions.get(threadId) !== s) throw new SimError(t('No simulator is open in this thread.'))
  if (!boot) throw new SimError(t('{device} is not running anymore. Open it again.', { device: s.name }))
  if (boot !== s.boot) throw new SimError(t('{device} was started outside {product}. Open it in this thread on the Mac first.', { device: s.name, product: PRODUCT_NAME }))
  return s
}

/** Pictures for the iPhone app. onEnd comes once: device released, shut down or stream broken. */
export async function preview(threadId: string, onImage: (jpg: Buffer) => void, onEnd: () => void): Promise<() => void> {
  const s = await shownRun(threadId)
  let handle: StreamHandle | null = null
  const stop = () => {
    s.previews.delete(end)
    handle?.stop()
  }
  const end = () => {
    if (!s.previews.has(end)) return
    stop()
    onEnd()
  }
  s.previews.add(end)
  try {
    handle = drv().preview(s.udid, onImage, end)
  } catch (err) {
    s.previews.delete(end)
    throw err
  }
  return stop
}

// ── The user operates the device directly ────────────────────────────────────────────────────────────────────

export async function userInput(threadId: string, input: SimInput): Promise<void> {
  const s = need(threadId)
  await drv().input(s.udid, s.screen, input)
}

export async function paste(threadId: string, text: string): Promise<void> {
  if (text) await drv().paste(need(threadId).udid, text.slice(0, 20_000))
}

export async function rotate(threadId: string, orientation: SimOrientation): Promise<void> {
  const s = need(threadId)
  await drv().rotate(s.udid, orientation)
  s.orientation = orientation
  changed(s)
}

export async function appearance(threadId: string, mode: 'light' | 'dark'): Promise<void> {
  await drv().appearance(need(threadId).udid, mode === 'dark' ? 'dark' : 'light')
}

export async function repairInput(threadId: string): Promise<void> {
  const s = need(threadId)
  await drv().repairInput(s.udid)
  s.inputBlocked = await drv().inputBlocked(s.udid)
  changed(s)
}

export async function elementAt(threadId: string, x: number, y: number): Promise<SimElementInfo | null> {
  const s = need(threadId)
  const { root, screen } = await drv().tree(s.udid)
  const e = elementAtPoint(listElements(root, screen), x, y)
  return e ? { role: e.role, label: e.label, value: e.value, identifier: e.identifier, frame: e.frame } : null
}

export async function photo(threadId: string, format: 'png' | 'jpg' = 'png'): Promise<{ data: Buffer; device: string }> {
  const s = need(threadId)
  return { data: await drv().screenshot(s.udid, { format }), device: s.name }
}

export async function startRecording(threadId: string, path: string): Promise<void> {
  const s = need(threadId)
  if (s.recording) return
  s.recording = { path, ...drv().record(s.udid, path) }
  changed(s)
}

export async function stopRecording(threadId: string): Promise<string | null> {
  const s = need(threadId)
  const r = s.recording
  if (!r) return null
  s.recording = null
  await r.stop()
  changed(s)
  return existsSync(r.path) && statSync(r.path).size > 0 ? r.path : null
}

export const deviceName = (threadId: string): string => need(threadId).name

export function revoke(projectId: string, udid: string): void {
  deleteSimGrant(projectId, udid)
  for (const s of sessions.values()) if (s.projectId === projectId && s.udid === udid) s.allowedOnce = false
}

// ── Tools of the agent ───────────────────────────────────────────────────────────────────────────────────────

/** Decision card: once per device and project, none if simulators are allowed. Devices started outside this app are asked for every time. */
async function ensureDevice(scope: SimScope, d: DriverDevice, signal?: AbortSignal): Promise<boolean> {
  const own = sessions.get(scope.threadId)
  if (own?.udid === d.udid && own.allowedOnce && own.boot === d.boot) return false
  // Also when the user has opened it in the tab: looking at it is not a permission for the agent
  const foreign = d.state !== 'shutdown' && !isOwn(d)
  if (!foreign && simAllowed(scope.projectId, d.udid)) return false
  const key = `${scope.threadId}|${d.udid}|${d.boot}`
  let once = false
  let p = pendingAsks.get(key)
  if (!p) {
    const vars = { title: getRepo().getThread(scope.threadId)?.title ?? '', device: `${d.name} (${d.runtime})`, product: PRODUCT_NAME }
    const note = t('Screenshots and texts from the screen go to the provider of the model you chose and stay in the history of the thread.')
    const question = foreign
      ? t('Thread “{title}” wants to operate the simulator {device}. It was started outside {product} and may show something you are working on.', vars)
      : t('Thread “{title}” wants to operate the simulator {device}.', vars)
    const card: PermissionCardView = {
      title: t('Operate simulator {device}', vars),
      note: foreign ? `${t('It was started outside {product} and may show something you are working on.', vars)}\n\n${note}` : note
    }
    const [allowOnce, always, everywhere, deny] = [t('Allow once'), t('Always allow for this project'), t('Always allow for all projects'), t('Deny')]
    const everywhereHint = t('All simulators and emulators, except those started outside {product}. For all projects without their own choice, can be changed under Settings → Permissions.', vars)
    p = (async () => {
      const r = await requestDecisionAndWait(
        // simulatorForeign: a later change of the permissions never answers the card of a device started outside the app
        { projectId: scope.projectId, threadId: scope.threadId, kind: 'permission', question: `${question}\n\n${note}`, options: foreign ? [allowOnce, deny] : [allowOnce, always, { label: everywhere, description: everywhereHint }, deny], meta: { simulator: d.udid, simulatorForeign: foreign, card } },
        signal
      )
      // r.label: label of the chosen option or the free text; anything else counts as a denial
      const choice = r.label === allowOnce ? 'once' : !foreign && r.label === always ? 'always' : !foreign && r.label === everywhere ? 'everywhere' : 'deny'
      if (choice === 'deny') throw new SimError(`The user denied the simulator ${d.name}. Do not retry unless they ask for it.`)
      if (choice === 'always') addSimGrant(scope.projectId, d.udid, `${d.name} · ${d.runtime}`, `thread:${scope.threadId}`)
      else if (choice === 'everywhere') {
        rememberAllSimulators(scope.projectId)
        // Other threads may be waiting for the same kind of answer
        recheckOpenPermissionCards()
      } else once = foreign || !simAllowed(scope.projectId, d.udid)
    })().finally(() => pendingAsks.delete(key))
    pendingAsks.set(key, p)
    await p
    // The network may have been denied while the card was open
    assertAllowedHere(scope)
    return once
  }
  await p
  assertAllowedHere(scope)
  return foreign || !simAllowed(scope.projectId, d.udid)
}

/** Is the cursor in a password field? */
function secureFocus({ tree, list }: { tree: UiTree; list: UiElement[] }): boolean {
  const walk = (n: UiTree['root']): boolean => (!!n.focused && isSecure(n)) || (n.children ?? []).some(walk)
  return !!tree.secretFocus || list.some((e) => e.secure && e.focused) || walk(tree.root)
}

/** Could the on-screen keyboard be here? It is not in the element tree, so the whole lower half counts, and everything in landscape. */
export const keyboardArea = (p: { y: number }, screen: { height: number; orientation: SimOrientation }): boolean => screen.orientation !== 'portrait' || p.y > screen.height / 2

/** The screen, or null if its elements cannot be read but the device says for certain that the cursor is in no password field. */
async function screenOrFocus(s: Session): Promise<{ tree: UiTree; list: UiElement[] } | null> {
  try {
    return await readScreen(s)
  } catch (err) {
    if (!(err instanceof MovingScreenError)) throw err
    const secret = await drv().secretFocus?.(s.udid).catch(() => null)
    on(s)
    if (secret === false) return null
    throw secret ? new SimError(`The cursor is in a password field. ${PRODUCT_NAME} types no passwords. Ask the user to enter it in the simulator themselves and to continue from there.`) : err
  }
}

/**
 * With the cursor in a password field the on-screen keyboard is off limits as well: only described elements in the upper half may
 * be touched then, no matter whether the agent names a point or an element (the keyboard may cover it).
 */
async function assertNoSecretKey(s: Session, points: { x: number; y: number }[], screen?: { tree: UiTree; list: UiElement[] }): Promise<void> {
  const now = screen ?? (await screenOrFocus(s))
  if (!now || !secureFocus(now)) return
  const ok = (p: { x: number; y: number }) => {
    const el = elementAtPoint(now.list, p.x, p.y)
    return !!el && !/key/.test(el.role) && !keyboardArea(p, now.tree.screen)
  }
  if (!points.every(ok)) throw new SimError(`The cursor is in a password field, the on-screen keyboard may be here. ${PRODUCT_NAME} types no passwords. Ask the user to enter it in the simulator themselves and to continue from there.`)
}

function pickDevice(all: DriverDevice[], wanted: string | undefined, platform: SimPlatform | undefined, threadId: string, setup: SimSetup): DriverDevice {
  const own = sessions.get(threadId)
  const list = platform ? all.filter((d) => simPlatform(d.udid) === platform) : all
  if (!wanted) {
    const cur = own && list.find((d) => d.udid === own.udid)
    if (cur) return cur
    // Without a stated platform an iPhone, unless only Android is set up here
    const p = platform ?? (list.some((d) => d.family === 'iphone') && (iosReady(setup) || !androidReady(setup)) ? 'ios' : 'android')
    const those = list.filter((d) => simPlatform(d.udid) === p)
    // Never take a running device by itself: it belongs to somebody else
    const free = those.find((d) => d.state === 'booted' && isOwn(d) && !threadOf(d.udid)) ?? those.find((d) => d.state === 'shutdown' && (d.family === 'iphone' || d.family === 'android'))
    if (!free) throw new SimError(`No free ${p === 'ios' ? 'iPhone simulator' : 'Android emulator'}. Use sim_devices and name one, or ask the user.`)
    return free
  }
  const w = wanted.trim().toLowerCase()
  const hits = list.filter((d) => d.udid.toLowerCase() === w || d.name.toLowerCase() === w)
  if (hits.length === 1) return hits[0]
  if (hits.length > 1) throw new SimError(`Several simulators are called "${wanted}". Use the id from sim_devices.`)
  throw new SimError(`There is no simulator "${wanted}". sim_devices lists them.`)
}

/**
 * One step of the agent: checks project permissions and the device permission again on every call, and shows the hint until the
 * step has ended.
 */
async function agentStep<T>(scope: SimScope, step: string, signal: AbortSignal | undefined, work: (s: Session, run: string) => Promise<T>): Promise<T> {
  assertAllowedHere(scope)
  if (!sessions.has(scope.threadId)) throw new SimError('No simulator open in this thread. Call sim_open first.')
  const s = need(scope.threadId)
  const boot = await drv().bootId(s.udid)
  on(s)
  if (!boot) throw new SimError('The simulator is no longer running. Call sim_open to start it again.')
  // Restarted elsewhere: what was allowed for the previous run does not count for this one
  const allowed = boot === s.boot && s.allowedOnce
  if (!allowed && !(isOwn({ udid: s.udid, boot }) && simAllowed(scope.projectId, s.udid))) {
    // Opened by the user in the tab, started elsewhere, or the permission was revoked: ask
    const d = (await listDevices()).find((x) => x.udid === s.udid)
    if (!d) throw new SimError('The simulator no longer exists.')
    const once = await ensureDevice(scope, d, signal)
    if (d.boot !== boot) throw restarted()
    await sameRun(s, boot)
    // Only now: until the user has answered, a parallel step must not take the new run for the known one
    s.allowedOnce = once || (s.boot === boot && s.allowedOnce)
    s.boot = boot
  }
  s.agentBusy++
  hint(s, step)
  try {
    return await work(s, boot)
  } finally {
    s.agentBusy--
    s.lastUse = Date.now()
    hintEnds(s)
  }
}

/** Driver for a session that is still current. A step may have waited for a card while the user switched the device. */
function on(s: Session): SimulatorDriver {
  if (sessions.get(s.threadId) !== s) throw new SimError('The simulator of this thread was closed or changed in the meantime, nothing more was done. Call sim_snapshot or sim_open.')
  return drv()
}

/** After waiting for the user: still the same session and the same run of the device? */
const restarted = () => new SimError('The simulator was restarted or shut down in the meantime, nothing more was done. Call sim_open.')
async function sameRun(s: Session, run: string): Promise<void> {
  const now = await on(s).bootId(s.udid)
  on(s)
  if (now !== run) throw restarted()
}

function hint(s: Session, step: string): void {
  s.agentStep = step
  if (s.agentTimer) clearTimeout(s.agentTimer)
  s.agentTimer = null
  changed(s)
}

function hintEnds(s: Session): void {
  if (s.agentBusy || sessions.get(s.threadId) !== s) return
  if (s.agentTimer) clearTimeout(s.agentTimer)
  s.agentTimer = setTimeout(() => {
    s.agentStep = null
    s.agentTimer = null
    if (sessions.get(s.threadId) === s) changed(s)
  }, AGENT_HINT_MS)
  s.agentTimer.unref?.()
}

const record = (s: Session, step: SimStep) => recordSimActivity(s, s.name, step)
const isAndroid = (d: { udid: string }) => simPlatform(d.udid) === 'android'
const quoted = (x: string) => t('“{text}”', { text: x.length > 60 ? x.slice(0, 59) + '…' : x })

export async function agentDevices(scope: SimScope): Promise<string> {
  assertAllowedHere(scope)
  const s = await setup()
  const notes: string[] = []
  const missing = (what: string, list: (string | false)[]) => notes.push(`${what} not set up. Missing: ${list.filter(Boolean).join('; ')}. Tell the user if they need it; do not install anything without asking.`)
  if (s.ios.supported && !iosReady(s)) missing('iPhone simulator', [!s.ios.xcode && 'Xcode with command line tools', s.ios.xcode && !s.ios.runtime && 'an iOS simulator runtime (Xcode › Settings › Components)', !s.ios.helper && 'the helper program: brew install baguette'])
  if (!androidReady(s)) missing('Android emulator', s.android.sdk ? [!s.android.adb && 'SDK Platform-Tools', !s.android.emulator && 'Android Emulator (Android Studio › SDK Manager)', !s.android.device && 'a virtual phone (Android Studio › Device Manager)'] : ['the Android SDK (Android Studio)'])
  if (!iosReady(s) && !androidReady(s)) return notes.join('\n')
  const lines = (await devices()).map((d) => {
    const who = d.threadId === scope.threadId ? 'open in this thread' : d.threadId ? 'used by another thread' : d.state === 'booted' && !d.startedHere ? 'running, started outside the app (the user has to agree)' : d.state
    return `- ${d.name} · ${d.runtime} · ${who} · ${d.udid}`
  })
  return [...(lines.length ? lines : ['No simulators. The user can create one in Xcode (Window › Devices and Simulators) or in Android Studio (Device Manager).']), ...notes].join('\n')
}

export async function agentOpen(scope: SimScope, wanted: string | undefined, signal?: AbortSignal, platform?: SimPlatform): Promise<string> {
  assertAllowedHere(scope)
  const d = pickDevice(await listDevices(), wanted, platform, scope.threadId, await setup())
  const before = sessions.get(scope.threadId)
  const once = await ensureDevice(scope, d, signal)
  if (before && sessions.get(scope.threadId) === before) hint(before, t('Opens the simulator'))
  const pub = await attach(scope, d.udid, { byAgent: true, allowedOnce: once, foreignBoot: d.boot, replaces: before?.udid }).finally(() => before && hintEnds(before))
  const s = need(scope.threadId)
  hint(s, t('Opens the simulator'))
  hintEnds(s)
  record(s, { action: 'open' })
  return `Opened: ${d.name} (${d.runtime}), ${pub.screen.width}×${pub.screen.height} points. The user sees it next to the chat.${pub.inputBlocked ? '\nWarning: Xcode Device Hub currently swallows input on this device. The user can fix it in the simulator tab (Device › Repair input).' : ''}\nNext: sim_run with a built ${isAndroid(d) ? '.apk' : '.app'}, or sim_snapshot to see what is on the screen.`
}

async function projectPermission(s: Session, run: string, tool: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<void> {
  const r = await requestPermission({ projectId: s.projectId, threadId: s.threadId }, tool, input, signal)
  if (r.behavior === 'deny') throw new SimError(r.message)
  await sameRun(s, run)
}

export async function agentRun(scope: SimScope, appPath: string, signal?: AbortSignal): Promise<string> {
  return agentStep(scope, t('Starts the app'), signal, async (s, run) => {
    const thread = getRepo().getThread(scope.threadId)
    const base = thread?.worktreePath ?? getRepo().getProject(scope.projectId)?.path ?? '/'
    const wanted = isAbsolute(appPath) ? appPath : resolve(base, appPath)
    if (isAndroid(s)) {
      if (!existsSync(wanted) || !statSync(wanted).isFile() || !/\.apk$/i.test(wanted)) throw new SimError(`${wanted} is not a built Android app (one .apk file; .aab and split APKs cannot be installed directly). Build it first, e.g. ./gradlew assembleDebug.`)
    } else if (!existsSync(wanted) || !statSync(wanted).isDirectory() || !/\.app\/?$/.test(wanted)) throw new SimError(`${wanted} is not a built app (.app folder). Build it for the simulator first, e.g. xcodebuild -sdk iphonesimulator.`)
    // The real path goes onto the card and into the command: a link cannot be swapped to another app in between
    const path = realpathSync(wanted)
    const info = await on(s).appInfo(path)
    if (!info.simulator) throw new SimError('This app was built for a real iPhone. Build it with -sdk iphonesimulator.')
    await projectPermission(s, run, 'Bash', { command: isAndroid(s) ? `adb -s ${shq(s.name)} install -r -t ${shq(path)}` : `xcrun simctl install ${s.udid} ${shq(path)}` }, signal)
    await on(s).install(s.udid, path)
    await sameRun(s, run)
    await on(s).launch(s.udid, info.bundleId)
    s.process = info.executable || null
    record(s, { action: 'run', detail: info.name })
    return `Installed and started: ${info.name} (${info.bundleId}). Use sim_snapshot or sim_screenshot to see the result, sim_logs for its log.`
  })
}

export async function agentOpenUrl(scope: SimScope, url: string, signal?: AbortSignal): Promise<string> {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    throw new SimError('This is not a complete address (e.g. https://example.com or myapp://path).')
  }
  if (u.protocol === 'file:') throw new SimError('file: addresses are not opened.')
  return agentStep(scope, t('Opens an address'), signal, async (s, run) => {
    const web = u.protocol === 'http:' || u.protocol === 'https:'
    if (web) await projectPermission(s, run, 'WebFetch', { url: u.href }, signal)
    else await projectPermission(s, run, 'Bash', { command: isAndroid(s) ? `adb -s ${shq(s.name)} shell am start -a android.intent.action.VIEW -d ${shq(u.href)}` : `xcrun simctl openurl ${s.udid} ${shq(u.href)}` }, signal)
    await on(s).openUrl(s.udid, u.href)
    record(s, { action: 'url', detail: u.href.slice(0, 80) })
    return `Opened: ${u.href}`
  })
}

async function readScreen(s: Session): Promise<{ tree: UiTree; list: UiElement[] }> {
  const tree = await on(s).tree(s.udid)
  on(s)
  const list = listElements(tree.root, tree.screen)
  // A foldable was opened or closed
  if (tree.screen.width !== s.screen.width || tree.screen.height !== s.screen.height) {
    s.screen = { width: tree.screen.width, height: tree.screen.height }
    changed(s)
  }
  if (tree.screen.orientation !== s.orientation) {
    s.orientation = tree.screen.orientation
    changed(s)
  }
  return { tree, list }
}

export async function agentSnapshot(scope: SimScope, signal?: AbortSignal): Promise<string> {
  return agentStep(scope, t('Reads the screen'), signal, async (s) => {
    const { tree, list } = await readScreen(s)
    s.elements = list
    record(s, { action: 'snapshot' })
    return formatElements(tree.root.label ?? '', tree.screen, list)
  })
}

export interface Target {
  ref?: string
  label?: string
  x?: number
  y?: number
}

const same = (a: UiElement, b: UiElement) => a.role === b.role && a.label === b.label && a.identifier === b.identifier

/**
 * Where to tap. Refs are looked up again on the current screen: if the element has moved, its new place counts;
 * if it is gone, nothing is tapped.
 */
async function locate(s: Session, target: Target): Promise<{ point: { x: number; y: number }; name: string; element: UiElement | null; screen?: { tree: UiTree; list: UiElement[] } }> {
  if (target.ref || target.label) {
    const old = target.ref ? s.elements.find((e) => e.ref === target.ref) : null
    if (target.ref && !old) throw new SimError(`Element ${target.ref} is unknown. Call sim_snapshot again.`)
    const screen = await readScreen(s)
    const { list } = screen
    let hits: UiElement[]
    if (old) {
      const all = list.filter((e) => same(e, old))
      const dist = (e: UiElement) => Math.hypot(e.frame.x - old.frame.x, e.frame.y - old.frame.y)
      hits = all.sort((a, b) => dist(a) - dist(b)).slice(0, 1)
    } else {
      const w = target.label!.trim().toLowerCase()
      hits = list.filter((e) => e.label.toLowerCase() === w || e.identifier.toLowerCase() === w)
      const active = hits.filter((e) => /button|field|cell|link|switch|tab/.test(e.role))
      if (hits.length > 1 && active.length === 1) hits = active
    }
    if (!hits.length) throw new SimError(`${old ? `Element ${target.ref} ("${old.label}")` : `"${target.label}"`} is not on the screen (anymore). Call sim_snapshot again.`)
    // This message names refs of the current screen
    if (hits.length > 1) s.elements = list
    if (hits.length > 1) throw new SimError(`"${target.label}" exists ${hits.length} times: ${hits.map((h) => h.ref).join(', ')}. Use one of these refs; refs from an earlier sim_snapshot no longer count.`)
    const e = hits[0]
    if (!e.enabled) throw new SimError(`"${e.label || e.ref}" is disabled.`)
    return { point: tapPoint(e.frame, s.screen), name: e.label || e.identifier || e.role, element: e, screen }
  }
  const { x, y } = target
  if (typeof x !== 'number' || typeof y !== 'number') throw new SimError('Give a ref from sim_snapshot, a label, or x and y in points.')
  if (x < 0 || y < 0 || x > s.screen.width || y > s.screen.height) throw new SimError(`Outside the screen (${s.screen.width}×${s.screen.height} points).`)
  return { point: { x, y }, name: `${Math.round(x)}, ${Math.round(y)}`, element: null }
}

export async function agentTap(scope: SimScope, target: Target & { seconds?: number }, signal?: AbortSignal): Promise<string> {
  return agentStep(scope, t('Taps'), signal, async (s) => {
    const { point, name, screen } = await locate(s, target)
    await assertNoSecretKey(s, [point], screen)
    hint(s, t('Taps {target}', { target: quoted(name) }))
    await on(s).input(s.udid, s.screen, { type: 'tap', ...point, seconds: target.seconds })
    record(s, { action: 'tap', detail: quoted(name) })
    return `Sent a tap to "${name}" at ${point.x}, ${point.y}. Check the effect with sim_snapshot or sim_screenshot.`
  })
}

export type SwipeDirection = 'up' | 'down' | 'left' | 'right'

/** Finger movement for "swipe up" etc.: in the middle of the area, clear of the edges (these are system gestures). */
export function swipePath(screen: { width: number; height: number }, dir: SwipeDirection, area = { x: 0, y: 0, ...screen }): { x: number; y: number; x2: number; y2: number } {
  const cx = area.x + area.width / 2
  const cy = area.y + area.height / 2
  const dx = area.width * 0.3
  const dy = area.height * 0.25
  const p = { up: { x: cx, y: cy + dy, x2: cx, y2: cy - dy }, down: { x: cx, y: cy - dy, x2: cx, y2: cy + dy }, left: { x: cx + dx, y: cy, x2: cx - dx, y2: cy }, right: { x: cx - dx, y: cy, x2: cx + dx, y2: cy } }[dir]
  return { x: Math.round(p.x), y: Math.round(p.y), x2: Math.round(p.x2), y2: Math.round(p.y2) }
}

export async function agentSwipe(scope: SimScope, a: { direction?: SwipeDirection; ref?: string; from?: { x: number; y: number }; to?: { x: number; y: number }; seconds?: number }, signal?: AbortSignal): Promise<string> {
  return agentStep(scope, t('Swipes'), signal, async (s) => {
    let path: { x: number; y: number; x2: number; y2: number }
    if (a.from && a.to) {
      const inside = (p: { x: number; y: number }) => p.x >= 0 && p.y >= 0 && p.x <= s.screen.width && p.y <= s.screen.height
      if (!inside(a.from) || !inside(a.to)) throw new SimError(`Outside the screen (${s.screen.width}×${s.screen.height} points).`)
      path = { x: a.from.x, y: a.from.y, x2: a.to.x, y2: a.to.y }
      await assertNoSecretKey(s, [a.from, a.to])
    } else {
      if (!a.direction) throw new SimError('Give a direction, or from and to.')
      const at = a.ref ? await locate(s, { ref: a.ref }) : null
      path = swipePath(s.screen, a.direction, at?.element?.frame)
      // Without a ref the path is fixed in the middle of the screen and cannot be aimed at a key
      if (at) await assertNoSecretKey(s, [path, { x: path.x2, y: path.y2 }], at.screen)
    }
    await on(s).input(s.udid, s.screen, { type: 'swipe', ...path, seconds: Math.min(3, Math.max(0.1, a.seconds ?? 0.3)) })
    record(s, { action: 'swipe', detail: a.direction })
    return `Swiped from ${path.x}, ${path.y} to ${path.x2}, ${path.y2}.`
  })
}

export async function agentType(scope: SimScope, a: { text: string; ref?: string; replace?: boolean; submit?: boolean }, signal?: AbortSignal): Promise<string> {
  return agentStep(scope, t('Types text'), signal, async (s) => {
    if (a.ref) {
      const { point, element, screen } = await locate(s, { ref: a.ref })
      if (element?.secure) throw new SimError(`This is a password field. ${PRODUCT_NAME} never types there. Ask the user to enter it in the simulator themselves.`)
      await assertNoSecretKey(s, [point], screen)
      await on(s).input(s.udid, s.screen, { type: 'tap', ...point })
      await new Promise((r) => setTimeout(r, 600))
    }
    // Check right before typing: the focus may have moved to a password field
    const now = await screenOrFocus(s)
    if (now && secureFocus(now)) throw new SimError(`The focus is on a password field. ${PRODUCT_NAME} never types there. Ask the user to enter it in the simulator themselves.`)
    if (a.replace) await on(s).input(s.udid, s.screen, { type: 'key', code: 'KeyA', modifiers: ['command'] })
    await on(s).paste(s.udid, a.text)
    if (a.submit) {
      await new Promise((r) => setTimeout(r, 300))
      await on(s).input(s.udid, s.screen, { type: 'key', code: 'Enter', modifiers: [] })
    }
    record(s, { action: 'type', detail: quoted(a.text) })
    return `Typed${a.submit ? ' and pressed Enter' : ''}. Check with sim_snapshot whether the field shows the text.`
  })
}

export async function agentButton(scope: SimScope, name: string, signal?: AbortSignal): Promise<string> {
  return agentStep(scope, t('Presses a button'), signal, async (s) => {
    if (name === 'back' && !isAndroid(s)) throw new SimError('An iPhone has no back button: tap the one of the app, or swipe from the left edge (sim_swipe from x 1).')
    if (name === 'action' && isAndroid(s)) throw new SimError('This device has no action button.')
    await on(s).input(s.udid, s.screen, { type: 'button', name })
    record(s, { action: 'button', detail: name })
    return `Pressed: ${name}`
  })
}

export async function agentScreenshot(scope: SimScope, signal?: AbortSignal): Promise<{ jpg: string; text: string }> {
  return agentStep(scope, t('Takes a screenshot'), signal, async (s) => {
    // About one image point per device point, so coordinates can be used for sim_tap as they are
    const jpg = await on(s).screenshot(s.udid, { points: s.screen, format: 'jpg' })
    const base64 = jpg.toString('base64')
    record(s, { action: 'screenshot', ...(jpg.length < 200_000 ? { thumbnail: `data:image/jpeg;base64,${base64}` } : {}) })
    return { jpg: base64, text: `Screenshot of ${s.name}, screen ${s.screen.width}×${s.screen.height} points${s.orientation === 'portrait' ? '' : ` (${s.orientation}; picture and coordinates stay in portrait axes)`}.` }
  })
}

export async function agentLogs(scope: SimScope, a: { seconds?: number; contains?: string }, signal?: AbortSignal): Promise<string> {
  return agentStep(scope, t('Reads the log'), signal, async (s) => {
    const seconds = Math.min(600, Math.max(5, Math.round(a.seconds ?? 60)))
    let lines = (await on(s).logs(s.udid, { process: s.process, seconds })).split('\n').filter((l) => l.trim() && !/^(Timestamp|Filtering the log data)/.test(l))
    if (a.contains) lines = lines.filter((l) => l.toLowerCase().includes(a.contains!.toLowerCase()))
    record(s, { action: 'logs' })
    const shown = lines.slice(-200).map((l) => (l.length > 400 ? l.slice(0, 400) + '…' : l))
    const head = s.process ? `Log of ${s.process}, last ${seconds} s` : `Errors on the device, last ${seconds} s (no app started with sim_run yet)`
    return `${head}, ${lines.length} lines${lines.length > shown.length ? `, showing the last ${shown.length}` : ''}:\n${shown.join('\n') || '(empty)'}`
  })
}

export async function agentClose(scope: SimScope): Promise<string> {
  const s = sessions.get(scope.threadId)
  if (!s) return 'No simulator was open in this thread.'
  record(s, { action: 'close' })
  await detach(scope.threadId)
  return isOwn(s) ? 'Released. The app shuts the device down after a few minutes without use.' : 'Released. The device keeps running because it was started outside the app.'
}

/** Only for tests */
export function resetForTest(): void {
  sessions.clear()
  started.clear()
  releasedAt.clear()
  pendingAsks.clear()
  attachQueue = Promise.resolve()
}
