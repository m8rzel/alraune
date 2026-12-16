// Gerätewechsel-Dienst (Vertrag: startHandoff, getHandoffStatus). Verdrahtet den testbaren Ablauf
// (runner.ts) mit globalem Kontext, Thread-Manager, Tailscale und Oberfläche.
import { homedir } from 'node:os'
import type { HandoffStatus } from '@shared/ipc'
import type { Device } from '@shared/types'
import { emitUi } from '../bus'
import { getCtx } from '../context'
import { resumeThread, runningThreadIds, stopThread } from '../threads/manager'
import { startPeerServer, type PeerServer } from './peer-server'
import { performHandoff } from './runner'
import { readStatus, refreshDevices, tailscaleVerifier } from './tailscale'
import { fetchHello, peerUrl, requestReturn } from './transfer'
import { DEFAULT_EXCLUDE_DIRS, peerPort } from './types'

const statuses = new Map<string, HandoffStatus>()
const active = new Set<string>()
let server: PeerServer | null = null
let devicesHint: string | null = null
let timer: NodeJS.Timeout | null = null

function setStatus(s: HandoffStatus): void {
  statuses.set(s.projectId, s)
  emitUi({ type: 'handoff.progress', projectId: s.projectId, phase: s.phase, percent: s.percent, detail: s.detail ?? undefined })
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
  await fetchHello(baseUrl, { timeoutMs: 4000 }).catch(() => {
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
  setStatus({ projectId, phase: 'transferring', percent: 5, targetDevice: getCtx().deviceName, detail: `Rückholung von ${device.name} angefordert` })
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
        onProgress: (projectId, phase, percent, detail) => setStatus({ projectId, phase, percent, targetDevice: deviceName, detail: detail ?? null }),
        onImported: async (result, _from, sourceDevice) => {
          repo.addEvent('handoff.received', { source: sourceDevice, threads: result.resumeThreadIds, warnings: result.warnings }, result.projectId)
          emitUi({ type: 'projects.changed' })
          emitUi({ type: 'project.updated', projectId: result.projectId })
          for (const id of result.resumeThreadIds) await resumeThread(id, `Fortgesetzt nach Gerätewechsel von ${sourceDevice}`).catch((err) => console.error('[handoff] Fortsetzen:', err))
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
