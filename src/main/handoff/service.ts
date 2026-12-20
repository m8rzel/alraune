// Gerätewechsel-Dienst (Vertrag: startHandoff, getHandoffStatus). Verdrahtet den testbaren Ablauf
// (runner.ts) mit globalem Kontext, Thread-Manager, Tailscale und Oberfläche.
import { cpus, freemem, homedir, loadavg, totalmem } from 'node:os'
import { app } from 'electron'
import type { HandoffStatus } from '@shared/ipc'
import { INBOX_PROJECT_ID, type Device } from '@shared/types'
import { addUiSink, emitUi } from '../bus'
import { localHandler } from '../ipc/handle'
import { getCtx } from '../context'
import { discardWarmRuns, resumeThread, runningThreadIds, stopThread } from '../threads/manager'
import { recheckHarnesses } from '../harness/registry'
import { startPeerServer, type PeerServer } from './peer-server'
import { createRemoteBridge, type RemoteBridge, type RemoteStatus } from './remote'
import { resumeAfterHandoff } from './resume'
import { performHandoff } from './runner'
import { readStatus, refreshDevices, tailscaleVerifier } from './tailscale'
import { fetchHello, peerUrl, requestReturn } from './transfer'
import { DEFAULT_EXCLUDE_DIRS, peerPort } from './types'
import { PRODUCT_NAME } from '@shared/brand'
import { readArtifactForRemote } from '../artifact-protocol'
import { remoteRuntimeCall, remoteRuntimeOpen } from '../runtime/broker'

const statuses = new Map<string, HandoffStatus>()
/** So lange darf das andere Gerät nach einer Rückhol-Anfrage brauchen, bis sein Angebot ankommt. */
const RETURN_START_TIMEOUT_MS = 120_000
const active = new Set<string>()
let server: PeerServer | null = null
let remote: RemoteBridge | null = null
let devicesHint: string | null = null
let timer: NodeJS.Timeout | null = null
let peerTimer: NodeJS.Timeout | null = null
let ensuring = false
/** Zuletzt gemeldeter Grund, warum der Peer-Server nicht startet (nur bei Änderung erneut ins Log). */
let lastPeerWarning: string | null = null
/** So oft wird geprüft, ob der Peer-Server zur aktuellen Tailscale-Adresse passt. */
const PEER_RECHECK_MS = 20_000

/** role: 'receive' = dieses Gerät empfängt (auch nach eigener Rückhol-Anfrage) – die Oberfläche meldet Ende/Fehler global. */
function setStatus(s: HandoffStatus, role: 'send' | 'receive' = 'send'): void {
  statuses.set(s.projectId, s)
  emitUi({ type: 'handoff.progress', projectId: s.projectId, phase: s.phase, percent: s.percent, detail: s.detail ?? undefined, role })
}

/** Ausgelassene Ordner: Einstellung `handoff.excludeDirs`, sonst Standardliste. */
function excludeDirs(): string[] {
  return getCtx().repo.getSetting<string[]>('handoff.excludeDirs', DEFAULT_EXCLUDE_DIRS)
}

/**
 * opts.threadIds: bei projectId = „Ohne Projekt“ die Chats, die umziehen. Bei einem echten Projekt ziehen damit
 * zusätzlich diese Chats ohne Projekt mit um („Alles mitnehmen“) – erst das Projekt, dann die Chats.
 */
export async function startHandoff(projectId: string, deviceId: string, opts: { threadIds?: string[] } = {}): Promise<void> {
  if (projectId !== INBOX_PROJECT_ID && opts.threadIds?.length) {
    await startHandoff(projectId, deviceId)
    await startHandoff(INBOX_PROJECT_ID, deviceId, { threadIds: opts.threadIds })
    return
  }
  const { repo, dataDir, deviceName } = getCtx()
  if (active.has(projectId)) throw new Error(projectId === INBOX_PROJECT_ID ? 'Für Chats ohne Projekt läuft bereits ein Gerätewechsel' : 'Für dieses Projekt läuft bereits ein Gerätewechsel')
  let device = repo.listDevices().find((d) => d.id === deviceId)
  if (!device || !device.leitstandRunning) {
    await refreshDeviceList()
    device = repo.listDevices().find((d) => d.id === deviceId)
  }
  if (!device) throw new Error('Gerät ist nicht bekannt')
  if (device.isSelf) throw new Error('Das ist dieses Gerät')
  if (!device.online || !device.tailscaleIp) throw new Error(`${device.name} ist gerade nicht erreichbar`)
  const baseUrl = peerUrl(device.tailscaleIp, peerPort())
  await fetchHello(baseUrl, { timeoutMs: 4000 }).catch(async () => {
    // Geräteliste sofort auffrischen, sonst zeigt die Auswahl bis zum nächsten Takt noch „Leitstand läuft“
    await refreshDeviceList().catch(() => undefined)
    throw new Error(`Auf ${device.name} läuft ${PRODUCT_NAME} nicht (oder Port ${peerPort()} ist nicht erreichbar)`)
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
    // Läuft jetzt drüben: vorgewärmte Prozesse hier (Koordinator, Threads) hätten beim Zurückholen einen alten Sitzungsstand
    if (projectId === INBOX_PROJECT_ID) for (const id of opts.threadIds ?? []) void discardWarmRuns(id)
    else {
      void discardWarmRuns(`coordinator:${projectId}`)
      for (const t of repo.listThreads(projectId)) void discardWarmRuns(t.id)
    }
  } finally {
    active.delete(projectId)
    emitUi({ type: 'project.updated', projectId })
    emitUi({ type: 'projects.changed' })
    // Chats ohne Projekt: die offene Chat-Ansicht braucht ihre eigene Meldung (Sperre, Banner, Eingabefeld)
    if (projectId === INBOX_PROJECT_ID) for (const id of opts.threadIds ?? []) emitUi({ type: 'thread.updated', projectId, threadId: id })
  }
}

export function getHandoffStatus(projectId: string): HandoffStatus {
  return statuses.get(projectId) ?? { projectId, phase: 'idle', percent: 0, targetDevice: null, detail: null }
}

/** Gesperrtes Projekt vom Gerät zurückholen, auf dem es gerade läuft (gleicher Weg umgekehrt). */
export async function reclaimProject(projectId: string): Promise<void> {
  const { repo } = getCtx()
  const project = repo.getProject(projectId)
  if (!project) throw new Error('Projekt nicht gefunden')
  if (!project.lockedByDevice) throw new Error('Projekt ist nicht gesperrt – es läuft bereits hier')
  await refreshDeviceList()
  const device = repo.listDevices().find((d) => !d.isSelf && d.name === project.lockedByDevice)
  if (!device?.online || !device.tailscaleIp) throw new Error(`${project.lockedByDevice} ist gerade nicht erreichbar`)
  await requestReturn(peerUrl(device.tailscaleIp, peerPort()), projectId, { timeoutMs: 10_000 })
  setStatus({ projectId, phase: 'transferring', percent: 5, targetDevice: getCtx().deviceName, detail: `Rückholung von ${device.name} angefordert` }, 'receive')
  // Lehnt das andere Gerät ab, bevor es sendet (z. B. hält es dieses für zu alt), kommt hier nie ein Angebot an:
  // nach einer Wartezeit ohne Fortschritt als fehlgeschlagen melden statt bei 5 % stehen zu bleiben.
  const asked = statuses.get(projectId)
  setTimeout(() => {
    if (statuses.get(projectId) !== asked) return
    setStatus({ projectId, phase: 'failed', percent: 0, targetDevice: getCtx().deviceName, detail: `${device.name} hat die Rückholung nicht begonnen – dort ${PRODUCT_NAME} öffnen und den Wechsel von dort aus prüfen.` }, 'receive')
  }, RETURN_START_TIMEOUT_MS).unref?.()
}

/** Chats ohne Projekt von dem Gerät zurückholen, auf dem sie gerade laufen (je Gerät eine Anfrage). */
export async function reclaimThreads(threadIds: string[]): Promise<void> {
  const { repo } = getCtx()
  const byDevice = new Map<string, string[]>()
  for (const id of new Set(threadIds)) {
    const t = repo.getThread(id)
    if (!t || t.projectId !== INBOX_PROJECT_ID) throw new Error('Chat ohne Projekt nicht gefunden')
    if (!t.lockedByDevice) continue
    byDevice.set(t.lockedByDevice, [...(byDevice.get(t.lockedByDevice) ?? []), id])
  }
  if (!byDevice.size) throw new Error('Der Chat läuft bereits hier')
  await refreshDeviceList()
  for (const [name, ids] of byDevice) {
    const device = repo.listDevices().find((d) => !d.isSelf && d.name === name)
    if (!device?.online || !device.tailscaleIp) throw new Error(`${name} ist gerade nicht erreichbar`)
    await requestReturn(peerUrl(device.tailscaleIp, peerPort()), INBOX_PROJECT_ID, { timeoutMs: 10_000, threadIds: ids })
    setStatus({ projectId: INBOX_PROJECT_ID, phase: 'transferring', percent: 5, targetDevice: getCtx().deviceName, detail: `Rückholung von ${name} angefordert` }, 'receive')
    // Wie bei Projekten: beginnt das andere Gerät nicht, nicht bei 5 % stehen bleiben
    const asked = statuses.get(INBOX_PROJECT_ID)
    setTimeout(() => {
      if (statuses.get(INBOX_PROJECT_ID) !== asked) return
      setStatus({ projectId: INBOX_PROJECT_ID, phase: 'failed', percent: 0, targetDevice: getCtx().deviceName, detail: `${name} hat die Rückholung nicht begonnen – dort ${PRODUCT_NAME} öffnen und den Wechsel von dort aus prüfen.` }, 'receive')
    }, RETURN_START_TIMEOUT_MS).unref?.()
  }
}

export async function refreshDeviceList(): Promise<Device[]> {
  const r = await refreshDevices({ repo: getCtx().repo, port: peerPort(), selfServerRunning: !!server })
  devicesHint = r.hint
  if (r.hint) console.warn('[handoff]', r.hint)
  emitUi({ type: 'devices.updated' })
  return r.devices
}

export function getDevicesHint(): string | null {
  return devicesHint
}

const REMOTE_ENABLED_KEY = 'remote.enabled'

/** Darf die iPhone-App diesen Mac steuern? Standard an; abschaltbar unter Einstellungen → Geräte. */
export function isRemoteEnabled(): boolean {
  return getCtx().repo.getSetting<boolean>(REMOTE_ENABLED_KEY, true) !== false
}

export function setRemoteEnabled(on: boolean): boolean {
  getCtx().repo.setSetting(REMOTE_ENABLED_KEY, on)
  return on
}

const GB = 1024 ** 3
const ACTIVE: ReadonlySet<string> = new Set(['queued', 'running', 'needs_you', 'review'])

/** Zustand dieses Macs für die Geräte-Ansicht der iPhone-App. */
function remoteStatus(): RemoteStatus {
  const { repo, deviceName } = getCtx()
  // Für die App der Name aus Tailscale („MacBook Pro von Marcel“); der Rechnername trägt im Heimnetz oft „….fritz.box“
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
    activeThreads
  }
}

/**
 * Peer-Server auf der eigenen Tailscale-IPv4 starten, sobald Tailscale verbunden ist. Läuft beim Start und danach
 * regelmäßig: Startet die App vor Tailscale (Anmeldung, Mac aufgeweckt) oder wechselt die IP, kommt der Server nach.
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
      console.log(`[handoff] Tailscale-Adresse geändert (${server.host} → ${ip ?? 'keine'}), Peer-Server neu`)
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
        artifactRuntime: { open: remoteRuntimeOpen, call: remoteRuntimeCall },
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
        verifier: tailscaleVerifier(st.selfLogin),
        onProgress: (projectId, phase, percent, detail) => setStatus({ projectId, phase, percent, targetDevice: deviceName, detail: detail ?? null }, 'receive'),
        onImported: async (result, _from, sourceDevice) => {
          repo.addEvent('handoff.received', { source: sourceDevice, threads: result.resumeThreadIds, warnings: result.warnings }, result.projectId)
          emitUi({ type: 'projects.changed' })
          emitUi({ type: 'project.updated', projectId: result.projectId })
          // Übernommener Projekt-Chat kommt ohne message.created
          emitUi({ type: 'chat.changed', projectId: result.projectId })
          // Zurückgeholte Chats ohne Projekt sind hier wieder frei: offene Ansichten auffrischen
          if (result.projectId === INBOX_PROJECT_ID) for (const t of repo.listThreads(INBOX_PROJECT_ID)) emitUi({ type: 'thread.updated', projectId: t.projectId, threadId: t.id })
          await resumeAfterHandoff(
            {
              repo,
              harnessReady: async (harness) => {
                const h = (await recheckHarnesses([harness])).list.find((x) => x.id === harness)
                if (!h?.installed) return { ready: false, reason: 'nicht installiert' }
                if (h.loggedIn === false || h.status === 'not_logged_in') return { ready: false, reason: 'nicht angemeldet' }
                return { ready: true, reason: '' }
              },
              resume: (id, note, context) => resumeThread(id, note, context).catch((err) => console.error('[handoff] Fortsetzen:', err)),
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
          if (!dev) throw new Error('Anfragendes Gerät nicht gefunden')
          await startHandoff(projectId, dev.id, threadIds ? { threadIds } : {})
        }
      })
      console.log(`[handoff] Peer-Server auf ${server.host}:${server.port}`)
      // Hinweis und „läuft hier“ in der Geräteliste sofort auffrischen, nicht erst beim nächsten Minutenlauf
      void refreshDeviceList().catch(() => undefined)
    } else {
      devicesHint = 'Tailscale ist nicht verbunden – Gerätewechsel nicht verfügbar.'
    }
  } catch (err) {
    const hint = `Gerätewechsel nicht verfügbar: ${(err as Error).message}`
    // Beim regelmäßigen Nachprüfen nur melden, wenn sich der Grund ändert
    if (hint !== lastPeerWarning) console.warn('[handoff]', hint)
    lastPeerWarning = hint
    devicesHint = hint
    // Start gescheitert (z. B. Adresse noch nicht gebunden): die Bridge nicht am UI-Bus hängen lassen
    if (!server) {
      remote?.close()
      remote = null
    }
  } finally {
    ensuring = false
  }
}

/** Beim App-Start: Peer-Server (wird alle 20 s nachgezogen) und Geräteliste alle 60 s. */
export async function startHandoffServices(): Promise<void> {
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
  await server?.close()
  server = null
  remote?.close()
  remote = null
}
