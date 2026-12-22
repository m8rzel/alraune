// IPC channel and types: global search across all projects (command palette ⌘K).
// Mixed into LeitstandApi (src/shared/ipc.ts). Read-only.

export type SearchHitKind = 'project' | 'thread' | 'doc' | 'artifact'

export interface SearchHit {
  kind: SearchHitKind
  id: string
  projectId: string
  projectName: string
  title: string
  /** Short excerpt around the hit (only docs, if the content matches). */
  snippet: string | null
  /** Last modified (ISO). */
  updatedAt: string
}

export interface SearchApi {
  /** Searches project names, thread titles, doc titles and contents as well as artifact titles (without archived projects). */
  'search.query': (query: string, opts?: { limit?: number }) => SearchHit[]
}
