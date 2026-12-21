// IPC-Kanäle für Oberflächen-Funktionen: Darstellung, Konto, Dateiauswahl, Finder, kürzlich genutzte Repos, Projekt löschen.
// Wird in LeitstandApi (src/shared/ipc.ts) eingemischt.
import type { Project } from '../types'
import type { Locale } from '../i18n'

export type ThemeSource = 'system' | 'light' | 'dark'

export interface AccountInfo {
  /** Kurzname des macOS-Kontos, z. B. „marcel“. */
  userName: string
  /** Voller Name aus dem macOS-Konto, null = nicht lesbar. */
  fullName: string | null
}

export interface RecentRepo {
  path: string
  name: string
  /** Letzte Änderung am Git-Stand (ISO). */
  updatedAt: string
}

export interface AttachmentImport {
  /** Ursprünglicher Pfad (bzw. Name bei Daten ohne Pfad). */
  source: string
  /** Pfad der Kopie, wenn es geklappt hat. */
  path?: string
  name: string
  size?: number
  error?: string
}

export interface AttachmentInfo {
  path: string
  exists: boolean
  size: number | null
  type: 'image' | 'pdf' | 'text' | 'file'
  pages: number | null
}

export type AttachmentPreview = { type: 'image'; dataUrl: string } | { type: 'text'; text: string; truncated: boolean } | { type: 'pdf'; url: string }

export interface UiApi {
  /** Setzt nativeTheme.themeSource, damit prefers-color-scheme und native Elemente folgen. */
  'ui.setThemeSource': (source: ThemeSource) => void
  /** Language of the app (Settings → General); the main process stores it for menus, notifications and agents. */
  'ui.setLocale': (locale: Locale) => Locale
  'ui.account': () => AccountInfo
  /** Dateiauswahl für Anhänge im Composer. Leere Liste = abgebrochen. */
  'ui.pickFiles': (kind: 'files' | 'images') => string[]
  /**
   * Kopiert Dateien in den Anhang-Ordner von Leitstand, damit sie nicht verschwinden, wenn das Original gelöscht wird.
   * Keine Größengrenze; fehlende oder unlesbare Dateien (oder volle Platte) kommen mit error zurück.
   */
  /** projectId: Ablage je Projekt (zieht beim Gerätewechsel mit); ohne = gemeinsamer Ordner. */
  'attachments.import': (paths: string[], projectId?: string | null) => AttachmentImport[]
  /**
   * Eingefügte oder gezogene Daten ohne Pfad (z. B. Screenshot aus der Zwischenablage) in Stücken speichern:
   * dataStart → dataAppend (je höchstens ATTACHMENT_DATA_CHUNK Byte, der Reihe nach) → dataFinish; bei Fehlern dataAbort.
   */
  'attachments.dataStart': (name: string, projectId?: string | null) => { id: string } | { error: string }
  'attachments.dataAppend': (id: string, chunk: Uint8Array) => boolean
  'attachments.dataFinish': (id: string) => AttachmentImport
  'attachments.dataAbort': (id: string) => void
  /** Größe, Typ, Seitenzahl (PDF) und ob die Datei noch da ist. */
  'attachments.info': (paths: string[]) => AttachmentInfo[]
  /** Vorschau: Bild als data-URL, Text als Auszug; sonst null (dann öffnen). */
  'attachments.preview': (path: string) => AttachmentPreview | null
  /** Öffnet die Datei mit dem Standardprogramm – nur Dokument- und Bildtypen, nie Programme oder Skripte. */
  'attachments.open': (path: string) => boolean
  /** Zeigt eine angehängte Datei im Finder (nur Dateien; öffnet nichts). */
  'attachments.reveal': (path: string) => boolean
  /** Zeigt eine Datei oder einen Ordner im Finder. false = existiert nicht. */
  'ui.revealPath': (path: string) => boolean
  /** Schließt das Fenster (⌘W, wenn kein Inhalts-Tab offen ist). */
  'ui.closeWindow': () => void
  /** Öffnet einen Ordner im Finder (nur Ordner, keine Dateien). */
  'ui.openFolder': (path: string) => boolean
  /** Git-Repos in üblichen Entwicklungsordnern, neueste zuerst, ohne bestehende Projekte. */
  'ui.recentRepos': () => RecentRepo[]
  /** Archivierte Projekte (projects.list liefert nur aktive). */
  'projects.listArchived': () => Project[]
  /** Löscht ein Projekt samt Threads, Chat und Memory aus Leitstand. Der Ordner auf der Platte bleibt. */
  'projects.delete': (projectId: string) => void
}
