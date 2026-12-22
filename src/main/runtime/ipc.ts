// IPC of the live artifacts (UI ↔ broker). The UI adds artifact and version for exactly the iframe
// the message came from; the broker determines the project itself.
import { app, type WebContents } from 'electron'
import { handle, handleWithSender } from '../ipc/handle'
import { closeRuntimeInstance, confirmRuntimeWrite, refreshLiveArtifacts, revokeRuntimeConsent, runtimeCall, runtimeInfo, saveRuntimeConsent, setRuntimeRefresh } from './broker'
import { onSchedulerTick } from '../hub/scheduler'
import { closeRuntimeClients } from './client'
import { initDatastore } from './datastore'
import { readLog } from './store'
import { listSecrets, removeSecret, saveSecret } from './secrets'
import { getRepo } from '../context'
import { readLiveWriteSetting, writeLiveWriteSetting } from '../sync/artifact-policy'

// Open pages (instances for room and answers) per window: window closed, reloaded or crashed → instances gone.
// Cleanup in React alone is not enough (Cmd+W leaves the app running, a reload doesn't clean up).
const INSTANCE_OPS = new Set(['room.join', 'room.emit', 'room.presence', 'ask'])
const byWindow = new Map<number, Set<string>>()
function track(sender: WebContents | null, req: unknown): void {
  const r = req as { op?: unknown; instance?: unknown } | null
  if (!sender || !r || typeof r.instance !== 'string' || !INSTANCE_OPS.has(String(r.op))) return
  let set = byWindow.get(sender.id)
  if (!set) {
    const id = sender.id
    byWindow.set(id, (set = new Set()))
    const gone = (): void => {
      for (const inst of byWindow.get(id) ?? []) closeRuntimeInstance(inst)
      byWindow.get(id)?.clear()
    }
    sender.once('destroyed', () => {
      gone()
      byWindow.delete(id)
    })
    sender.on('render-process-gone', gone)
    sender.on('did-start-navigation', (d: { isMainFrame?: boolean; isSameDocument?: boolean }) => {
      if (d?.isMainFrame && !d.isSameDocument) gone()
    })
  }
  set.add(r.instance)
}

export function registerRuntimeIpc(): void {
  initDatastore()
  handle('hub.runtime.info', (artifactId, version) => runtimeInfo(artifactId, version))
  handleWithSender('hub.runtime.call', (sender, artifactId, version, req) => {
    track(sender, req)
    return runtimeCall(artifactId, version, req)
  })
  handle('hub.runtime.consent', (artifactId, version, decision) => saveRuntimeConsent(artifactId, version, decision))
  handle('hub.runtime.confirmWrite', (artifactId, version, decision) => confirmRuntimeWrite(artifactId, version, decision))
  handleWithSender('hub.runtime.closeInstance', (sender, instance) => {
    if (sender && typeof instance === 'string') byWindow.get(sender.id)?.delete(instance)
    closeRuntimeInstance(instance)
  })
  handle('hub.runtime.revoke', (artifactId) => revokeRuntimeConsent(artifactId))
  handle('hub.runtime.setRefresh', (artifactId, version, everyMin) => setRuntimeRefresh(artifactId, version, everyMin))
  // Scheduled refreshing runs at the schedules' tick (30 s), only while the app is running
  onSchedulerTick(() => refreshLiveArtifacts())
  handle('hub.runtime.log', (artifactId) => readLog(artifactId))
  handle('hub.runtime.writeSetting', () => readLiveWriteSetting(getRepo()))
  handle('hub.runtime.setWriteSetting', (v) => writeLiveWriteSetting(getRepo(), v))
  handle('hub.runtime.secrets.list', () => listSecrets())
  handle('hub.runtime.secrets.save', (input) => saveSecret(input))
  handle('hub.runtime.secrets.remove', (name) => removeSecret(name))
  app.on('will-quit', () => void closeRuntimeClients())
}
