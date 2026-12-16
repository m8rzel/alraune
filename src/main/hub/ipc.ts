// IPC und Hintergrunddienste für Bibliothek, Docs, geplante Aufgaben, Connectors. Wird in src/main/index.ts aufgerufen.
import { BrowserWindow, dialog, safeStorage, shell } from 'electron'
import { handle } from '../ipc/handle'
import { applyImport, scanImportCandidates } from './connector-import'
import { needsRefresh, refreshConnectorToken, setOAuthUrlOpener, signInConnector, signOutConnector } from './connector-oauth'
import { checkConnector, deleteConnector, listConnectors, saveConnector, setConnectorEnabled, setSecretCipher } from './connectors'
import { addDocComment, createDoc, listDocComments, listDocs, listDocVersions, resolveDocComment, restoreDoc, saveDoc, sendDocComment } from './docs'
import {
  addComment,
  importFile,
  importLink,
  listComments,
  listHubArtifacts,
  listVersions,
  restoreVersion,
  setSource,
  uploadVersion,
  versionPreview
} from './library'
import { deleteSchedule, listSchedules, runScheduleNow, saveSchedule, setScheduleEnabled } from './scheduler'

/** Werte von Connectors über den Schlüsselbund (safeStorage) verschlüsseln. */
function installSafeStorageCipher(): void {
  setSecretCipher({
    encrypt(plain) {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Verschlüsselung ist nicht verfügbar – Werte können nicht sicher gespeichert werden')
      return 'ss:' + safeStorage.encryptString(plain).toString('base64')
    },
    decrypt(stored) {
      if (!stored.startsWith('ss:')) throw new Error('Unbekanntes Speicherformat')
      return safeStorage.decryptString(Buffer.from(stored.slice(3), 'base64'))
    }
  })
}

export function registerHubIpc(): void {
  installSafeStorageCipher()
  // OAuth-Anmeldung im Standardbrowser des Nutzers (nur http/https)
  setOAuthUrlOpener(async (url) => {
    if (!/^https?:\/\//i.test(url)) throw new Error('Anmeldeseite hat keine http(s)-Adresse')
    await shell.openExternal(url)
  })

  // ---------- Bibliothek ----------
  handle('hub.artifacts.list', (projectId) => listHubArtifacts(projectId))
  handle('hub.artifacts.pickFile', async (opts) => {
    const win = BrowserWindow.getFocusedWindow()
    const o: Electron.OpenDialogOptions = {
      properties: ['openFile'],
      title: opts?.htmlOnly ? 'HTML-Datei wählen' : 'Datei wählen',
      filters: opts?.htmlOnly ? [{ name: 'HTML', extensions: ['html', 'htm'] }] : undefined
    }
    const res = win ? await dialog.showOpenDialog(win, o) : await dialog.showOpenDialog(o)
    return res.canceled ? null : (res.filePaths[0] ?? null)
  })
  handle('hub.artifacts.importFile', (input) => importFile(input))
  handle('hub.artifacts.importLink', (input) => importLink(input))
  handle('hub.artifacts.setSource', (id, source) => setSource(id, source))
  handle('hub.artifacts.versions', (id) => listVersions(id))
  handle('hub.artifacts.uploadVersion', (id, filePath, note) => uploadVersion(id, filePath, note))
  handle('hub.artifacts.restoreVersion', (id, version) => restoreVersion(id, version))
  handle('hub.artifacts.versionPreview', (id, version) => versionPreview(id, version))
  handle('hub.artifacts.comments', (id) => listComments(id))
  handle('hub.artifacts.comment', (id, body) => addComment(id, body))

  // ---------- Docs ----------
  handle('hub.docs.list', (projectId) => listDocs(projectId))
  handle('hub.docs.create', (projectId, title) => createDoc(projectId, title))
  handle('hub.docs.save', (docId, patch) => saveDoc(docId, patch))
  handle('hub.docs.versions', (docId) => listDocVersions(docId))
  handle('hub.docs.restore', (docId, version) => restoreDoc(docId, version))
  handle('hub.docs.comments', (docId) => listDocComments(docId))
  handle('hub.docs.comment', (input) => addDocComment(input))
  handle('hub.docs.resolveComment', (id, resolved) => resolveDocComment(id, resolved))
  handle('hub.docs.sendComment', (id, threadId) => sendDocComment(id, threadId))

  // ---------- Geplante Aufgaben ----------
  handle('hub.schedules.list', (projectId) => listSchedules(projectId))
  handle('hub.schedules.save', (input) => saveSchedule(input))
  handle('hub.schedules.setEnabled', (id, enabled) => setScheduleEnabled(id, enabled))
  handle('hub.schedules.runNow', (id) => runScheduleNow(id))
  handle('hub.schedules.delete', (id) => {
    deleteSchedule(id)
  })

  // ---------- Connectors ----------
  handle('hub.connectors.list', () => listConnectors())
  handle('hub.connectors.save', (input) => saveConnector(input))
  handle('hub.connectors.setEnabled', (id, enabled) => setConnectorEnabled(id, enabled))
  handle('hub.connectors.check', async (id) => {
    // OAuth: abgelaufenes Token vorher auffrischen (Fehler landen im Zustand, die Prüfung zeigt dann 401)
    if (needsRefresh(id)) await refreshConnectorToken(id).catch(() => undefined)
    return checkConnector(id)
  })
  handle('hub.connectors.importScan', () => scanImportCandidates())
  handle('hub.connectors.importApply', (ids) => applyImport(ids))
  handle('hub.connectors.oauthSignIn', (id) => signInConnector(id))
  handle('hub.connectors.oauthSignOut', (id) => signOutConnector(id))
  handle('hub.connectors.delete', (id) => {
    deleteConnector(id)
  })
}
