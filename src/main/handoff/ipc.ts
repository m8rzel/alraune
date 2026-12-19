// IPC des Gerätewechsels: devices.list/refresh, handoff.start/status/reclaim, Schalter der Fernsteuerung.
import { getRepo } from '../context'
import { handle } from '../ipc/handle'
import { getHandoffStatus, isRemoteEnabled, reclaimProject, reclaimThreads, refreshDeviceList, setRemoteEnabled, startHandoff } from './service'

export function registerHandoffIpc(): void {
  handle('devices.list', () => getRepo().listDevices())
  handle('devices.refresh', () => refreshDeviceList())
  handle('handoff.start', (projectId, deviceId, opts) => startHandoff(projectId, deviceId, opts ?? {}))
  handle('handoff.status', (projectId) => getHandoffStatus(projectId))
  handle('handoff.reclaim', (projectId) => reclaimProject(projectId))
  handle('handoff.reclaimThreads', (threadIds) => reclaimThreads(threadIds))
  handle('remote.enabled', () => isRemoteEnabled())
  handle('remote.setEnabled', (on) => setRemoteEnabled(on === true))
}
