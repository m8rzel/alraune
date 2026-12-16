// IPC des Gerätewechsels: devices.list/refresh, handoff.start/status/reclaim.
import { getRepo } from '../context'
import { handle } from '../ipc/handle'
import { getHandoffStatus, reclaimProject, refreshDeviceList, startHandoff } from './service'

export function registerHandoffIpc(): void {
  handle('devices.list', () => getRepo().listDevices())
  handle('devices.refresh', () => refreshDeviceList())
  handle('handoff.start', (projectId, deviceId) => startHandoff(projectId, deviceId))
  handle('handoff.status', (projectId) => getHandoffStatus(projectId))
  handle('handoff.reclaim', (projectId) => reclaimProject(projectId))
}
