// Local UI settings (localStorage) with a subscription hook: appearance, sorting, reactions, groups.
import { useSyncExternalStore } from 'react'

const PREFIX = 'leitstand.'
const listeners = new Map<string, Set<() => void>>()
const cache = new Map<string, unknown>()

function read<T>(key: string, fallback: T): T {
  if (cache.has(key)) return cache.get(key) as T
  let v: T = fallback
  try {
    const raw = localStorage.getItem(PREFIX + key)
    if (raw !== null) v = JSON.parse(raw) as T
  } catch {
    v = fallback
  }
  cache.set(key, v)
  return v
}

export function getPref<T>(key: string, fallback: T): T {
  return read(key, fallback)
}

export function setPref<T>(key: string, value: T): void {
  cache.set(key, value)
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value))
  } catch {
    /* storage full: keep in memory only */
  }
  listeners.get(key)?.forEach((fn) => fn())
}

/** Reads a value and re-renders when it changes (also from other components). */
export function usePref<T>(key: string, fallback: T): [T, (v: T | ((prev: T) => T)) => void] {
  const value = useSyncExternalStore(
    (cb) => {
      let set = listeners.get(key)
      if (!set) listeners.set(key, (set = new Set()))
      set.add(cb)
      return () => set!.delete(cb)
    },
    () => read(key, fallback)
  )
  const update = (v: T | ((prev: T) => T)) => setPref(key, typeof v === 'function' ? (v as (p: T) => T)(read(key, fallback)) : v)
  return [value, update]
}

// ---- named keys ----
export const PREF = {
  theme: 'theme',
  projectOrder: 'projectOrder',
  projectUnread: 'projectUnread',
  projectSort: 'projectsSort',
  projectGroupByType: 'projectsGroupByType',
  sidebarGroups: 'sidebarGroups',
  /** Setup on first launch: true = done/skipped, false = show again. */
  onboardingDone: 'onboardingDone',
  /** Library: tab, source, project, type, sorting, grid/list (lib/library.ts LibraryFilters). */
  library: 'library',
  /** Library: entries formerly pinned locally (LibraryRef[]) – now only the source for the one-time migration into the DB. */
  libraryPins: 'libraryPins',
  /** Library: recently opened entries (LibraryRef[], newest first). */
  libraryOpened: 'libraryOpened',
  /** Library: custom folders (LibraryFolder[]); the assignment of entries lives in the DB (components/library/prefs.ts). */
  libraryFolders: 'libraryFolders',
  /** One-time draft for the home page input field (e.g. from "Create something new"). */
  homeDraft: 'homeDraft',
  /** One-time pill for the home page (ID of a tile from "Create something new"). */
  homeDraftTag: 'homeDraftTag',
  /** Replies to selected text: what Enter does – 'add' (add to the message) or 'send' (send now). */
  replyDefault: 'replyDefault',
  /** Width of the sidebar in px (draggable). */
  sidebarWidth: 'sidebarWidth',
  /** Widths of the right panel per view in px; if a value is missing, the default width applies. */
  rightWidths: 'rightWidths'
} as const

export const SIDEBAR_WIDTH = { default: 264, min: 208, max: 440, collapseBelow: 160 } as const

export type ProjectSort = 'updated' | 'created' | 'alpha'
