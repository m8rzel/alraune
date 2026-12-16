// IPC für die globale Suche (⌘K-Befehlspalette). Nur lesend.
import { handle } from './handle'
import { searchAll } from './search-query'

export function registerSearchIpc(): void {
  handle('search.query', (query, opts) => searchAll(query, opts))
}
