// Speicherort für Geteiltes, Schlüssel und Sync (src/main/sync/). Wird in LeitstandApi (src/shared/ipc.ts) eingemischt.
// „Nur lokal“ ist der Standard und heißt: kein Netzverkehr, kein Schlüssel-Dialog – genau das bisherige Verhalten.

export type StorageMode = 'local' | 'storage' | 'server' | 'cloud'

/** „Nur Speicher“: wohin die eigenen Geräte ihre verschlüsselten Logs legen (ohne Geheimnisse) */
export type StoreTarget =
  | { kind: 'folder'; path: string }
  | { kind: 's3'; endpoint: string; region: string; bucket: string; prefix: string; pathStyle: boolean; accessKeyId: string }

/** Eingabe beim Verbinden; das S3-Geheimnis geht nur hinein (verschlüsselt im Schlüsselbund), nie zurück */
export type StoreTargetInput = StoreTarget | (Extract<StoreTarget, { kind: 's3' }> & { secretAccessKey: string })

export interface StoreStatus {
  target: StoreTarget | null
  /** Abstand zwischen zwei Lesedurchgängen in Sekunden */
  intervalSec: number
  /** Bekannte eigene Geräte im Speicher (ohne dieses) */
  otherDevices: number
  /** Hinweise zu einzelnen Geräten (verändert, zurückgesetzt, Daten fehlen noch) */
  warnings: string[]
}

/** Nach einem Wechsel des Speicherorts: was am neuen Ort von selbst wieder eingeschaltet wird, und ob der alte geleert werden kann */
export interface StorageMigration {
  from: StorageMode
  projects: number
  /** Alter Speicher („Nur Speicher“) lässt sich auf Wunsch leeren */
  canClearOld: boolean
  oldLabel: string | null
}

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
  /** Konto beim Server zum Löschen vorgemerkt (Karenzzeit): kein Abgleich; `error` nennt Datum und Weg zum Zurücknehmen */
  deletionPending?: boolean
  /** Projekte, die auf den eigenen Geräten synchronisiert werden */
  projects: { id: string; name: string; since: string }[]
  /** Nur bei „Nur Speicher“ */
  store?: StoreStatus | null
  /** Umzug zwischen Speicherorten (falls einer läuft) */
  migration?: StorageMigration | null
}

/** Übertragung eines abgeglichenen Anhangs (verschlüsselt in Teilen über den Sync-Server) */
export interface SyncTransfer {
  /** Blob-Kennung beim Server */
  id: string
  direction: 'up' | 'down'
  projectId: string
  messageId: string
  name: string
  /** Größe der Datei in Byte */
  size: number
  /** schon übertragen (Byte, ungefähr: in ganzen Teilen) */
  done: number
  /** pending: wartet · running: läuft · done: fertig · skipped: zu groß, bleibt lokal */
  state: 'pending' | 'running' | 'done' | 'cancelled' | 'failed' | 'skipped'
  error: string | null
  /** letzte Änderung (ISO) */
  updatedAt: string
}

/**
 * Fortschritt beim Abgleich vieler Datensätze (Nachrichten, Fäden, Änderungen an Docs/Designs) – nur gemeldet ab einer
 * Schwelle (viele Einträge oder ein Durchgang dauert länger), gedrosselt (src/main/sync/progress.ts)
 */
export interface SyncProgress {
  key: string
  /** Projekt, um das es geht; null: mehrere bzw. noch unbekannt (Anzeige nur im Sync-Status) */
  projectId: string | null
  direction: 'up' | 'down'
  done: number
  /** null: Gesamtzahl unbekannt (älterer Server, „Nur Speicher“ beim Lesen) */
  total: number | null
}

export interface SyncDevice {
  id: string
  name: string
  createdAt: string
  lastSeenAt: string | null
  current: boolean
}

/** verified: Signatur passt zum bekannten Schlüssel des Autors · unverifiable: keine Signatur oder Schlüssel unbekannt · invalid: passt nicht */
export type AuthorVerdict = 'verified' | 'unverifiable' | 'invalid'

/** Änderung von einem anderen Gerät oder einer anderen Person an einem gemeinsam bearbeiteten Doc/Design */
export interface CollabActivity {
  doc: string
  /** E-Mail laut Änderung (nicht signiert, nur zur Anzeige); null: unbekannt */
  by: string | null
  at: string
}

export interface MessageAuthors {
  /** Eigenes Konto; null ohne Sync (dann gibt es keine fremden Nachrichten) */
  me: string | null
  verdicts: Record<string, AuthorVerdict>
  /** Konto → E-Mail laut Mitgliederliste des Bereichs (Anzeige nie aus der Nachricht selbst, die schreibt der Absender) */
  emails: Record<string, string>
}

export interface SyncApi {
  'sync.status': () => SyncStatus
  /** Speicherort wechseln; zurück auf „Nur lokal“ trennt nur, lokale Daten bleiben vollständig */
  'sync.setStorage': (s: StorageSetting) => SyncStatus
  /** Server prüfen, ohne etwas zu speichern; Fehlertext oder null */
  'sync.checkServer': (url: string) => string | null
  'sync.requestCode': (email: string) => void
  'sync.verifyCode': (code: string) => SyncStatus
  /** Anmeldewege des eingestellten Servers ('email', 'oidc' …) */
  'sync.authMethods': () => string[]
  /** Anmeldung mit Firmenkonto: öffnet den Browser, liefert den Vergleichs-Code */
  'sync.oidcStart': () => { userCode: string }
  /** Abholen der Anmeldung (alle 2 s); done = angemeldet */
  'sync.oidcPoll': () => { done: boolean }
  'sync.oidcCancel': () => void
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
  /** Autoren in einem geteilten Projekt: eigenes Konto (zum Unterscheiden) und je Nachricht das Prüfergebnis der Signatur */
  'sync.messageAuthors': (projectId: string) => MessageAuthors
  'sync.removeDevice': (id: string) => boolean
  /** Projekt auf den eigenen Geräten synchronisieren (an/aus); aus = nichts wird gelöscht */
  'sync.setProject': (projectId: string, on: boolean) => SyncStatus
  'sync.now': () => SyncStatus
  /**
   * Übertragungen abgeglichener Anhänge: laufende, wartende, abgebrochene, fehlgeschlagene; recent: dazu kürzlich fertige
   * (Übersicht); projectId: alle dieses Projekts, auch erledigte (Anzeige am Verlauf).
   */
  'sync.transfers': (opts?: { projectId?: string; recent?: boolean }) => SyncTransfer[]
  /** Laufender Abgleich vieler Einträge (über der Schwelle); live über das Ereignis 'sync.progress' */
  'sync.progress': () => SyncProgress[]
  /** Übertragung abbrechen (bleibt liegen, bis sie wiederholt wird) */
  'sync.cancelTransfer': (id: string) => boolean
  /** Abgebrochene oder fehlgeschlagene Übertragung beim nächsten Abgleich neu versuchen */
  'sync.retryTransfer': (id: string) => boolean
  /** Wer in den letzten Minuten anderswo an Docs/Designs eines Projekts geändert hat (doc: 'doc:<id>' oder 'design:<id>') */
  'sync.collabActivity': (projectId: string) => CollabActivity[]
  'sync.signOut': () => SyncStatus
  /** „Nur Speicher“: Ordner über den Systemdialog wählen (Test-Instanzen: LEITSTAND_TEST_STORE_DIR, nie ein Dialog) */
  'sync.storeChooseFolder': () => string | null
  /** „Nur Speicher“: Ordner oder Bucket verbinden (prüft den Zugriff, erkennt einen vorhandenen Speicher) */
  'sync.storeConnect': (t: StoreTargetInput) => SyncStatus
  /** „Nur Speicher“: Abstand zwischen zwei Lesedurchgängen (Sekunden) */
  'sync.storeInterval': (sec: number) => SyncStatus
  /** Umzug: alten Speicher („Nur Speicher“) leeren */
  'sync.migrationClearOld': () => SyncStatus
  /** Umzug: Hinweis schließen, alten Ort unverändert lassen */
  'sync.migrationDismiss': () => SyncStatus
}
