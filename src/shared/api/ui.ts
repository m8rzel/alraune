// IPC-Kanäle für Oberflächen-Funktionen: Darstellung, Konto, Dateiauswahl, Finder, kürzlich genutzte Repos, Projekt löschen.
// Wird in LeitstandApi (src/shared/ipc.ts) eingemischt.
import type { Project } from '../types'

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

export interface UiApi {
  /** Setzt nativeTheme.themeSource, damit prefers-color-scheme und native Elemente folgen. */
  'ui.setThemeSource': (source: ThemeSource) => void
  'ui.account': () => AccountInfo
  /** Dateiauswahl für Anhänge im Composer. Leere Liste = abgebrochen. */
  'ui.pickFiles': (kind: 'files' | 'images') => string[]
  /** Zeigt eine Datei oder einen Ordner im Finder. false = existiert nicht. */
  'ui.revealPath': (path: string) => boolean
  /** Öffnet einen Ordner im Finder (nur Ordner, keine Dateien). */
  'ui.openFolder': (path: string) => boolean
  /** Git-Repos in üblichen Entwicklungsordnern, neueste zuerst, ohne bestehende Projekte. */
  'ui.recentRepos': () => RecentRepo[]
  /** Archivierte Projekte (projects.list liefert nur aktive). */
  'projects.listArchived': () => Project[]
  /** Löscht ein Projekt samt Threads, Chat und Memory aus Leitstand. Der Ordner auf der Platte bleibt. */
  'projects.delete': (projectId: string) => void
}
