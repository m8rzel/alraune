// Device handoff service (contract: startHandoff, getHandoffStatus). Wires the testable flow
// (runner.ts) to the global context, thread manager, Tailscale and the UI.
import { cpus, freemem, homedir, loadavg, totalmem } from 'node:os'
import { app } from 'electron'
import type { HandoffChanges, HandoffStatus } from '@shared/ipc'
import { INBOX_PROJECT_ID, type Device, type PeerDevice } from '@shared/types'
import { addUiSink, emitToWindows, emitUi } from '../bus'
import { localHandler, setPeerRoute } from '../ipc/handle'
import { getCtx } from '../context'
import { chosenProjectsDir } from '../projects/default-dir'
import { holdFolder } from '../projects/folder-sync'
import { discardWarmRuns, resumeThread, runningThreadIds, stopThread } from '../threads/manager'
import { cancelDecision } from '../services/decisions'
import { recheckHarnesses } from '../harness/registry'
import { createPeerPins, isListedHere } from './peer-pins'
import { createPeerHub, peers, setPeers } from './peers'
import { createScheduleCache } from './peer-schedules'
import { moveProjectSchedules } from '../hub/schedule-devices'
import { SCHEDULE_HERE } from '@shared/api/hub'
import { startPeerServer, type PeerServer } from './peer-server'
import { createRemoteBridge, type RemoteBridge, type RemoteStatus } from './remote'
import { openMedia, phoneMediaPath } from '../threads/media'
import { resumeAfterHandoff } from './resume'
import { HandoffChangesError, mergeChanges } from './changes'
import { checkTarget, performHandoff, type HandoffOptions } from './runner'
import { readStatus, refreshDevices, tailscaleVerifier } from './tailscale'
import { fetchHello, PeerHttpError, peerUrl, requestReturn } from './transfer'
import { DEFAULT_EXCLUDE_DIRS, peerPort } from './types'
import { PRODUCT_NAME } from '@shared/brand'
import type { PeerIdentity } from './types'
import { readArtifactForRemote } from '../artifact-protocol'
import { remoteRuntimeCall, remoteRuntimeOpen } from '../runtime/broker'
import { createSimulatorRemote } from '../simulator/remote'
import { downloadFileName, writeDownload } from '../hub/download'
import { getHubArtifact } from '../hub/library'
import { createArtifactShare } from './artifact-share'
import { createConnectorAnswers, createConnectorReceiver, createConnectorShare } from './connector-share'
import { confirmKey, doneAsking, heldBy, isSingleSignIn, noteComputers, otherComputers, pairedKey, queueConnector, queuedDevices, queueFor, setOutboxSender, shownKey, stopConfirming, twinsOf, want, wantedFrom } from '../hub/connector-outbox'
import { pairingCode } from './pairing'
import { receiveConnector, type ReceiveResult } from '../hub/connector-transfer'
import { needsRefresh, refreshConnectorToken, signInConnector, signInForOther, type OtherSignIn } from '../hub/connector-oauth'
import { setSetupSignIn } from '../hub/connector-setup'
import { listForComparing, type Offer } from '../hub/connector-match'
import { assertNoHandoffNote, checkConnector, getConnector, listConnectors } from '../hub/connectors'
import type { ConnectorBring, ConnectorBrought, ConnectorComparison, ConnectorOffer, ConnectorShareResult, ConnectorView } from '@shared/api/hub'
import { t, tn } from '@shared/i18n'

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

/** Adds to what the finished handoff says (e.g. where the backup is) */
function addToStatus(projectId: string, device: string | null, note: string, role: 'send' | 'receive'): void {
  setStatus({ projectId, phase: 'done', percent: 100, targetDevice: device, detail: [getHandoffStatus(projectId).detail, note].filter(Boolean).join('. ') }, role)
}

/** What would stop a handoff right away, before the user is asked anything */
export async function assertCanStart(projectId: string, deviceId: string): Promise<void> {
  const project = getCtx().repo.getProject(projectId)
  if (!project) throw new Error(t('Project not found'))
  if (active.has(projectId)) throw new Error(t('A device handoff is already running for this project'))
  if (project.lockedByDevice) throw new Error(t('Project is running on {device} right now. Bring it back first', { device: project.lockedByDevice }))
  await findTarget(deviceId)
}

/** The device, reachable and with the app running */
async function findTarget(deviceId: string): Promise<{ baseUrl: string; name: string }> {
  const { repo } = getCtx()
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
  return { baseUrl, name: device.name }
}

/** Closes question cards of question.ts. An open one must not move along either: over there it would belong to nobody. */
export function closeOpenQuestions(projectId: string): void {
  for (const d of getCtx().repo.listDecisions(projectId, true)) if (d.meta?.handoff) cancelDecision(d)
}

/**
 * opts.threadIds: with projectId = "Ohne Projekt", the chats that move. With a real project, these chats
 * without a project additionally move along ("Take everything") – first the project, then the chats.
 * If something at the target would be lost, it throws HandoffChangesError and nothing happens; opts.replace confirms it.
 */
export async function startHandoff(projectId: string, deviceId: string, opts: HandoffOptions = {}): Promise<void> {
  if (projectId !== INBOX_PROJECT_ID && opts.threadIds?.length) {
    const { threadIds, replace, moveSchedules } = opts
    // One question for both, before the project is gone
    const target = await findTarget(deviceId)
    const deps = { ...getCtx(), home: homedir(), excludeDirs: excludeDirs() }
    const found: HandoffChanges[] = []
    for (const [id, chats] of [[projectId, undefined], [INBOX_PROJECT_ID, threadIds]] as const) {
      const { changes } = await checkTarget(deps, id, target, chats)
      if (changes) found.push(changes)
    }
    if (found.some((c) => !c.states.every((s) => replace?.includes(s)))) throw new HandoffChangesError(mergeChanges(found))
    await startHandoff(projectId, deviceId, { replace, moveSchedules })
    await startHandoff(INBOX_PROJECT_ID, deviceId, { threadIds, replace })
    return
  }
  const { repo, dataDir, deviceName } = getCtx()
  if (active.has(projectId)) throw new Error(projectId === INBOX_PROJECT_ID ? t('A device handoff is already running for chats without a project') : t('A device handoff is already running for this project'))
  // Before the first wait: two starts at the same moment must not both get through
  active.add(projectId)
  let release: (() => void) | undefined
  try {
    const target = await findTarget(deviceId)
    const move = () => performHandoff(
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
      target,
      {
        replace: opts.replace,
        onChecked: () => {
          closeOpenQuestions(projectId)
          opts.onChecked?.()
        },
        ...(projectId === INBOX_PROJECT_ID ? { threadIds: opts.threadIds ?? [] } : {})
      }
    )
    if (projectId !== INBOX_PROJECT_ID) release = await holdFolder(projectId)
    // Something changed there during the transfer: start over once, so the check asks about it
    await move().catch((err: unknown) => (err instanceof PeerHttpError && err.body.movedOn ? move() : Promise.reject(err)))
    // Now running over there: prewarmed processes here (coordinator, threads) would have a stale session state when bringing it back
    if (projectId === INBOX_PROJECT_ID) for (const id of opts.threadIds ?? []) void discardWarmRuns(id)
    else {
      void discardWarmRuns(`coordinator:${projectId}`)
      for (const t of repo.listThreads(projectId)) void discardWarmRuns(t.id)
      if (opts.moveSchedules) {
        const left = await moveProjectSchedules(projectId, SCHEDULE_HERE, deviceId)
        if (left) addToStatus(projectId, target.name, tn(left, '{count} scheduled task couldn’t move along and is paused here', '{count} scheduled tasks couldn’t move along and are paused here'), 'send')
      }
    }
  } finally {
    release?.()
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

interface BringOptions {
  replace?: string[]
  /** The project's scheduled tasks change to this computer as well */
  moveSchedules?: boolean
}

/** The other device checks first; what would be lost here comes back as the same error as when starting from here. */
async function askBack(baseUrl: string, projectId: string, opts: { threadIds?: string[]; replace?: string[] }, from?: PeerDevice, moveSchedules?: boolean): Promise<void> {
  // An earlier wish must not apply to this attempt; the new one only counts once the other device has agreed
  followers.delete(projectId)
  await requestReturn(baseUrl, projectId, opts).catch((err: unknown) => {
    if (err instanceof PeerHttpError && err.body.changes) throw new HandoffChangesError(err.body.changes as HandoffChanges)
    throw err
  })
  if (moveSchedules && from) followers.set(projectId, { id: from.id, name: from.name })
}

/** Bring a locked project back from the device it is currently running on (same path in reverse). */
export async function reclaimProject(projectId: string, opts: BringOptions = {}): Promise<void> {
  const { repo } = getCtx()
  const project = repo.getProject(projectId)
  if (!project) throw new Error(t('Project not found'))
  if (!project.lockedByDevice) throw new Error(t('Project isn’t locked. It’s already running here'))
  await refreshDeviceList()
  const device = repo.listDevices().find((d) => !d.isSelf && d.name === project.lockedByDevice)
  if (!device?.online || !device.tailscaleIp) throw new Error(t("{device} isn’t reachable right now", { device: project.lockedByDevice }))
  await askBack(peerUrl(device.tailscaleIp, peerPort()), projectId, { replace: opts.replace }, { id: device.id, name: device.name }, opts.moveSchedules)
  awaitReturn(projectId, device.name)
}

/** Continue a project here that belongs to another computer: the same request, only that nothing of it is here yet. */
export async function bringHere(projectId: string, opts: BringOptions = {}): Promise<void> {
  if (getCtx().repo.getProject(projectId)?.lockedByDevice) return reclaimProject(projectId, opts)
  const there = peers()?.whereIs(projectId)
  if (!there) throw new Error(t('Project not found'))
  await askBack(there.url, projectId, { replace: opts.replace }, there.device, opts.moveSchedules)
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

/** Projects asked for from here whose scheduled tasks change to this computer as well: project → computer they come from */
const followers = new Map<string, PeerDevice & { retried?: boolean }>()

/** The wish belongs to this one attempt; the other device's single new start after a change here is still part of it */
function schedulesStay(projectId: string, retry = false): void {
  const from = followers.get(projectId)
  if (!from || !retry || from.retried) return void followers.delete(projectId)
  from.retried = true
  // The new start may end in a question over there, and then nothing arrives here anymore
  setTimeout(() => {
    if (followers.get(projectId) === from && getHandoffStatus(projectId).phase === 'failed') followers.delete(projectId)
  }, RETURN_START_TIMEOUT_MS).unref?.()
}

/** The project has arrived and says so: now its tasks follow, if the user wanted that */
function schedulesFollow(projectId: string): void {
  const from = followers.get(projectId)
  if (!from) return
  followers.delete(projectId)
  void moveProjectSchedules(projectId, from.id, SCHEDULE_HERE)
    .then((left) => {
      if (left) addToStatus(projectId, getCtx().deviceName, tn(left, '{count} scheduled task couldn’t move along and is paused on {device}', '{count} scheduled tasks couldn’t move along and are paused on {device}', { device: from.name }), 'receive')
    })
    .catch((err) => console.error('[handoff] Scheduled tasks:', err))
}

function awaitReturn(projectId: string, from: string): void {
  setStatus({ projectId, phase: 'transferring', percent: 5, targetDevice: getCtx().deviceName, detail: t('Requested return from {device}', { device: from }) }, 'receive')
  // If the other device refuses before sending (e.g. it considers this one too old), no offer ever arrives here:
  // after a wait without progress report it as failed instead of getting stuck at 5 %.
  const asked = statuses.get(projectId)
  setTimeout(() => {
    if (statuses.get(projectId) !== asked) return
    schedulesStay(projectId)
    setStatus({ projectId, phase: 'failed', percent: 0, targetDevice: getCtx().deviceName, detail: t("{device} didn’t start sending it back. Open {product} there and check the handoff from that device.", { device: from, product: PRODUCT_NAME }) }, 'receive')
  }, RETURN_START_TIMEOUT_MS).unref?.()
}

/** Bring chats without a project back from the device they are currently running on (one request per device). */
export async function reclaimThreads(threadIds: string[], replace?: string[]): Promise<void> {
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
    await askBack(peerUrl(device.tailscaleIp, peerPort()), INBOX_PROJECT_ID, { threadIds: ids, replace })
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
  // Signed out of the tailnet for good: its last known tasks go as well. Without an answer from Tailscale nothing is known.
  if (r.status?.backendState === 'Running' && r.status.self) peers()?.keepSchedulesOf(r.status.peers.map((p) => p.id))
  if (!r.hint && r.status?.self?.userId) {
    const own = new Set(r.status.peers.filter((p) => p.userId === r.status!.self!.userId).map((p) => p.id))
    noteComputers(r.devices.filter((d) => !d.isSelf && own.has(d.id)).map((d) => ({ id: d.id, name: d.name, running: d.leitstandRunning, key: r.keys?.[d.id] })))
    void connectorShare.flush().catch(() => undefined)
  }
  emitUi({ type: 'devices.updated' })
  return r.devices
}

export function getDevicesHint(): string | null {
  return devicesHint
}

const connectorsChanged = (): void => emitUi({ type: 'connectors.updated' })
const connectorEvent = (type: string, payload: Record<string, unknown>): void => void getCtx().repo.addEvent(type, payload)
const connectorShare = createConnectorShare({
  status: () => readStatus(),
  port: peerPort,
  changed: connectorsChanged,
  event: connectorEvent,
  // Chosen here in the list, so it does not have to be released once more
  add: (raw, deviceId) => addSharedConnector(raw, { loginName: '', nodeId: deviceId, nodeName: '' }, false)
})

/** Add a connector on the user's other computers too: at once where possible, otherwise as soon as they are connected. */
export function shareConnector(id: string, force: boolean): Promise<ConnectorShareResult[]> {
  getConnector(id)
  queueConnector(id, { force })
  connectorsChanged()
  return connectorShare.flush(id)
}

function keyOf(deviceId: string): string {
  const key = shownKey(deviceId)
  if (!key) throw new Error(t('Unknown device', undefined, 'handoff'))
  return key
}
export const devicePairingCode = (deviceId: string): Promise<string> => pairingCode(keyOf(deviceId))

/** Pair with another own computer: the user has compared the code. What is waiting for it goes out now. */
export async function pairDevice(deviceId: string, code: string): Promise<boolean> {
  const key = keyOf(deviceId)
  // Another key while the dialog was open: that code was never compared
  if ((await pairingCode(key)) !== code) throw new Error(t('The code has changed. Please compare again.'))
  confirmKey(deviceId, key)
  getCtx().repo.addEvent('device.paired', { deviceId })
  await refreshDeviceList()
  return true
}

function otherComputer(deviceId: string): { id: string; name: string } {
  const device = otherComputers().find((d) => d.id === deviceId)
  if (!device) throw new Error(t('Unknown device', undefined, 'handoff'))
  return device
}

/** Which existing connectors are missing on which of the two computers. Only looks, nothing is handed over. */
export async function compareConnectors(deviceId: string): Promise<ConnectorComparison> {
  otherComputer(deviceId)
  const c = await connectorShare.compare(deviceId)
  if (typeof c === 'string') return { state: c, toThere: [], toHere: [], both: 0, different: [], open: false }
  const offer = ({ item, maybe, nameTaken }: Offer): ConnectorOffer => ({ id: item.id, title: item.title, signIn: item.signIn, maybe, nameTaken })
  return { state: 'ready', toThere: c.mine.map(offer), toHere: c.theirs.map(offer), both: c.both, different: c.different, open: c.open }
}

/** Bring over what the user has ticked, both ways. What does not get through now follows by itself. */
export async function bringConnectors(deviceId: string, chosen: ConnectorBring): Promise<ConnectorBrought> {
  const device = otherComputer(deviceId)
  // Noted first: if the other computer has just gone, it follows later. What is there by now is recognized on arrival
  const there = listForComparing('', deviceId).filter((i) => i.ready && chosen.toThere.includes(i.id))
  const here = chosen.toHere
  for (const i of there) queueFor(i.id, device, i.signIn && !i.single && !!getConnector(i.id).oauth?.signedIn)
  want(deviceId, here)
  connectorsChanged()
  await connectorShare.flush(undefined, true)
  const arrived = here.filter((i) => !wantedFrom(deviceId).includes(i.id))
  const local = new Map(listConnectors().flatMap((x) => (twinsOf(x.id)[deviceId] ? [[twinsOf(x.id)[deviceId], x] as const] : [])))
  const asks = there.filter((i) => queuedDevices(i.id).some((d) => d.id === deviceId) && heldBy(i.id, { status: '', signInMissing: false }, deviceId) === 'ask')
  const sent = there.filter((i) => !queuedDevices(i.id).some((d) => d.id === deviceId))
  return {
    done: sent.length + arrived.length,
    waiting: there.length - sent.length - asks.length + here.length - arrived.length,
    signIns: [
      ...asks.map((i) => ({ id: i.id, title: i.title, deviceId })),
      ...arrived.flatMap((i) => {
        const x = local.get(i.id)
        return x?.oauth && !x.oauth.signedIn && !x.handoffFrom && !isSingleSignIn(x.url) ? [{ id: x.id, title: i.title, deviceId: null }] : []
      })
    ]
  }
}

/** Sign in here for the other computer; this one stays signed in. */
export function signInForDevice(id: string, deviceId: string): Promise<OtherSignIn> {
  assertNoHandoffNote(id)
  const work = signInForOther(id, otherComputer(deviceId))
  connectorsChanged()
  return work.finally(connectorsChanged)
}

/** Goes over without a sign-in, over there "Sign in" shows. */
export function skipSignInForDevice(id: string, deviceId: string): void {
  doneAsking(id, deviceId)
  stopConfirming(id)
  connectorsChanged()
  void connectorShare.flush().catch(() => undefined)
}

/** What the user has been told about the other computer: the next "Sign in" counts */
const warned = new Map<string, 'single' | 'unreachable'>()

/** Sign-in on this computer. Came the connector from another one that is signed in, then that one must not be signed out unnoticed. */
export async function signInHere(id: string, byUser = true): Promise<ConnectorView> {
  assertNoHandoffNote(id)
  const c = getConnector(id)
  const twin = Object.entries(twinsOf(id)).find(([deviceId]) => pairedKey(deviceId))
  const device = twin && otherComputers().find((d) => d.id === twin[0])?.name
  const told = byUser ? warned.get(id) : undefined
  warned.delete(id)
  if (!twin || !device || c.oauth?.signedIn || told === 'single') return signInConnector(id)
  const stop = (why: 'single' | 'unreachable', text: string): never => {
    // An agent may not decide that: the user does, with the button on the connector
    if (byUser) warned.set(id, why)
    throw new Error(text)
  }
  if (isSingleSignIn(c.url)) stop('single', t('This provider only allows one sign-in. If you sign in here, {device} is signed out. To do so, choose “Sign in” again.', { device }))
  const r = await connectorShare.signInBeside(id, twin[0], twin[1], () => signInConnector(id))
  // Asked again on the second click: it may be back by now
  if (r === 'unreachable' && told) return signInConnector(id)
  if (r === 'unreachable') stop('unreachable', t('{device} cannot be reached. Some providers would sign it out. To sign in anyway, choose “Sign in” again.', { device }))
  connectorsChanged()
  if (r === 'moved') stop('single', t('This provider only allows one sign-in. {device} stays signed in. If you want to use it here instead, choose “Sign in” again.', { device }))
  if (r === 'unsure') throw new Error(t('You are signed in here. Please check on {device} whether you still are there too.', { device }))
  return getConnector(id)
}

/** A connector from another own computer. Local ones are not started: that could download a package nobody asked for here. */
function addSharedConnector(raw: unknown, from: PeerIdentity, approve = !isRemoteEnabled()): ReceiveResult {
  const device = getCtx().repo.listDevices().find((d) => !d.isSelf && d.id === from.nodeId)
  const { result, id } = receiveConnector(raw, device?.name || from.nodeName || t('another device'), approve, from.nodeId ?? '')
  if (!id) return result
  connectorsChanged()
  const c = getConnector(id)
  // Signed in over there some time ago: renew first, as before every check
  const ready = async () => void (needsRefresh(id) && (await refreshConnectorToken(id).catch(() => undefined)))
  if (c.transport !== 'stdio' && c.enabled && (c.auth !== 'oauth' || c.oauth?.signedIn)) void ready().then(() => checkConnector(id)).then(connectorsChanged, () => undefined)
  return result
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
    projectAccounts: true,
    newProjects: true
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
        isSelf: (who) => !who.nodeId || repo.listDevices().some((d) => d.isSelf && d.id === who.nodeId),
        artifactFile: readArtifactForRemote,
        media: { file: phoneMediaPath, open: openMedia },
        artifactRuntime: { open: remoteRuntimeOpen, call: remoteRuntimeCall },
        artifactShare: createArtifactShare({ artifact: getHubArtifact, handler: localHandler, fileName: downloadFileName, write: writeDownload }),
        simulator: createSimulatorRemote({ enabled: isRemoteEnabled }),
        audit: (channel, who) => repo.addEvent('remote.call', { channel, node: who.nodeName ?? who.nodeId ?? null })
      })
      server = await startPeerServer({
        remote,
        connectors: createConnectorReceiver((raw, from) => addSharedConnector(raw, from), refreshDeviceList, createConnectorAnswers({ status: () => readStatus(), open: isRemoteEnabled, changed: connectorsChanged, event: connectorEvent })),
        host: ip,
        port: peerPort(),
        repo,
        dataDir,
        home: homedir(),
        deviceName,
        excludeDirs: excludeDirs(),
        projectsDir: () => chosenProjectsDir(repo),
        verifier: tailscaleVerifier(st.selfLogin),
        onProgress: (projectId, phase, percent, detail, retry) => {
          if (phase === 'failed') schedulesStay(projectId, retry)
          setStatus({ projectId, phase, percent, targetDevice: deviceName, detail: detail ?? null }, 'receive')
          if (phase === 'done') schedulesFollow(projectId)
        },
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
        onReturnRequested: async (projectId, from, threadIds, { replace, onChecked }) => {
          await refreshDeviceList()
          const dev = repo.listDevices().find((d) => d.id === from.nodeId) ?? repo.listDevices().find((d) => !d.isSelf && from.nodeName && d.hostname === from.nodeName)
          if (!dev) throw new Error(t('Requesting device not found'))
          await startHandoff(projectId, dev.id, { threadIds, replace, onChecked })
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
    const hub = createPeerHub({ localProject: (id) => repo.getProject(id), localThread: (id) => repo.getThread(id), pins: createPeerPins(repo, () => emitUi({ type: 'sidebar.updated' })), schedules: createScheduleCache(repo), computers: otherComputers, pinOwn: (id) => pinOwn(id, true), emit: emitToWindows, url: (d) => peerUrl(d.tailscaleIp ?? '', peerPort()) })
    setPeers(hub)
    setPeerRoute(hub.route)
    setSetupSignIn((id) => signInHere(id, false))
    setOutboxSender(() => {
      connectorsChanged()
      void connectorShare.flush().catch(() => undefined)
    })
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
  setOutboxSender(null)
  setSetupSignIn(null)
  peers()?.close()
  setPeers(null)
  await server?.close()
  server = null
  remote?.close()
  remote = null
}
