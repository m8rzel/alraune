// Speicherort für Geteiltes, Schlüssel und Sync (src/main/sync/). Wird in LeitstandApi (src/shared/ipc.ts) eingemischt.
// „Nur lokal“ ist der Standard und heißt: kein Netzverkehr, kein Schlüssel-Dialog – genau das bisherige Verhalten.

export type StorageMode = 'local' | 'server' | 'cloud'

export interface StorageSetting {
  mode: StorageMode
  /** Adresse des eigenen Servers (nur bei mode 'server') */
  url: string | null
}

export type SyncPhase =
  /** Nur lokal: nichts verbunden */
  | 'off'
  /** Server eingetragen, noch nicht angemeldet */
  | 'signed_out'
  /** Anmeldecode verschickt, wartet auf Eingabe */
  | 'code_sent'
  /** Angemeldet, aber noch kein Schlüssel auf dem Konto: Einrichten */
  | 'needs_setup'
  /** Konto hat einen Schlüssel, dieses Gerät noch nicht: koppeln oder Wiederherstellungs-Schlüssel */
  | 'needs_key'
  /** Bereit */
  | 'ready'

export interface SyncStatus {
  storage: StorageSetting
  phase: SyncPhase
  /** Für die gehostete Cloud: gibt es den Dienst schon (Adresse konfiguriert)? */
  cloudAvailable: boolean
  email: string | null
  /** Kurze Kennung des Personen-Schlüssels (zum Vergleichen) */
  identityId: string | null
  deviceName: string
  online: boolean
  lastSyncAt: string | null
  /** Letzter Fehler in Klartext für Menschen (kein Rohtext) */
  error: string | null
  /** Projekte, die auf den eigenen Geräten synchronisiert werden */
  projects: { id: string; name: string; since: string }[]
}

export interface SyncDevice {
  id: string
  name: string
  createdAt: string
  lastSeenAt: string | null
  current: boolean
}

export interface SyncApi {
  'sync.status': () => SyncStatus
  /** Speicherort wechseln; zurück auf „Nur lokal“ trennt nur, lokale Daten bleiben vollständig */
  'sync.setStorage': (s: StorageSetting) => SyncStatus
  /** Server prüfen, ohne etwas zu speichern; Fehlertext oder null */
  'sync.checkServer': (url: string) => string | null
  'sync.requestCode': (email: string) => void
  'sync.verifyCode': (code: string) => SyncStatus
  /** Neuen Wiederherstellungs-Schlüssel erzeugen – die Wörter gibt es genau einmal, gespeichert wird nur der Schlüssel */
  'sync.createKey': () => { words: string[] }
  /** Einrichten abschließen: Wörter zur Kontrolle (3 zufällige Stellen) */
  'sync.confirmKey': (check: Record<number, string>) => SyncStatus
  /** Abbrechen vor dem Bestätigen: erzeugter Schlüssel wird verworfen */
  'sync.cancelKey': () => void
  /** Wiederherstellungs-Kit als PDF sichern (Speichern-Dialog); nur während des Einrichtens */
  'sync.saveRecoveryPdf': () => boolean
  /** Auf neuem Gerät: mit den 24 Wörtern wiederherstellen */
  'sync.restore': (words: string) => SyncStatus
  /** Neues Gerät: Kopplung beginnen → Text für QR/Einfügen (der Vergleichscode kommt erst über pairPoll) */
  'sync.pairStart': () => { text: string; qr: string }
  /** Neues Gerät: weiter warten → code, sobald das alte Gerät den Text hat; done = gekoppelt */
  'sync.pairPoll': () => { done: boolean; code: string | null }
  'sync.pairCancel': () => void
  /** Neues Gerät: Code stimmt mit dem anderen Gerät überein (erst danach wird die Antwort übernommen) */
  'sync.pairConfirm': () => boolean
  /** Altes Gerät: Kopplungs-Text prüfen (wiederholt aufrufen) → Vergleichscode, sobald das neue Gerät geantwortet hat */
  'sync.pairInspect': (text: string) => { code: string | null; server: string }
  /** Altes Gerät: nach Code-Vergleich freigeben */
  'sync.pairApprove': (text: string) => boolean
  'sync.devices': () => SyncDevice[]
  'sync.removeDevice': (id: string) => boolean
  /** Projekt auf den eigenen Geräten synchronisieren (an/aus); aus = nichts wird gelöscht */
  'sync.setProject': (projectId: string, on: boolean) => SyncStatus
  'sync.now': () => SyncStatus
  'sync.signOut': () => SyncStatus
}
