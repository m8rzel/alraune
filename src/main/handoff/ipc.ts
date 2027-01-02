// IPC of the device handoff: devices.list/refresh, handoff.start/status/reclaim, remote control switch.
import type { HandoffChanges, ReplaceOptions } from '@shared/ipc'
import { getRepo } from '../context'
import { handle } from '../ipc/handle'
import { dropQueued, dropWanted, otherComputers, pairings, wantedHere } from '../hub/connector-outbox'
import { HandoffChangesError } from './changes'
import { peers } from './peers'
import { startOrAsk, tellPaused } from './question'
import { bringConnectors, bringHere, compareConnectors, devicePairingCode, getHandoffStatus, isRemoteEnabled, pairDevice, pinPeerProject, reclaimProject, reclaimThreads, refreshDeviceList, setRemoteEnabled, shareConnector, signInForDevice, signInHere, skipSignInForDevice, startHandoff } from './service'

/** ask: the window asks the user itself. Without it nothing is replaced: an error, for handoff.start a question card. */
async function asking(opts: ReplaceOptions | undefined, start: (replace?: string[]) => Promise<void>): Promise<HandoffChanges | null> {
  try {
    await start(opts?.replace)
    return null
  } catch (err) {
    if (opts?.ask && err instanceof HandoffChangesError) return err.changes
    throw err
  }
}

export function registerHandoffIpc(): void {
  handle('devices.list', () => getRepo().listDevices())
  handle('devices.refresh', () => refreshDeviceList())
  handle('handoff.start', async (projectId, deviceId, opts) => {
    if (opts?.ask) return asking(opts, (replace) => startHandoff(projectId, deviceId, { threadIds: opts.threadIds, moveSchedules: opts.moveSchedules, replace }))
    if ((await startOrAsk(projectId, deviceId)) === 'done') tellPaused(projectId)
    return null
  })
  handle('handoff.status', (projectId) => getHandoffStatus(projectId))
  handle('handoff.reclaim', (projectId, opts) => asking(opts, (replace) => reclaimProject(projectId, { replace, moveSchedules: opts?.moveSchedules })))
  handle('handoff.reclaimThreads', (threadIds, opts) => asking(opts, (replace) => reclaimThreads(threadIds, replace)))
  handle('peers.projects', () => peers()?.projects() ?? [])
  handle('peers.chats', () => peers()?.chats() ?? [])
  handle('peers.icons', () => peers()?.icons() ?? {})
  handle('peers.pin', (projectId, pinned) => pinPeerProject(projectId, pinned === true))
  handle('peers.bringHere', (projectId, opts) => asking(opts, (replace) => bringHere(projectId, { replace, moveSchedules: opts?.moveSchedules })))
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
