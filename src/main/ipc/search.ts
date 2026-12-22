// IPC for the global search (⌘K command palette). Read-only.
import { handle } from './handle'
import { searchAll } from './search-query'

export function registerSearchIpc(): void {
  handle('search.query', (query, opts) => searchAll(query, opts))
}
