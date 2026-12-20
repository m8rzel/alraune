// IPC der Live-Artefakte (Oberfläche ↔ Vermittler). Artefakt und Version ergänzt die Oberfläche für genau das iframe,
// aus dem die Nachricht kam; das Projekt bestimmt der Vermittler selbst.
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

// Offene Seiten (Instanzen für Raum und Antworten) je Fenster: Fenster zu, neu geladen oder abgestürzt → Instanzen weg.
// Das Aufräumen in React allein reicht nicht (Cmd+W lässt die App laufen, ein Reload räumt nicht auf).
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
  // Geplantes Auffrischen läuft im Takt der Zeitpläne (30 s), nur solange die App läuft
  onSchedulerTick(() => refreshLiveArtifacts())
  handle('hub.runtime.log', (artifactId) => readLog(artifactId))
  handle('hub.runtime.writeSetting', () => readLiveWriteSetting(getRepo()))
  handle('hub.runtime.setWriteSetting', (v) => writeLiveWriteSetting(getRepo(), v))
  handle('hub.runtime.secrets.list', () => listSecrets())
  handle('hub.runtime.secrets.save', (input) => saveSecret(input))
  handle('hub.runtime.secrets.remove', (name) => removeSecret(name))
  app.on('will-quit', () => void closeRuntimeClients())
}
