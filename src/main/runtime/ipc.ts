// IPC der Live-Artefakte (Oberfläche ↔ Vermittler). Artefakt und Version ergänzt die Oberfläche für genau das iframe,
// aus dem die Nachricht kam; das Projekt bestimmt der Vermittler selbst.
import { app } from 'electron'
import { handle } from '../ipc/handle'
import { confirmRuntimeWrite, revokeRuntimeConsent, runtimeCall, runtimeInfo, saveRuntimeConsent } from './broker'
import { closeRuntimeClients } from './client'
import { initDatastore } from './datastore'
import { readLog } from './store'

export function registerRuntimeIpc(): void {
  initDatastore()
  handle('hub.runtime.info', (artifactId, version) => runtimeInfo(artifactId, version))
  handle('hub.runtime.call', (artifactId, version, req) => runtimeCall(artifactId, version, req))
  handle('hub.runtime.consent', (artifactId, version, decision) => saveRuntimeConsent(artifactId, version, decision))
  handle('hub.runtime.confirmWrite', (artifactId, version, decision) => confirmRuntimeWrite(artifactId, version, decision))
  handle('hub.runtime.revoke', (artifactId) => revokeRuntimeConsent(artifactId))
  handle('hub.runtime.log', (artifactId) => readLog(artifactId))
  app.on('will-quit', () => void closeRuntimeClients())
}
