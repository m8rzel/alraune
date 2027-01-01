// Device handoff service (contract: startHandoff, getHandoffStatus). Wires the testable flow
// (runner.ts) to the global context, thread manager, Tailscale and the UI.
import { cpus, freemem, homedir, loadavg, totalmem } from 'node:os'
import { app } from 'electron'
import type { HandoffStatus } from '@shared/ipc'
import { INBOX_PROJECT_ID, type Device } from '@shared/types'
import { addUiSink, emitToWindows, emitUi } from '../bus'
import { localHandler, setPeerRoute } from '../ipc/handle'
import { getCtx } from '../context'
import { chosenProjectsDir } from '../projects/default-dir'
import { discardWarmRuns, resumeThread, runningThreadIds, stopThread } from '../threads/manager'
import { recheckHarnesses } from '../harness/registry'
import { createPeerPins, isListedHere } from './peer-pins'
import { createPeerHub, peers, setPeers } from './peers'
import { startPeerServer, type PeerServer } from './peer-server'
import { createRemoteBridge, type RemoteBridge, type RemoteStatus } from './remote'
import { openMedia, phoneMediaPath } from '../threads/media'
import { resumeAfterHandoff } from './resume'
import { performHandoff } from './runner'
import { readStatus, refreshDevices, tailscaleVerifier } from './tailscale'
import { fetchHello, peerUrl, requestReturn } from './transfer'
import { DEFAULT_EXCLUDE_DIRS, peerPort } from './types'
import { PRODUCT_NAME } from '@shared/brand'
import { readArtifactForRemote } from '../artifact-protocol'
import { remoteRuntimeCall, remoteRuntimeOpen } from '../runtime/broker'
import { createSimulatorRemote } from '../simulator/remote'
import { downloadFileName, writeDownload } from '../hub/download'
import { getHubArtifact } from '../hub/library'
import { createArtifactShare } from './artifact-share'
import { t } from '@shared/i18n'

const statuses = new Map<string, HandoffStatus>()
/** How long the other device may take after a return request until its offer arrives. */
const RETURN_START_TIMEOUT_MS = 120_000
const active = new Set<string>()
let server: PeerServer | null = null
let remote: RemoteBridge | null = null
let devicesHint: string | null = null
let timer: NodeJS.Timeout | null = null
let peerTimer: NodeJS.Timeout | null = null
let ensuring = false
/** Last reported reason why the peer server doesn't start (logged again only on change). */
let lastPeerWarning: string | null = null
/** How often it is checked whether the peer server matches the current Tailscale address. */
const PEER_RECHECK_MS = 20_000

/** role: 'receive' = this device receives (also after its own return request) – the UI reports end/error globally. */
function setStatus(s: HandoffStatus, role: 'send' | 'receive' = 'send'): void {
  statuses.set(s.projectId, s)
  emitUi({ type: 'handoff.progress', projectId: s.projectId, phase: s.phase, percent: s.percent, detail: s.detail ?? undefined, role })
}

/** Excluded folders: setting `handoff.excludeDirs`, otherwise the default list. */
function excludeDirs(): string[] {
  return getCtx().repo.getSetting<string[]>('handoff.excludeDirs', DEFAULT_EXCLUDE_DIRS)
}

/**
 * opts.threadIds: with projectId = "Ohne Projekt", the chats that move. With a real project, these chats
 * without a project additionally move along ("Take everything") – first the project, then the chats.
 */
export async function startHandoff(projectId: string, deviceId: string, opts: { threadIds?: string[] } = {}): Promise<void> {
  if (projectId !== INBOX_PROJECT_ID && opts.threadIds?.length) {
    await startHandoff(projectId, deviceId)
    await startHandoff(INBOX_PROJECT_ID, deviceId, { threadIds: opts.threadIds })
    return
  }
  const { repo, dataDir, deviceName } = getCtx()
  if (active.has(projectId)) throw new Error(projectId === INBOX_PROJECT_ID ? t('A device handoff is already running for chats without a project') : t('A device handoff is already running for this project'))
  let device = repo.listDevices().find((d) => d.id === deviceId)
  if (!device || !device.leitstandRunning) {
    await refreshDeviceList()
    device = repo.listDevices().find((d) => d.id === deviceId)
  }
  if (!device) throw new Error(t('Unknown device', undefined, 'handoff'))
  if (device.isSelf) throw new Error(t('That’s this device'))
  if (!device.online || !device.tailscaleIp) throw new Error(t("{device} isn’t reachable right now", { device: device.name }))
  const baseUrl = peerUrl(device.tailscaleIp, peerPort())
  await fetchHello(baseUrl, { timeoutMs: 4000 }).catch(async () => {
    // Refresh the device list immediately, otherwise the selection keeps showing "Leitstand running" until the next tick
    await refreshDeviceList().catch(() => undefined)
    throw new Error(t('{product} isn’t running on {device} (or port {port} isn’t reachable)', { product: PRODUCT_NAME, device: device.name, port: peerPort() }))
  })
  active.add(projectId)
  try {
    await performHandoff(
      {
        repo,
        dataDir,
        home: homedir(),
        deviceName,
        excludeDirs: excludeDirs(),
        threads: { running: runningThreadIds, stop: stopThread, resume: resumeThread },
        onStatus: setStatus
      },
      projectId,
      { baseUrl, name: device.name },
      projectId === INBOX_PROJECT_ID ? { threadIds: opts.threadIds ?? [] } : {}
    )
    // Now running over there: prewarmed processes here (coordinator, threads) would have a stale session state when bringing it back
    if (projectId === INBOX_PROJECT_ID) for (const id of opts.threadIds ?? []) void discardWarmRuns(id)
    else {
      void discardWarmRuns(`coordinator:${projectId}`)
      for (const t of repo.listThreads(projectId)) void discardWarmRuns(t.id)
    }
  } finally {
    active.delete(projectId)
    emitUi({ type: 'project.updated', projectId })
    emitUi({ type: 'projects.changed' })
    // Chats without a project: the open chat view needs its own notification (lock, banner, input field)
    if (projectId === INBOX_PROJECT_ID) for (const id of opts.threadIds ?? []) emitUi({ type: 'thread.updated', projectId, threadId: id })
  }
}

export function getHandoffStatus(projectId: string): HandoffStatus {
  return statuses.get(projectId) ?? { projectId, phase: 'idle', percent: 0, targetDevice: null, detail: null }
}

/** Bring a locked project back from the device it is currently running on (same path in reverse). */
export async function reclaimProject(projectId: string): Promise<void> {
  const { repo } = getCtx()
  const project = repo.getProject(projectId)
  if (!project) throw new Error(t('Project not found'))
  if (!project.lockedByDevice) throw new Error(t('Project isn’t locked. It’s already running here'))
  await refreshDeviceList()
  const device = repo.listDevices().find((d) => !d.isSelf && d.name === project.lockedByDevice)
  if (!device?.online || !device.tailscaleIp) throw new Error(t("{device} isn’t reachable right now", { device: project.lockedByDevice }))
  await requestReturn(peerUrl(device.tailscaleIp, peerPort()), projectId, { timeoutMs: 10_000 })
  awaitReturn(projectId, device.name)
}

/** Continue a project here that belongs to another computer: the same request, only that nothing of it is here yet. */
export async function bringHere(projectId: string): Promise<void> {
  if (getCtx().repo.getProject(projectId)?.lockedByDevice) return reclaimProject(projectId)
  const there = peers()?.whereIs(projectId)
  if (!there) throw new Error(t('Project not found'))
  await requestReturn(there.url, projectId, { timeoutMs: 10_000 })
  awaitReturn(projectId, there.device.name)
}

/** Pin a project of another computer here. Handed off from here, its own row is still in this computer's list and carries the pin. */
export function pinPeerProject(projectId: string, pinned: boolean): void {
  const { repo } = getCtx()
  if (!isListedHere(repo.getProject(projectId))) {
    const hub = peers()
    if (!hub) throw new Error(t('Project not found'))
    return hub.pin(projectId, pinned)
  }
  pinOwn(projectId, pinned)
}

function pinOwn(projectId: string, pinned: boolean): void {
  getCtx().repo.updateProject(projectId, { pinned })
  emitUi({ type: 'project.updated', projectId })
  emitUi({ type: 'projects.changed' })
}

function awaitReturn(projectId: string, from: string): void {
  setStatus({ projectId, phase: 'transferring', percent: 5, targetDevice: getCtx().deviceName, detail: t('Requested return from {device}', { device: from }) }, 'receive')
  // If the other device refuses before sending (e.g. it considers this one too old), no offer ever arrives here:
  // after a wait without progress report it as failed instead of getting stuck at 5 %.
  const asked = statuses.get(projectId)
  setTimeout(() => {
    if (statuses.get(projectId) !== asked) return
    setStatus({ projectId, phase: 'failed', percent: 0, targetDevice: getCtx().deviceName, detail: t("{device} didn’t start sending it back. Open {product} there and check the handoff from that device.", { device: from, product: PRODUCT_NAME }) }, 'receive')
  }, RETURN_START_TIMEOUT_MS).unref?.()
}

/** Bring chats without a project back from the device they are currently running on (one request per device). */
export async function reclaimThreads(threadIds: string[]): Promise<void> {
  const { repo } = getCtx()
  const byDevice = new Map<string, string[]>()
  for (const id of new Set(threadIds)) {
    const th = repo.getThread(id)
    if (!th || th.projectId !== INBOX_PROJECT_ID) throw new Error(t('Chat without a project not found'))
    if (!th.lockedByDevice) continue
    byDevice.set(th.lockedByDevice, [...(byDevice.get(th.lockedByDevice) ?? []), id])
  }
  if (!byDevice.size) throw new Error(t('The chat is already running here'))
  await refreshDeviceList()
  for (const [name, ids] of byDevice) {
    const device = repo.listDevices().find((d) => !d.isSelf && d.name === name)
    if (!device?.online || !device.tailscaleIp) throw new Error(t("{device} isn’t reachable right now", { device: name }))
    await requestReturn(peerUrl(device.tailscaleIp, peerPort()), INBOX_PROJECT_ID, { timeoutMs: 10_000, threadIds: ids })
    setStatus({ projectId: INBOX_PROJECT_ID, phase: 'transferring', percent: 5, targetDevice: getCtx().deviceName, detail: t('Requested return from {device}', { device: name }) }, 'receive')
    // As with projects: if the other device doesn't start, don't get stuck at 5 %
    const asked = statuses.get(INBOX_PROJECT_ID)
    setTimeout(() => {
      if (statuses.get(INBOX_PROJECT_ID) !== asked) return
      setStatus({ projectId: INBOX_PROJECT_ID, phase: 'failed', percent: 0, targetDevice: getCtx().deviceName, detail: t("{device} didn’t start sending it back. Open {product} there and check the handoff from that device.", { device: name, product: PRODUCT_NAME }) }, 'receive')
    }, RETURN_START_TIMEOUT_MS).unref?.()
  }
}

export async function refreshDeviceList(): Promise<Device[]> {
  const r = await refreshDevices({ repo: getCtx().repo, port: peerPort(), selfServerRunning: !!server })
  devicesHint = r.hint
  if (r.hint) console.warn('[handoff]', r.hint)
  peers()?.sync(r.devices)
  emitUi({ type: 'devices.updated' })
  return r.devices
}

export function getDevicesHint(): string | null {
  return devicesHint
}

const REMOTE_ENABLED_KEY = 'remote.enabled'

/** May the iPhone app and the user's other computers control this Mac? On by default; can be turned off under Settings → Devices. */
export function isRemoteEnabled(): boolean {
  return getCtx().repo.getSetting<boolean>(REMOTE_ENABLED_KEY, true) !== false
}

export function setRemoteEnabled(on: boolean): boolean {
  getCtx().repo.setSetting(REMOTE_ENABLED_KEY, on)
  return on
}

const GB = 1024 ** 3
const ACTIVE: ReadonlySet<string> = new Set(['queued', 'running', 'needs_you', 'review'])

/** This Mac's state for the iPhone app's device view. */
function remoteStatus(): RemoteStatus {
  const { repo, deviceName } = getCtx()
  // For the app the name from Tailscale ("MacBook Pro von Marcel"); on a home network the host name often carries "….fritz.box"
  const shownName = repo.listDevices().find((d) => d.isSelf)?.name || deviceName
  const activeThreads = repo
    .listProjects()
    .flatMap((p) => repo.listThreads(p.id))
    .filter((t) => ACTIVE.has(t.status))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  const cores = cpus().length || 1
  return {
    deviceName: shownName,
    appVersion: app.getVersion(),
    platform: process.platform,
    cpuPercent: Math.min(100, Math.round((loadavg()[0] / cores) * 100)),
    memUsedGb: Math.round(((totalmem() - freemem()) / GB) * 10) / 10,
    memTotalGb: Math.round((totalmem() / GB) * 10) / 10,
    runningThreads: activeThreads.filter((t) => t.status === 'running').length,
    activeThreads,
    harnessSwitch: true,
    projectAccounts: true
  }
}

/**
 * Start the peer server on our own Tailscale IPv4 as soon as Tailscale is connected. Runs at startup and then
 * regularly: if the app starts before Tailscale (sign-in, Mac woken up) or the IP changes, the server follows.
 */
async function ensurePeerServer(): Promise<void> {
  if (ensuring) return
  ensuring = true
  const { repo, dataDir, deviceName } = getCtx()
  try {
    const st = await readStatus()
    const ip = st.backendState === 'Running' && st.selfLogin ? st.self?.ipv4 : undefined
    if (server && server.host === ip) return
    if (server) {
      console.log(`[handoff] Tailscale address changed (${server.host} → ${ip ?? 'none'}), restarting peer server`)
      await server.close().catch(() => undefined)
      server = null
      remote?.close()
      remote = null
      void refreshDeviceList().catch(() => undefined)
    }
    if (ip && st.selfLogin) {
      remote = createRemoteBridge({
        handler: localHandler,
        subscribe: addUiSink,
        status: remoteStatus,
        enabled: isRemoteEnabled,
        artifactFile: readArtifactForRemote,
        media: { file: phoneMediaPath, open: openMedia },
        artifactRuntime: { open: remoteRuntimeOpen, call: remoteRuntimeCall },
        artifactShare: createArtifactShare({ artifact: getHubArtifact, handler: localHandler, fileName: downloadFileName, write: writeDownload }),
        simulator: createSimulatorRemote({ enabled: isRemoteEnabled }),
        audit: (channel, who) => repo.addEvent('remote.call', { channel, node: who.nodeName ?? who.nodeId ?? null })
      })
      server = await startPeerServer({
        remote,
        host: ip,
        port: peerPort(),
        repo,
        dataDir,
        home: homedir(),
        deviceName,
        excludeDirs: excludeDirs(),
        projectsDir: () => chosenProjectsDir(repo),
        verifier: tailscaleVerifier(st.selfLogin),
        onProgress: (projectId, phase, percent, detail) => setStatus({ projectId, phase, percent, targetDevice: deviceName, detail: detail ?? null }, 'receive'),
        onImported: async (result, _from, sourceDevice) => {
          repo.addEvent('handoff.received', { source: sourceDevice, threads: result.resumeThreadIds, warnings: result.warnings }, result.projectId)
          emitUi({ type: 'projects.changed' })
          emitUi({ type: 'project.updated', projectId: result.projectId })
          // A taken-over project chat arrives without message.created
          emitUi({ type: 'chat.changed', projectId: result.projectId })
          // Chats without a project that were brought back are free again here: refresh open views
          if (result.projectId === INBOX_PROJECT_ID) for (const t of repo.listThreads(INBOX_PROJECT_ID)) emitUi({ type: 'thread.updated', projectId: t.projectId, threadId: t.id })
          await resumeAfterHandoff(
            {
              repo,
              harnessReady: async (harness) => {
                const h = (await recheckHarnesses([harness])).list.find((x) => x.id === harness)
                if (!h?.installed) return { ready: false, reason: t('not installed') }
                if (h.loggedIn === false || h.status === 'not_logged_in') return { ready: false, reason: t('not signed in') }
                return { ready: true, reason: '' }
              },
              resume: (id, note, context) => resumeThread(id, note, context).catch((err) => console.error('[handoff] Resume:', err)),
              notify: (t) => {
                emitUi({ type: 'thread.updated', projectId: t.projectId, threadId: t.id })
                emitUi({ type: 'project.updated', projectId: t.projectId })
              }
            },
            result.resumeThreadIds,
            sourceDevice
          )
        },
        onReturnRequested: async (projectId, from, threadIds) => {
          await refreshDeviceList()
          const dev = repo.listDevices().find((d) => d.id === from.nodeId) ?? repo.listDevices().find((d) => !d.isSelf && from.nodeName && d.hostname === from.nodeName)
          if (!dev) throw new Error(t('Requesting device not found'))
          await startHandoff(projectId, dev.id, threadIds ? { threadIds } : {})
        }
      })
      console.log(`[handoff] Peer server on ${server.host}:${server.port}`)
      // Refresh the notice and "running here" in the device list immediately, not only on the next per-minute run
      void refreshDeviceList().catch(() => undefined)
    } else {
      devicesHint = t('Tailscale isn’t connected. Device handoff unavailable.')
    }
  } catch (err) {
    const hint = t('Device handoff unavailable: {error}', { error: (err as Error).message })
    // On the regular recheck only report when the reason changes
    if (hint !== lastPeerWarning) console.warn('[handoff]', hint)
    lastPeerWarning = hint
    devicesHint = hint
    // Start failed (e.g. address not bound yet): don't leave the bridge attached to the UI bus
    if (!server) {
      remote?.close()
      remote = null
    }
  } finally {
    ensuring = false
  }
}

/** On app start: peer server (re-checked every 20 s) and device list every 60 s. */
export async function startHandoffServices(): Promise<void> {
  if (!peers()) {
    const { repo } = getCtx()
    const hub = createPeerHub({ localProject: (id) => repo.getProject(id), localThread: (id) => repo.getThread(id), pins: createPeerPins(repo, () => emitUi({ type: 'sidebar.updated' })), pinOwn: (id) => pinOwn(id, true), emit: emitToWindows, url: (d) => peerUrl(d.tailscaleIp ?? '', peerPort()) })
    setPeers(hub)
    setPeerRoute(hub.route)
  }
  await ensurePeerServer()
  await refreshDeviceList().catch(() => undefined)
  if (!timer) {
    timer = setInterval(() => void refreshDeviceList().catch(() => undefined), 60_000)
    timer.unref?.()
  }
  if (!peerTimer) {
    peerTimer = setInterval(() => void ensurePeerServer(), PEER_RECHECK_MS)
    peerTimer.unref?.()
  }
}

export async function stopHandoffServices(): Promise<void> {
  if (timer) clearInterval(timer)
  timer = null
  if (peerTimer) clearInterval(peerTimer)
  peerTimer = null
  setPeerRoute(null)
  peers()?.close()
  setPeers(null)
  await server?.close()
  server = null
  remote?.close()
  remote = null
}
