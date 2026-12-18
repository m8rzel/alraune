// IPC für Speicherort, Schlüssel und Sync (sync.*). Startet den Abgleich nur, wenn ein Server eingerichtet ist.
import { app, BrowserWindow, dialog, safeStorage } from 'electron'
import QRCode from 'qrcode'
import { emitUi, internal } from '../bus'
import { getCtx, getRepo } from '../context'
import { handle } from '../ipc/handle'
import type { UiEvent } from '@shared/types'
import { SyncEngine } from './engine'
import { printRecoveryKit, recoveryKitHtml } from './recovery-kit'
import { registerShareIpc } from './share-ipc'
import { setVaultCipher, testVaultCipher } from './vault'

let engine: SyncEngine | null = null

export function syncEngine(): SyncEngine | null {
  return engine
}

/** Geheimnisse über den Schlüsselbund; in Testinstanzen nicht (kein Schlüsselbund-Dialog) */
function installVaultCipher(): void {
  // Klartext-Kodierung nur in ungepackten Testinstanzen; die gepackte App nutzt immer den Schlüsselbund
  if (process.env.LEITSTAND_TEST === '1' && !app.isPackaged) return void setVaultCipher(testVaultCipher)
  setVaultCipher({
    encrypt(plain) {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Der Schlüsselbund ist nicht verfügbar – Schlüssel können nicht sicher gespeichert werden')
      return 'ss:' + safeStorage.encryptString(plain).toString('base64')
    },
    decrypt(stored) {
      if (!stored.startsWith('ss:')) throw new Error('Unbekanntes Speicherformat')
      return safeStorage.decryptString(Buffer.from(stored.slice(3), 'base64'))
    }
  })
}

export function registerSyncIpc(): void {
  installVaultCipher()
  const ctx = getCtx()
  const e = new SyncEngine({
    repo: getRepo(),
    dataDir: ctx.dataDir,
    deviceName: ctx.deviceName,
    cloudUrl: process.env.LEITSTAND_CLOUD_URL || null,
    emitStatus: () => emitUi({ type: 'sync.updated' }),
    emitApplied: (projectId, threadIds, newProject) => {
      if (newProject) emitUi({ type: 'projects.changed' })
      emitUi({ type: 'project.updated', projectId })
      for (const threadId of threadIds) emitUi({ type: 'thread.updated', projectId, threadId })
    }
  })
  engine = e
  // Lokale Änderungen an abgeglichenen Projekten bald hochladen (eigene Ereignisse aus dem Abgleich lösen nur
  // einen idempotenten Durchlauf aus)
  internal.on('ui', (ev: UiEvent) => {
    if (ev.type === 'message.created' || ev.type === 'thread.updated' || ev.type === 'project.updated') e.touched(ev.projectId)
  })

  handle('sync.status', async () => e.status())
  handle('sync.setStorage', async (s) => e.setStorage(s))
  handle('sync.checkServer', async (url) => e.checkServer(url))
  handle('sync.requestCode', async (email) => e.requestCode(email))
  handle('sync.verifyCode', async (code) => e.verifyCode(code))
  handle('sync.createKey', async () => e.createKey())
  handle('sync.confirmKey', async (check) => e.confirmKey(check))
  handle('sync.cancelKey', async () => e.cancelKey())
  handle('sync.saveRecoveryPdf', async () => {
    const words = e.recoveryWords()
    if (!words) throw new Error('Das Kit gibt es nur während des Einrichtens')
    const st = e.status()
    const win = BrowserWindow.getFocusedWindow()
    const opts = { title: 'Wiederherstellungs-Kit sichern', defaultPath: 'Wiederherstellungs-Kit.pdf', filters: [{ name: 'PDF', extensions: ['pdf'] }] }
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return false
    await printRecoveryKit(recoveryKitHtml(words, st.email ?? '', e.serverUrl() ?? ''), r.filePath)
    return true
  })
  handle('sync.restore', async (words) => e.restore(words))
  handle('sync.pairStart', async () => {
    const p = await e.pairStart()
    return { ...p, qr: await QRCode.toDataURL(p.text, { margin: 1, width: 320, errorCorrectionLevel: 'M' }) }
  })
  handle('sync.pairPoll', async () => e.pairPoll())
  handle('sync.pairCancel', async () => e.pairCancel())
  handle('sync.pairConfirm', async () => e.pairConfirm())
  handle('sync.pairInspect', async (text) => e.pairInspect(text))
  handle('sync.pairApprove', async (text) => e.pairApprove(text))
  handle('sync.devices', async () => e.devices())
  handle('sync.removeDevice', async (id) => e.removeDevice(id))
  handle('sync.setProject', async (id, on) => e.setProject(id, on))
  handle('sync.now', async () => e.syncNow())
  handle('sync.signOut', async () => e.signOut())
  // Teilen, Links, Abo, Organisationen (Phase 2–4)
  registerShareIpc(e)
  // Nur wenn eingerichtet: bei „Nur lokal“ bleibt alles still
  // Gestartet wird mit den übrigen Hintergrunddiensten (sync/starter.ts); beim Beenden Takt und Live-Verbindung schließen
  app.once('before-quit', () => e.stop())
}
