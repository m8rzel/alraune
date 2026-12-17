// Gerätewechsel-Dienst (Vertrag: startHandoff, getHandoffStatus). Verdrahtet den testbaren Ablauf
// (runner.ts) mit globalem Kontext, Thread-Manager, Tailscale und Oberfläche.
import { homedir } from 'node:os'
import type { HandoffStatus } from '@shared/ipc'
import type { Device } from '@shared/types'
import { emitUi } from '../bus'
import { getCtx } from '../context'
import { discardWarmRuns, resumeThread, runningThreadIds, stopThread } from '../threads/manager'
import { recheckHarnesses } from '../harness/registry'
import { startPeerServer, type PeerServer } from './peer-server'
import { resumeAfterHandoff } from './resume'
import { performHandoff } from './runner'
import { readStatus, refreshDevices, tailscaleVerifier } from './tailscale'
import { fetchHello, peerUrl, requestReturn } from './transfer'
import { DEFAULT_EXCLUDE_DIRS, peerPort } from './types'

const statuses = new Map<string, HandoffStatus>()
/** So lange darf das andere Gerät nach einer Rückhol-Anfrage brauchen, bis sein Angebot ankommt. */
const RETURN_START_TIMEOUT_MS = 120_000
const active = new Set<string>()
let server: PeerServer | null = null
let devicesHint: string | null = null
let timer: NodeJS.Timeout | null = null

/** role: 'receive' = dieses Gerät empfängt (auch nach eigener Rückhol-Anfrage) – die Oberfläche meldet Ende/Fehler global. */
function setStatus(s: HandoffStatus, role: 'send' | 'receive' = 'send'): void {
  statuses.set(s.projectId, s)
  emitUi({ type: 'handoff.progress', projectId: s.projectId, phase: s.phase, percent: s.percent, detail: s.detail ?? undefined, role })
}

/** Ausgelassene Ordner: Einstellung `handoff.excludeDirs`, sonst Standardliste. */
function excludeDirs(): string[] {
  return getCtx().repo.getSetting<string[]>('handoff.excludeDirs', DEFAULT_EXCLUDE_DIRS)
}

export async function startHandoff(projectId: string, deviceId: string): Promise<void> {
  const { repo, dataDir, deviceName } = getCtx()
  if (active.has(projectId)) throw new Error('Für dieses Projekt läuft bereits ein Gerätewechsel')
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
    throw new Error(`Auf ${device.name} läuft Leitstand nicht (oder Port ${peerPort()} ist nicht erreichbar)`)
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
      { baseUrl, name: device.name }
    )
    // Läuft jetzt drüben: vorgewärmte Prozesse hier (Koordinator, Threads) hätten beim Zurückholen einen alten Sitzungsstand
    void discardWarmRuns(`coordinator:${projectId}`)
    for (const t of repo.listThreads(projectId)) void discardWarmRuns(t.id)
  } finally {
    active.delete(projectId)
    emitUi({ type: 'project.updated', projectId })
    emitUi({ type: 'projects.changed' })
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
    setStatus({ projectId, phase: 'failed', percent: 0, targetDevice: getCtx().deviceName, detail: `${device.name} hat die Rückholung nicht begonnen – dort Leitstand öffnen und den Wechsel von dort aus prüfen.` }, 'receive')
  }, RETURN_START_TIMEOUT_MS).unref?.()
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

/** Beim App-Start: Peer-Server auf der eigenen Tailscale-IPv4 und Geräteliste alle 60 s. */
export async function startHandoffServices(): Promise<void> {
  const { repo, dataDir, deviceName } = getCtx()
  try {
    const st = await readStatus()
    if (st.backendState === 'Running' && st.self?.ipv4 && st.selfLogin) {
      server = await startPeerServer({
        host: st.self.ipv4,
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
          await resumeAfterHandoff(
            {
              repo,
              harnessReady: async (harness) => {
                const h = (await recheckHarnesses([harness])).list.find((x) => x.id === harness)
                if (!h?.installed) return { ready: false, reason: 'nicht installiert' }
                if (h.loggedIn === false || h.status === 'not_logged_in') return { ready: false, reason: 'nicht angemeldet' }
                return { ready: true, reason: '' }
              },
              resume: (id, note) => resumeThread(id, note).catch((err) => console.error('[handoff] Fortsetzen:', err)),
              notify: (t) => {
                emitUi({ type: 'thread.updated', projectId: t.projectId, threadId: t.id })
                emitUi({ type: 'project.updated', projectId: t.projectId })
              }
            },
            result.resumeThreadIds,
            sourceDevice
          )
        },
        onReturnRequested: async (projectId, from) => {
          await refreshDeviceList()
          const dev = repo.listDevices().find((d) => d.id === from.nodeId) ?? repo.listDevices().find((d) => !d.isSelf && from.nodeName && d.hostname === from.nodeName)
          if (!dev) throw new Error('Anfragendes Gerät nicht gefunden')
          await startHandoff(projectId, dev.id)
        }
      })
      console.log(`[handoff] Peer-Server auf ${server.host}:${server.port}`)
    } else {
      devicesHint = 'Tailscale ist nicht verbunden – Gerätewechsel nicht verfügbar.'
    }
  } catch (err) {
    devicesHint = `Gerätewechsel nicht verfügbar: ${(err as Error).message}`
    console.warn('[handoff]', devicesHint)
  }
  await refreshDeviceList().catch(() => undefined)
  if (!timer) {
    timer = setInterval(() => void refreshDeviceList().catch(() => undefined), 60_000)
    timer.unref?.()
  }
}

export async function stopHandoffServices(): Promise<void> {
  if (timer) clearInterval(timer)
  timer = null
  await server?.close()
  server = null
}
