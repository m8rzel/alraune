// IPC für Speicherort, Schlüssel und Sync (sync.*). Startet den Abgleich nur, wenn ein Server eingerichtet ist.
import { app, BrowserWindow, dialog, safeStorage, shell } from 'electron'
import QRCode from 'qrcode'
import { emitUi, internal } from '../bus'
import { resolveCloudUrl } from '@shared/cloud'
import { openExternal } from '../external'
import { getCtx, getRepo } from '../context'
import { handle } from '../ipc/handle'
import type { UiEvent } from '@shared/types'
import { b64, identityId, sodium, unb64, type MemberWire } from '@protocol'
import { projectAuthorVerdicts } from './author-sig'
import { SyncEngine } from './engine'
import { KNOWN_KEYS } from './share'
import { recoveryKitHtml, saveKitPdf } from './recovery-kit'
import { registerShareIpc } from './share-ipc'
import { startRoomRelay } from './room-relay'
import { overviewHtml, parseManifest } from '../hub/design'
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

/** Signaturschlüssel der Mitglieder eines Bereichs (Konto → signPublic), kurz zwischengespeichert: die Autorenzeile lädt bei jeder neuen Nachricht */
interface MemberDirectory {
  keys: Map<string, string>
  emails: Record<string, string>
}
const memberCache = new Map<string, { at: number; dir: MemberDirectory }>()
async function memberDirectory(e: SyncEngine, spaceId: string): Promise<MemberDirectory> {
  const hit = memberCache.get(spaceId)
  if (hit && Date.now() - hit.at < 60_000) return hit.dir
  const keys = new Map<string, string>()
  const emails: Record<string, string> = {}
  try {
    const list = await e.http().req<MemberWire[]>('GET', `/v1/spaces/${encodeURIComponent(spaceId)}/members`)
    // Nur Identitäten, deren Kennung zum Schlüssel passt (wie ShareService.remember)
    for (const m of list) emails[m.account] = m.email
    for (const m of list) if (m.identity && (await identityId(unb64(m.identity.signPublic)).catch(() => '')) === m.identity.id) keys.set(m.account, m.identity.signPublic)
  } catch {
    return hit?.dir ?? { keys, emails }
  }
  const dir = { keys, emails }
  memberCache.set(spaceId, { at: Date.now(), dir })
  return dir
}

export function registerSyncIpc(): void {
  installVaultCipher()
  const ctx = getCtx()
  const e = new SyncEngine({
    repo: getRepo(),
    dataDir: ctx.dataDir,
    deviceName: ctx.deviceName,
    cloudUrl: resolveCloudUrl(process.env),
    openExternal: (u) => openExternal(u),
    designOverview: (m) => {
      try {
        return overviewHtml(parseManifest(JSON.stringify(m)))
      } catch {
        return '<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"></head><body></body></html>\n'
      }
    },
    emitStatus: () => emitUi({ type: 'sync.updated' }),
    emitTransfers: () => emitUi({ type: 'sync.transfers' }),
    emitProgress: (items) => emitUi({ type: 'sync.progress', items }),
    emitApplied: (projectId, threadIds, newProject, chat) => {
      if (newProject) emitUi({ type: 'projects.changed' })
      emitUi({ type: 'project.updated', projectId })
      // Gezielt für den Projekt-Chat: project.updated kommt auch bei jeder Design-Version, Rechte-Änderung usw.
      if (chat) emitUi({ type: 'chat.changed', projectId })
      for (const threadId of threadIds) emitUi({ type: 'thread.updated', projectId, threadId })
    }
  })
  engine = e
  // Lokale Änderungen an abgeglichenen Projekten bald hochladen (eigene Ereignisse aus dem Abgleich lösen nur
  // einen idempotenten Durchlauf aus)
  internal.on('ui', (ev: UiEvent) => {
    if (ev.type === 'message.created' || ev.type === 'thread.updated' || ev.type === 'project.updated') e.touched(ev.projectId)
  })
  // Docs melden Speichern ohne Oberflächen-Ereignis (der Editor lädt sich sonst selbst neu)
  internal.on('sync.touch', (projectId: string) => e.touched(projectId))

  handle('sync.status', async () => e.status())
  handle('sync.setStorage', async (s) => {
    memberCache.clear()
    return e.setStorage(s)
  })
  handle('sync.checkServer', async (url) => e.checkServer(url))
  handle('sync.requestCode', async (email) => e.requestCode(email))
  handle('sync.verifyCode', async (code) => e.verifyCode(code))
  handle('sync.authMethods', async () => e.authMethods())
  handle('sync.oidcStart', async () => ({ userCode: (await e.oidcStart()).userCode }))
  handle('sync.oidcPoll', async () => e.oidcPoll())
  handle('sync.oidcCancel', async () => e.oidcCancel())
  handle('sync.createKey', async () => e.createKey())
  handle('sync.confirmKey', async (check) => e.confirmKey(check))
  handle('sync.cancelKey', async () => e.cancelKey())
  handle('sync.saveRecoveryPdf', async () => {
    const words = e.recoveryWords()
    if (!words) throw new Error('Das Kit gibt es nur während des Einrichtens')
    const st = e.status()
    return saveKitPdf(recoveryKitHtml(words, st.email ?? '', e.serverUrl() ?? ''), 'Wiederherstellungs-Kit sichern', 'Wiederherstellungs-Kit.pdf')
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
  handle('sync.messageAuthors', async (projectId) => {
    const me = e.phase() === 'ready' ? await e.me().catch(() => null) : null
    if (!me) return { me: null, verdicts: {}, emails: {} }
    // Reihenfolge: per Code bestätigt → auf dem Gerät bekannt (zuerst gesehen) → Mitgliederliste des Bereichs
    const verified = e.verified()
    const known = getRepo().getSetting<Record<string, { signPublic: string }>>(KNOWN_KEYS, {})
    const own = b64(me.identity.signPublic)
    const local = (account: string) => (account === me.account ? own : (verified[account]?.signPublic ?? known[account]?.signPublic))
    const s = await sodium()
    const verdicts = projectAuthorVerdicts(s, getRepo(), projectId, local)
    // Mitgliederliste (kurz zwischengespeichert): Namen kommen nur von dort, Schlüssel nur für sonst Unbekannte
    const spaceId = e.objectRow(projectId)?.space_id ?? null
    if (!spaceId || !Object.keys(verdicts).length) return { me: me.account, verdicts, emails: {} }
    const dir = await memberDirectory(e, spaceId)
    if (!Object.values(verdicts).includes('unverifiable')) return { me: me.account, verdicts, emails: dir.emails }
    return { me: me.account, verdicts: projectAuthorVerdicts(s, getRepo(), projectId, (account) => local(account) ?? dir.keys.get(account)), emails: dir.emails }
  })
  handle('sync.removeDevice', async (id) => e.removeDevice(id))
  handle('sync.setProject', async (id, on) => e.setProject(id, on))
  handle('sync.now', async () => e.syncNow())
  handle('sync.progress', async () => e.progress.list())
  handle('sync.transfers', async (opts) => {
    const o = opts && typeof opts === 'object' ? opts : {}
    return e.transfers({ projectId: typeof o.projectId === 'string' ? o.projectId : undefined, recent: o.recent === true })
  })
  handle('sync.cancelTransfer', async (id) => e.cancelTransfer(String(id)))
  handle('sync.retryTransfer', async (id) => {
    const ok = e.retryTransfer(String(id))
    if (ok) void e.syncNow()
    return ok
  })
  handle('sync.collabActivity', async (projectId) => (e.phase() === 'ready' ? e.collabActivity(projectId) : []))
  handle('sync.signOut', async () => {
    memberCache.clear()
    return e.signOut()
  })
  // Nur Speicher: Ordner wählen (Test-Instanzen: nie ein Dialog, nur LEITSTAND_TEST_STORE_DIR), verbinden, Lese-Abstand
  handle('sync.storeChooseFolder', async () => {
    if (process.env.LEITSTAND_TEST === '1') {
      const dir = process.env.LEITSTAND_TEST_STORE_DIR
      if (!dir) throw new Error('Test-Instanz: Ordner bitte als Pfad eintragen (oder LEITSTAND_TEST_STORE_DIR setzen)')
      return dir
    }
    const win = BrowserWindow.getFocusedWindow()
    const opts: Electron.OpenDialogOptions = { title: 'Ordner für den Speicher wählen', properties: ['openDirectory', 'createDirectory'] }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return r.canceled || !r.filePaths[0] ? null : r.filePaths[0]
  })
  handle('sync.storeConnect', async (t) => e.storeConnect(t))
  handle('sync.storeInterval', async (sec) => e.storeInterval(Number(sec)))
  handle('sync.migrationClearOld', async () => e.migrationClearOld())
  handle('sync.migrationDismiss', async () => e.migrationDismiss())
  // Nur Speicher hat keinen Live-Kanal: kommt die App nach vorn, gleich lesen
  app.on('browser-window-focus', () => e.focused())
  // Teilen, Links, Abo, Organisationen (Phase 2–4)
  registerShareIpc(e)
  // Räume von Live-Seiten über den Live-Kanal (nur wenn der Server sie weiterreicht)
  startRoomRelay(e)
  // Nur wenn eingerichtet: bei „Nur lokal“ bleibt alles still
  // Gestartet wird mit den übrigen Hintergrunddiensten (sync/starter.ts); beim Beenden Takt und Live-Verbindung schließen
  app.once('before-quit', () => e.stop())
}
