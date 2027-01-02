// IPC of the device handoff: devices.list/refresh, handoff.start/status/reclaim, remote control switch.
import { getRepo } from '../context'
import { handle } from '../ipc/handle'
import { dropQueued, dropWanted, otherComputers, pairings, wantedHere } from '../hub/connector-outbox'
import { peers } from './peers'
import { bringConnectors, bringHere, compareConnectors, devicePairingCode, getHandoffStatus, isRemoteEnabled, pairDevice, pinPeerProject, reclaimProject, reclaimThreads, refreshDeviceList, setRemoteEnabled, shareConnector, signInForDevice, signInHere, skipSignInForDevice, startHandoff } from './service'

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
  handle('devices.pairings', () => pairings())
  handle('devices.pairingCode', (id) => devicePairingCode(id))
  handle('devices.pair', (id, code) => pairDevice(id, code))
  handle('hub.connectors.otherDevices', () => otherComputers())
  handle('hub.connectors.share', (id, force) => shareConnector(id, force === true))
  handle('hub.connectors.unshare', (id) => dropQueued(id))
  handle('hub.connectors.compare', (deviceId) => compareConnectors(deviceId))
  handle('hub.connectors.bring', (deviceId, chosen) => bringConnectors(deviceId, chosen))
  handle('hub.connectors.wanted', () => wantedHere())
  handle('hub.connectors.unwant', (deviceId) => dropWanted(deviceId))
  handle('hub.connectors.signInFor', (id, deviceId) => signInForDevice(id, deviceId))
  handle('hub.connectors.skipSignInFor', (id, deviceId) => skipSignInForDevice(id, deviceId))
  handle('hub.connectors.oauthSignIn', (id) => signInHere(id))
  handle('remote.enabled', () => isRemoteEnabled())
  handle('remote.setEnabled', (on) => setRemoteEnabled(on === true))
}
