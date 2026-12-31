// IPC of the device handoff: devices.list/refresh, handoff.start/status/reclaim, remote control switch.
import { getRepo } from '../context'
import { handle } from '../ipc/handle'
import { peers } from './peers'
import { bringHere, getHandoffStatus, isRemoteEnabled, pinPeerProject, reclaimProject, reclaimThreads, refreshDeviceList, setRemoteEnabled, startHandoff } from './service'

export function registerHandoffIpc(): void {
  handle('devices.list', () => getRepo().listDevices())
  handle('devices.refresh', () => refreshDeviceList())
  handle('handoff.start', (projectId, deviceId, opts) => startHandoff(projectId, deviceId, opts ?? {}))
  handle('handoff.status', (projectId) => getHandoffStatus(projectId))
  handle('handoff.reclaim', (projectId) => reclaimProject(projectId))
  handle('handoff.reclaimThreads', (threadIds) => reclaimThreads(threadIds))
  handle('peers.projects', () => peers()?.projects() ?? [])
  handle('peers.chats', () => peers()?.chats() ?? [])
  handle('peers.icons', () => peers()?.icons() ?? {})
  handle('peers.pin', (projectId, pinned) => pinPeerProject(projectId, pinned === true))
  handle('peers.bringHere', (projectId) => bringHere(projectId))
  handle('remote.enabled', () => isRemoteEnabled())
  handle('remote.setEnabled', (on) => setRemoteEnabled(on === true))
}
