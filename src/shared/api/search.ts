// IPC-Kanal und Typen: globale Suche über alle Projekte (Befehls-Palette ⌘K).
// Wird in LeitstandApi (src/shared/ipc.ts) eingemischt. Nur lesend.

export type SearchHitKind = 'project' | 'thread' | 'doc' | 'artifact'

export interface SearchHit {
  kind: SearchHitKind
  id: string
  projectId: string
  projectName: string
  title: string
  /** Kurzer Ausschnitt um den Treffer (nur Docs, wenn der Inhalt passt). */
  snippet: string | null
  /** Zuletzt geändert (ISO). */
  updatedAt: string
}

export interface SearchApi {
  /** Sucht in Projektnamen, Thread-Titeln, Doc-Titeln und -Inhalten sowie Artefakt-Titeln (ohne archivierte Projekte). */
  'search.query': (query: string, opts?: { limit?: number }) => SearchHit[]
}
