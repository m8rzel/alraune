// Reports what only this window knows about the sidebar (own order, symbols, opened artifacts) to the main process,
// which hands it to the phone app (shared/api/sidebar.ts).
import { useEffect } from 'react'
import type { ProjectSort } from '@shared/sidebar-order'
import { invoke } from './api'
import type { LibraryRef } from './library'
import { PREF, usePref } from './prefs'

const DELAY_MS = 500

export function useSidebarReport(): void {
  const [order] = usePref<string[]>(PREF.projectOrder, [])
  const [symbols] = usePref<Record<string, string>>(PREF.projectSymbols, {})
  const [sort] = usePref<ProjectSort>(PREF.projectSort, 'updated')
  const [unread] = usePref<Record<string, boolean>>(PREF.projectUnread, {})
  const [seen] = usePref<Record<string, string>>(PREF.projectSeen, {})
  const [opened] = usePref<LibraryRef[]>(PREF.libraryOpened, [])
  useEffect(() => {
    const timer = setTimeout(() => {
      const report = {
        order,
        symbols,
        sort,
        unread: Object.keys(unread).filter((id) => unread[id]),
        seen,
        // Sorted by first opening, like "Recent items" in the sidebar
        opened: opened.map((r) => ({ key: r.key, title: r.title, projectId: r.projectId, type: r.type, at: r.firstAt ?? r.at }))
      }
      void invoke('sidebar.report', report).catch(() => {})
    }, DELAY_MS)
    return () => clearTimeout(timer)
  }, [order, symbols, sort, unread, seen, opened])
}
